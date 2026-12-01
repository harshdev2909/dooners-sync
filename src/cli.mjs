// `dooners` CLI: login, sync, manifest. Node 20+, no dependencies.
import { createInterface } from "node:readline";
import { credentials, loadUserConfig, saveUserConfig, loadRepoConfig, loadState, saveState, configPath, DEFAULT_URL } from "./config.mjs";
import * as g from "./git.mjs";
import { resolveFrom, buildPayload, summarize } from "./range.mjs";
import { waitForRelease, POLL_TIMEOUT_MS } from "./poll.mjs";

const VERSION = "0.2.0";
const HELP = `dooners ${VERSION}: tell Dooners what shipped.

Usage
  dooners login                 Save an API key (or set STUDIO_API_KEY)
  dooners sync [options]        Report commits since the last sync
  dooners manifest [--brand n]  Print the brand's current product manifest

sync options
  --from <ref>      Start after this commit or tag (default: last sync, last tag, or last 20 commits)
  --brand <name>    Brand name or id (not needed when the key is bound to one brand)
  --version <v>     Release name (default: the tag at HEAD, if any)
  --notes <text>    Release notes to send along
  --dry-run         Print the payload; send nothing
  --url <url>       Studio address (default: STUDIO_URL or ${DEFAULT_URL})
`;

class UserError extends Error {}

export function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (i === 0 && (a === "--version" || a === "-v")) out._.push("version"); // `dooners --version`; `sync --version <v>` names a release
    else if (a === "--dry-run" || a === "-n") out.dryRun = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else if (a.startsWith("--")) {
      const [k, inline] = a.slice(2).split("=", 2);
      const v = inline ?? argv[++i];
      if (v === undefined || v.startsWith("--")) throw new UserError(`--${k} needs a value.`);
      out[k.replace(/-(\w)/g, (_, c) => c.toUpperCase())] = v;
    } else out._.push(a);
  }
  return out;
}

async function api(method, path, { key, url }, body) {
  if (!key) throw new UserError("No API key. Run `dooners login`, or set STUDIO_API_KEY (create a key in Dooners under Settings).");
  let res;
  try {
    res = await fetch(url + path, {
      method,
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}), "User-Agent": `studio-cli/${VERSION}`, ...(process.env.GITHUB_ACTIONS ? { "x-studio-source": "action" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(300_000),
    });
  } catch (e) {
    throw new UserError(`Couldn't reach Dooners at ${url} (${e.cause?.code ?? e.name}).`);
  }
  const j = await res.json().catch(() => ({}));
  if (res.status === 401) throw new UserError(`Dooners rejected the API key: ${j.error ?? "unauthorised"}`);
  if (!res.ok) throw new UserError(`Dooners said ${res.status}: ${j.error ?? res.statusText}`);
  return j;
}

