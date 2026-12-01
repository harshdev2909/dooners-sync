// User config (~/.config/dooners/config.json, 0600), per-repo state (.dooners/state.json)
// and the optional repo config (dooners.config.json). The old Studio names (~/.config/studio,
// .studio/, studio.config.json, STUDIO_* variables) are still read, so nothing breaks on upgrade.
import { mkdirSync, readFileSync, writeFileSync, chmodSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_URL = "https://dooners.xyz";

/** DOONERS_<name>, else the old STUDIO_<name>. Empty values count as unset. */
export function env(name) {
  for (const k of [`DOONERS_${name}`, `STUDIO_${name}`]) { const v = process.env[k]?.trim(); if (v) return v; }
  return undefined;
}

const base = () => process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
export const configDir = () => join(base(), "dooners");
export const configPath = () => join(configDir(), "config.json");
const legacyConfigPath = () => join(base(), "studio", "config.json");

function readJson(p) {
  if (!existsSync(p)) return null;
  try { return JSON.parse(readFileSync(p, "utf8")); } catch { throw new Error(`${p} isn't valid JSON.`); }
}

export const loadUserConfig = () => readJson(configPath()) ?? readJson(legacyConfigPath()) ?? {};

export function saveUserConfig(c) {
  mkdirSync(configDir(), { recursive: true, mode: 0o700 });
  writeFileSync(configPath(), JSON.stringify(c, null, 2) + "\n", { mode: 0o600 });
  chmodSync(configPath(), 0o600);
}

/** DOONERS_API_KEY wins over the saved key; --url / DOONERS_URL over the saved URL. */
export function credentials(flags = {}) {
  const c = loadUserConfig();
  return { key: env("API_KEY") || c.apiKey || null, url: (flags.url || env("URL") || c.url || DEFAULT_URL).replace(/\/+$/, "") };
}

export function loadRepoConfig(root) {
  const name = existsSync(join(root, "dooners.config.json")) || !existsSync(join(root, "studio.config.json")) ? "dooners.config.json" : "studio.config.json";
  const c = readJson(join(root, name)) ?? {};
  if (c.ignorePaths && !Array.isArray(c.ignorePaths)) throw new Error(`${name}: ignorePaths must be an array of globs.`);
  if (c.features && (typeof c.features !== "object" || Array.isArray(c.features))) throw new Error(`${name}: features must map a feature name to path globs.`);
  return c;
}

export const loadState = (root) => readJson(join(root, ".dooners", "state.json")) ?? readJson(join(root, ".studio", "state.json")) ?? {};
export function saveState(root, s) {
  mkdirSync(join(root, ".dooners"), { recursive: true });
  writeFileSync(join(root, ".dooners", "state.json"), JSON.stringify(s, null, 2) + "\n");
}
