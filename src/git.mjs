// Thin wrappers over the git binary. Everything goes through execFileSync (no shell).
import { execFileSync } from "node:child_process";
import { LOG_FORMAT, FS, RS, MAX_COMMITS, parseLog, prTitle } from "./range.mjs";

export class GitError extends Error {}

function git(args, cwd, { allowFail = false } = {}) {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch (e) {
    if (e.code === "ENOENT") throw new GitError("git isn't installed or isn't on PATH.");
    if (allowFail) return null;
    throw new GitError(`git ${args[0]} failed: ${(e.stderr?.toString() || e.message).trim().split("\n")[0]}`);
  }
}

/** The repo root, or a clear error when we're not in one. */
export function repoRoot(cwd = process.cwd()) {
  const r = git(["rev-parse", "--show-toplevel"], cwd, { allowFail: true });
  if (!r) throw new GitError("Not a git repository. Run dooners sync inside the repo you deploy.");
  if (!git(["rev-parse", "--verify", "-q", "HEAD"], r, { allowFail: true })) throw new GitError("This repo has no commits yet.");
  return r;
}

export const head = (cwd) => git(["rev-parse", "HEAD"], cwd);
export const isShallow = (cwd) => git(["rev-parse", "--is-shallow-repository"], cwd, { allowFail: true }) === "true";
export const resolveRef = (ref, cwd) => git(["rev-parse", "--verify", "-q", `${ref}^{commit}`], cwd, { allowFail: true });
export const isAncestor = (sha, cwd) => git(["merge-base", "--is-ancestor", sha, "HEAD"], cwd, { allowFail: true }) !== null;
/** The tag exactly at HEAD (a release), if any. */
export const tagAtHead = (cwd) => git(["describe", "--tags", "--exact-match", "HEAD"], cwd, { allowFail: true });

/** The newest tag strictly before HEAD, resolved to its commit. */
export function lastTagSha(cwd) {
  const at = tagAtHead(cwd);
  const tag = git(["describe", "--tags", "--abbrev=0", at ? "HEAD^" : "HEAD"], cwd, { allowFail: true });
  return tag ? resolveRef(tag, cwd) : null;
}

/** Non-merge commits in the range (newest first) with the files each touched. */
export function commitsIn(from, cwd, limit) {
  const range = from ? [`${from}..HEAD`] : ["HEAD"];
  const n = String(limit ?? MAX_COMMITS + 1);
  return parseLog(git(["log", "--no-merges", `--format=${LOG_FORMAT}`, "--name-only", "-n", n, ...range], cwd) ?? "");
}

/** sha -> "#12 PR title", from GitHub-style merge commits in the range. */
export function prTitles(from, cwd) {
  const out = git(["log", "--merges", `--format=%H${FS}%s${FS}%b${RS}`, "-n", "200", ...(from ? [`${from}..HEAD`] : ["HEAD"])], cwd, { allowFail: true }) ?? "";
  const map = {};
  for (const rec of out.split(RS)) {
    const [sha, subject, body] = rec.trim().split(FS);
    const title = sha && prTitle(subject, body);
    if (!title) continue;
    const inside = git(["rev-list", "--no-merges", `${sha}^1..${sha}^2`], cwd, { allowFail: true }) ?? "";
    for (const c of inside.split("\n").filter(Boolean)) map[c] ??= title;
  }
  return map;
}

/** Paths changed between from and HEAD (null when there's no base to diff against). */
export function changedPaths(from, cwd) {
  if (!from) return null;
  const out = git(["diff", "--name-only", from, "HEAD"], cwd);
  return out ? out.split("\n").filter(Boolean) : [];
}