async function ask(question, { hidden = false } = {}) {
  if (!process.stdin.isTTY) {
    // Piped input (echo $KEY | dooners login): read it all; there may be no trailing newline.
    let buf = "";
    for await (const chunk of process.stdin) buf += chunk;
    return buf.split("\n")[0].trim();
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
  if (hidden && process.stdin.isTTY) rl._writeToOutput = (s) => { if (s.startsWith(question)) process.stdout.write(s); };
  return new Promise((resolve) => rl.question(question, (a) => { rl.close(); if (hidden && process.stdin.isTTY) process.stdout.write("\n"); resolve(a.trim()); }));
}

async function login(flags) {
  const key = process.env.STUDIO_API_KEY?.trim() || (await ask("Paste your Studio API key: ", { hidden: true }));
  if (!/^stu_live_[A-Za-z0-9_-]{32,64}$/.test(key)) throw new UserError("That doesn't look like a Dooners key (they start with stu_live_).");
  const { url } = credentials(flags);
  try {
    await api("GET", "/api/sync/manifest", { key, url });
  } catch (e) {
    // A workspace-wide key with several brands answers 400 ("say which brand"); the key itself is fine.
    if (!/said 400/.test(e.message)) throw e;
  }
  saveUserConfig({ ...loadUserConfig(), apiKey: key, ...(flags.url ? { url } : {}) });
  console.log(`Saved to ${configPath()} (readable only by you).`);
}

async function manifest(flags) {
  const creds = credentials(flags);
  const q = flags.brand ? `?brand=${encodeURIComponent(flags.brand)}` : "";
  const j = await api("GET", `/api/sync/manifest${q}`, creds);
  console.log(JSON.stringify(j.manifest, null, 2));
}

async function sync(flags) {
  const root = g.repoRoot();
  const repoCfg = loadRepoConfig(root);
  const brand = flags.brand || process.env.STUDIO_BRAND || repoCfg.brand || undefined;
  const creds = credentials(flags);
  if (!creds.key && !flags.dryRun) throw new UserError("No API key. Run `dooners login`, or set STUDIO_API_KEY (create a key in Dooners under Settings).");
  const stateKey = brand ?? "";
  const state = loadState(root);
  const headSha = g.head(root);
  if (g.isShallow(root)) console.warn("Note: this is a shallow clone, so history may be cut short. In CI, check out with fetch-depth: 0.");

  let server = null;
  if (!flags.from && !state[stateKey]?.lastSha && creds.key && !flags.dryRun) {
    const q = brand ? `?brand=${encodeURIComponent(brand)}` : "";
    server = (await api("GET", `/api/sync/manifest${q}`, creds)).lastRelease?.toSha ?? null;
  }
  let fromFlag = null;
  if (flags.from) {
    fromFlag = g.resolveRef(flags.from, root);
    if (!fromFlag) throw new UserError(`--from ${flags.from} isn't a commit or tag in this repo.`);
  }
  const range = resolveFrom({ flag: fromFlag, state: state[stateKey]?.lastSha ?? null, server, tag: g.lastTagSha(root), head: headSha, isAncestor: (s) => g.isAncestor(s, root) });
  if (range.upToDate) { console.log(`Nothing new since ${range.from.slice(0, 7)} (${range.reason}).`); return; }

  const commits = g.commitsIn(range.from, root, range.limit);
  if (!commits.length) { console.log("No commits to sync (merge commits are skipped)."); return; }
  const version = flags.version || process.env.STUDIO_VERSION || g.tagAtHead(root) || (process.env.GITHUB_REF_TYPE === "tag" ? process.env.GITHUB_REF_NAME : undefined);
  const { body, dropped, truncated, pathsTruncated } = buildPayload({
    commits, diffPaths: g.changedPaths(range.from, root), config: repoCfg, from: range.from, head: headSha, brand, version,
    prs: g.prTitles(range.from, root), source: process.env.GITHUB_ACTIONS ? "action" : "cli",
  });
  if (flags.notes) body.notes = String(flags.notes).slice(0, 4000);
  const label = `${range.from ? range.from.slice(0, 7) : range.reason}..${headSha.slice(0, 7)}`;
  if (dropped) console.log(`Skipped ${dropped} commit${dropped === 1 ? " that only touches" : "s that only touch"} ignorePaths.`);
  if (truncated) console.warn(`More than ${body.commits.length} commits; sending the newest ${body.commits.length}.`);
  if (pathsTruncated) console.warn(`More than ${body.changedPaths.length} changed paths; sending the first ${body.changedPaths.length}.`);
  if (!body.commits.length) { console.log("Nothing left to sync after ignorePaths."); return; }

  if (flags.dryRun) {
    console.log(`Dry run: ${body.commits.length} commits (${label}, from ${range.reason}). Would POST ${creds.url}/api/sync/releases:`);
    console.log(JSON.stringify(body, null, 2));
    return;
  }
  console.log(`Sending ${body.commits.length} commits (${label}, from ${range.reason}). Dooners is reading them…`);
  const res = await api("POST", "/api/sync/releases", creds, body);
  // The release is stored once the POST answers, so the next sync starts after it even if we stop waiting.
  saveState(root, { ...state, [stateKey]: { lastSha: headSha, releaseId: res.releaseId, syncedAt: new Date().toISOString() } });
  let view = res;
  if (res.status !== "processed") {
    let said = false;
    const r = await waitForRelease(() => api("GET", `/api/sync/releases/${encodeURIComponent(res.releaseId)}`, creds), {
      onWait: (v) => { if (!said && v?.status === "processing") { said = true; console.log("Processing: proposing manifest changes and drafting posts…"); } },
    });
    if (r.timedOut) {
      console.log(`Still processing after ${POLL_TIMEOUT_MS / 1000} s. It keeps going on the server; see ${creds.url}/app/releases (release ${res.releaseId}).`);
      return;
    }
    view = { ...r.view, duplicate: res.duplicate };
    if (view.status === "failed") throw new UserError(`Release ${res.releaseId} was stored but not processed: ${view.error ?? "unknown error"}`);
  }
  console.log(summarize(view, { url: creds.url, count: body.commits.length, range: label }));
}

export async function main(argv) {
  let flags;
  try {
    flags = parseArgs(argv);
    const cmd = flags._[0];
    if (flags.help || !cmd || cmd === "help") { console.log(HELP); return 0; }
    if (cmd === "--version" || cmd === "version") { console.log(VERSION); return 0; }
    if (cmd === "login") await login(flags);
    else if (cmd === "sync") await sync(flags);
    else if (cmd === "manifest") await manifest(flags);
    else throw new UserError(`Unknown command "${cmd}". Run dooners --help.`);
    return 0;
  } catch (e) {
    if (e instanceof UserError || e instanceof g.GitError || /studio\.config\.json|isn't valid JSON|isn't an ancestor/.test(e.message)) { console.error(`dooners: ${e.message}`); return 1; }
    console.error(`dooners: unexpected error: ${e.stack ?? e}`);
    return 2;
  }
}
