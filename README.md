# Dooners CLI and GitHub Action

Tell Dooners what shipped. On every deploy, `dooners sync` sends the new commits to Dooners. Dooners then:

1. **proposes manifest changes** (a new feature, new copy for an existing one, or a status change such as beta to live). Each change cites the commits that prove it, and nothing changes until an admin accepts it under **Releases**.
2. **drafts release posts** for each connected account (X, LinkedIn, Bluesky), checked against the manifest, into the queue as drafts. Nothing posts without approval.

Node 20+, no dependencies.

## Setup

1. In Dooners, open **Settings → API keys** and create a key (bind it to one brand if this repo ships one product). Copy it; it is shown once.
2. Add it to the repo as the secret `DOONERS_API_KEY`.
3. Add the workflow below (or run `npx @dooners/cli sync` in your deploy).
4. Optional: add `dooners.config.json` to the repo root.
5. Deploy. The release appears under **Releases** with proposals and drafts.

## GitHub Action

```yaml
# .github/workflows/dooners.yml
name: Dooners
on:
  push:
    branches: [main]
  release:
    types: [published]
  deployment_status:

jobs:
  sync:
    # deployment_status fires for every state; only report successful deploys.
    if: github.event_name != 'deployment_status' || github.event.deployment_status.state == 'success'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0        # full history, so Dooners sees every commit since the last release
      - uses: harshdev2909/dooners-sync@v1
        with:
          api-key: ${{ secrets.DOONERS_API_KEY }}
          brand: Ledgerline     # optional when the key is bound to one brand
          # url: https://dooners.xyz
          # from: v1.4.0        # optional; normally worked out for you
```

Pick the triggers you want; most teams use either `push` to main or `deployment_status`, not both. The action runs `node bin/dooners.mjs sync` from its own folder, so nothing is installed. If the checkout is shallow it fetches full history first.

In CI there is no local state, so the starting point is the last release Dooners processed for the brand (falling back to the last tag, then the last 20 commits). Re-running a job for the same commit returns the earlier result without drafting again.

## Vercel and other deploy hooks

Vercel's `ignoreCommand` decides whether to build and runs before the build, so it isn't a place to report a release. Two options:

- **Use the GitHub Action** with the `deployment_status` trigger above. Vercel's GitHub integration sends deployment statuses, so the sync runs only after a successful deploy. This is the recommended option.
- **Run it in the build**: set the build command to `npm run build && npx @dooners/cli sync`, with `DOONERS_API_KEY` (and `DOONERS_BRAND` if needed) in the project's environment variables. Vercel's build clone is shallow and may not include usable git history at all. The CLI warns and works with the commits it can see, or fails with "Not a git repository". That is why the Action is the reliable path.

Dooners processes the release in the background: the CLI waits up to 120 s for the result and prints it. If it takes longer, the CLI says so and exits 0; the release keeps processing and shows up under Releases. A failing sync exits non-zero. If you don't want that to fail a build, use `npx @dooners/cli sync || true`.

## Commands

```sh
dooners login                      # paste a key; saved to ~/.config/dooners/config.json (mode 0600)
dooners sync                       # report commits since the last sync
dooners sync --dry-run             # print the payload, send nothing
dooners sync --from v1.4.0         # start after a tag or sha
dooners sync --brand Ledgerline    # which brand (if the key covers several)
dooners sync --version v1.5.0      # name the release (default: the tag at HEAD)
dooners sync --notes "..."         # release notes to send along
dooners manifest                   # print the brand's current manifest
```

Environment variables: `DOONERS_API_KEY` (wins over the saved key), `DOONERS_URL` (default `https://dooners.xyz`), `DOONERS_BRAND`, `DOONERS_VERSION`. The older `STUDIO_*` names, `~/.config/studio`, `.studio/` and `studio.config.json` still work.

### Which commits are sent

The range starts after the first of these that is an ancestor of `HEAD`:

1. `--from`
2. `.dooners/state.json` in the repo (written after each successful sync; add `.dooners/` to `.gitignore`)
3. the last release Dooners processed for this brand
4. the last tag before `HEAD`

With none of them, the last 20 commits are sent. Merge commits are skipped, but GitHub PR titles from merge commits are attached to the commits they merged. Changed paths come from `git diff --name-only`. At most 200 commits and 2,000 paths are sent (newest first).

## dooners.config.json

```json
{
  "brand": "Ledgerline",
  "ignorePaths": ["docs/**", "*.md", ".github/**"],
  "features": {
    "CSV export": ["src/export/**"],
    "Invoice matching": ["src/invoices/**"]
  }
}
```

- `ignorePaths`: globs. Commits that only touch these paths are not sent, and the paths are left out of the changed-path list.
- `features`: feature name to path globs. Dooners gets a hint of which commits touched which feature, which helps it map commits to the manifest. It is a hint, not a rule.

Globs support `**`, `*` and `?`; a pattern without a `/` matches a file name at any depth.

## Errors

- `No API key`: run `dooners login` or set `DOONERS_API_KEY`.
- `Dooners rejected the API key`: the key is wrong or revoked; create a new one in Settings.
- `Not a git repository`: run inside your repo.
- `Dooners said 429`: more than 30 releases in an hour from one key.

## API

`POST /api/sync/releases` with `Authorization: Bearer stu_live_…`:

```json
{ "brand": "Ledgerline", "version": "v1.5.0", "fromSha": "…", "toSha": "…",
  "commits": [{ "sha": "…", "title": "feat: CSV export up to 50,000 rows", "body": "…", "author": "…", "date": "…", "pr": "#12 …" }],
  "changedPaths": ["src/export/csv.ts"], "notes": "…" }
```

It returns `{ releaseId, summary, proposals: [{ id, changes }], drafts: [{ id, platform, handle, text, blocks, warns }] }`. `GET /api/sync/manifest[?brand=]` returns `{ brand, source, manifest, lastRelease }`.

## Tests

```sh
node --test packages/cli/src/   # or `npm test` at the Dooners root
```
