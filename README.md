# Dooners sync

Tell [Dooners](https://dooners.xyz) what shipped, on every push, release or successful deploy.
Dooners reads the commits, proposes updates to your product manifest (each one citing the
commit behind it), and drafts release posts and films for your team to review.

## Setup

1. In Dooners, open **Settings → API keys** and create a key.
2. Add it to your repository as the secret `DOONERS_API_KEY`.
3. Add this workflow at `.github/workflows/dooners.yml`:

```yaml
name: Dooners
on:
  push:
    branches: [main]
  release:
    types: [published]

jobs:
  sync:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0   # full history, so Dooners sees every commit since the last sync
      - uses: harshdev2909/dooners-sync@v1
        with:
          api-key: ${{ secrets.DOONERS_API_KEY }}
          # brand: Acme   # only needed when the key isn't bound to one brand
```

To run after a deploy instead of on push, trigger on `deployment_status`; the action only
reports when the deployment succeeded.

## Inputs

| Input | Required | Default | |
| --- | --- | --- | --- |
| `api-key` | yes | | Your Dooners API key. |
| `brand` | no | | Brand name or id, when the key covers several brands. |
| `from` | no | last synced release | Commit or tag to start after. |
| `studio-url` | no | `https://dooners.xyz` | Only change for staging. |

## Optional `studio.config.json`

```json
{
  "brand": "Acme",
  "ignorePaths": ["docs/**", "**/*.md"],
  "features": { "CSV export": ["src/export/**"] }
}
```

## From your terminal

The same tool runs locally:

```sh
npx @dooners/cli login
npx @dooners/cli sync --dry-run
npx @dooners/cli sync
```

Dooners never receives your source code: only commit messages, authors, dates and the list of
changed file paths.

## License

MIT
