// Pure helpers for `dooners sync`: picking the commit range, parsing git output, matching
// globs and building the payload. No I/O here, so it's all unit-tested (range.test.mjs).

export const MAX_COMMITS = 200;
export const MAX_PATHS = 2000;
export const FALLBACK_COUNT = 20;

/** Field / record separators used in our `git log --format`. */
export const FS = "\x1f";
export const RS = "\x1e";
export const LOG_FORMAT = `${RS}%H${FS}%an${FS}%aI${FS}%s${FS}%b${FS}`;

const SHA = /^[0-9a-f]{7,40}$/i;

/**
 * Where the release starts. Candidates in order: --from, the repo's .dooners/state.json,
 * the last release Dooners processed for this brand, the last tag before HEAD. A candidate
 * only counts if it is an ancestor of HEAD (and isn't HEAD itself). With none, fall back to
 * the last FALLBACK_COUNT commits.
 * @param {{ flag?: string|null, state?: string|null, server?: string|null, tag?: string|null, head: string, isAncestor: (sha: string) => boolean }} o
 * @returns {{ from: string|null, reason: string, upToDate?: boolean, limit?: number }}
 */
export function resolveFrom(o) {
  const same = (a, b) => Boolean(a && b) && (a.startsWith(b) || b.startsWith(a));
  if (o.flag) {
    if (same(o.flag, o.head)) return { from: o.flag, reason: "--from", upToDate: true };
    if (!o.isAncestor(o.flag)) throw new Error(`--from ${o.flag} isn't an ancestor of HEAD.`);
    return { from: o.flag, reason: "--from" };
  }
  for (const [sha, reason] of [[o.state, "last sync from this repo"], [o.server, "last release Dooners saw"]]) {
    if (!sha) continue;
    if (same(sha, o.head)) return { from: sha, reason, upToDate: true };
    if (o.isAncestor(sha)) return { from: sha, reason };
  }
  if (o.tag && !same(o.tag, o.head) && o.isAncestor(o.tag)) return { from: o.tag, reason: "last tag" };
  return { from: null, reason: `last ${FALLBACK_COUNT} commits`, limit: FALLBACK_COUNT };
}

/** Parse `git log --format=LOG_FORMAT --name-only` into commits with their files. */
export function parseLog(out) {
  const commits = [];
  for (const rec of out.split(RS)) {
    if (!rec.trim()) continue;
    const [sha, author, date, title, body = "", rest = ""] = rec.split(FS);
    if (!sha || !SHA.test(sha.trim())) continue;
    const files = rest.split("\n").map((s) => s.trim()).filter(Boolean);
    const b = body.trim();
    commits.push({ sha: sha.trim(), title: (title ?? "").trim() || "(no title)", ...(b ? { body: b.slice(0, 4000) } : {}), author: author?.trim(), date: date?.trim(), files });
  }
  return commits;
}

/** "Merge pull request #12 from org/branch" + body "Add CSV export" -> "#12 Add CSV export". */
export function prTitle(subject, body = "") {
  const m = /^Merge pull request (#\d+) from \S+/.exec(subject ?? "");
  if (m) {
    const first = body.split("\n").map((s) => s.trim()).find(Boolean);
    return first ? `${m[1]} ${first}` : m[1];
  }
  return null;
}

/** Minimal glob -> RegExp: `**` any depth, `*` within a segment, `?` one char. A bare name matches anywhere. */
export function globToRegExp(glob) {
  let g = glob.trim().replace(/^\.\//, "");
  if (g.endsWith("/")) g += "**";
  let re = "";
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === "*" && g[i + 1] === "*") {
      i++;
      if (g[i + 1] === "/") { i++; re += "(?:.*/)?"; } else re += ".*";
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(g.includes("/") ? `^${re}$` : `(?:^|/)${re}$`);
}

export const matcher = (globs = []) => {
  const rs = globs.filter((g) => typeof g === "string" && g.trim()).map(globToRegExp);
  return (path) => rs.some((r) => r.test(path));
};

/**
 * Turn parsed commits + config into the request body. Commits that only touch ignored paths
 * are dropped; `features` globs become hints (feature -> shas). Caps at MAX_COMMITS / MAX_PATHS.
 */
export function buildPayload({ commits, diffPaths, config = {}, from, head, brand, version, prs = {}, source = "cli" }) {
  const ignored = matcher(config.ignorePaths);
  const kept = commits.filter((c) => !c.files?.length || c.files.some((f) => !ignored(f)));
  const truncated = kept.length > MAX_COMMITS;
  const list = kept.slice(0, MAX_COMMITS);
  const paths = [...new Set(diffPaths ?? list.flatMap((c) => c.files ?? []))].filter((p) => !ignored(p));
  const hints = {};
  for (const [name, globs] of Object.entries(config.features ?? {})) {
    const m = matcher(Array.isArray(globs) ? globs : [globs]);
    const shas = list.filter((c) => (c.files ?? []).some(m)).map((c) => c.sha);
    if (shas.length) hints[name.slice(0, 80)] = shas;
  }
  const body = {
    ...(brand ? { brand } : {}),
    ...(version ? { version } : {}),
    ...(from && SHA.test(from) ? { fromSha: from } : {}),
    toSha: head,
    commits: list.map(({ sha, title, body: b, author, date }) => ({ sha, title: title.slice(0, 300), ...(b ? { body: b } : {}), ...(author ? { author } : {}), ...(date ? { date } : {}), ...(prs[sha] ? { pr: prs[sha].slice(0, 300) } : {}) })),
    changedPaths: paths.slice(0, MAX_PATHS),
    ...(Object.keys(hints).length ? { hints } : {}),
    source,
  };
  return { body, dropped: commits.length - kept.length, truncated, pathsTruncated: paths.length > MAX_PATHS };
}

/** The few lines a human reads after a sync. */
export function summarize(res, { url, count, range }) {
  const lines = [`Synced ${count} commit${count === 1 ? "" : "s"} (${range}) to ${res.brand ?? "Dooners"}.`];
  if (res.duplicate) lines[0] = `Already synced ${range}; showing the earlier result.`;
  if (res.summary) lines.push(`  ${res.summary}`);
  const changes = (res.proposals ?? []).reduce((n, p) => n + (p.changes?.length ?? 0), 0);
  lines.push(changes ? `  ${changes} manifest change${changes === 1 ? "" : "s"} proposed. Review: ${url}/app/releases` : "  No manifest changes proposed.");
  const d = res.drafts?.length ?? 0;
  if (d) lines.push(`  ${d} draft post${d === 1 ? "" : "s"} waiting in the queue: ${url}/app?tab=review`);
  return lines.join("\n");
}
