// User config (~/.config/studio/config.json, 0600), per-repo state (.studio/state.json)
// and the optional repo config (studio.config.json).
import { mkdirSync, readFileSync, writeFileSync, chmodSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_URL = "https://dooners.xyz";

export const configDir = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "studio");
export const configPath = () => join(configDir(), "config.json");

function readJson(p) {
  if (!existsSync(p)) return null;
  try { return JSON.parse(readFileSync(p, "utf8")); } catch { throw new Error(`${p} isn't valid JSON.`); }
}

export const loadUserConfig = () => readJson(configPath()) ?? {};

export function saveUserConfig(c) {
  mkdirSync(configDir(), { recursive: true, mode: 0o700 });
  writeFileSync(configPath(), JSON.stringify(c, null, 2) + "\n", { mode: 0o600 });
  chmodSync(configPath(), 0o600);
}

/** STUDIO_API_KEY wins over the saved key; STUDIO_URL / --url over the saved URL. */
export function credentials(flags = {}) {
  const c = loadUserConfig();
  return { key: process.env.STUDIO_API_KEY?.trim() || c.apiKey || null, url: (flags.url || process.env.STUDIO_URL || c.url || DEFAULT_URL).replace(/\/+$/, "") };
}

export function loadRepoConfig(root) {
  const c = readJson(join(root, "studio.config.json")) ?? {};
  if (c.ignorePaths && !Array.isArray(c.ignorePaths)) throw new Error("studio.config.json: ignorePaths must be an array of globs.");
  if (c.features && (typeof c.features !== "object" || Array.isArray(c.features))) throw new Error("studio.config.json: features must map a feature name to path globs.");
  return c;
}

export const loadState = (root) => readJson(join(root, ".studio", "state.json")) ?? {};
export function saveState(root, s) {
  mkdirSync(join(root, ".studio"), { recursive: true });
  writeFileSync(join(root, ".studio", "state.json"), JSON.stringify(s, null, 2) + "\n");
}
