# Obsyncian

Self-hosted Obsidian vault sync via CouchDB live replication.

Obsyncian embeds PouchDB in the plugin as a local mirror of your vault and
replicates it continuously against an [`obsyncian-server`](https://github.com/twitchel/obsyncian-server)
gateway. v0.1 syncs markdown notes only.

## Install

Releases attach `main.js`, `manifest.json` and `styles.css` (when present).

With BRAT:

1. Install the BRAT plugin and open its settings.
2. Choose **Add beta plugin** and enter `twitchel/obsyncian`.
3. Enable Obsyncian in Settings → Community plugins.

By hand:

1. Download `main.js` and `manifest.json` from the latest release.
2. Put them in `<vault>/.obsidian/plugins/obsyncian/`.
3. Reload Obsidian and enable Obsyncian.

## Setup

1. Provision a vault on your Obsyncian server and note its **vault id** and the
   **sync credential** (username/password) it issues.
2. In Obsidian: Settings → Obsyncian, fill in **Server URL**, **Vault ID**,
   **Sync username** and **Sync password**.
3. Press **Test connection**, then **Restart sync**.

## Security

- **Sync credentials are stored unencrypted** in this plugin's
  `data.json` (`.obsidian/plugins/obsyncian/data.json`, inside your vault).
  **Exclude that file from any external sync** (git, Dropbox, iCloud, other sync
  plugins) so your credential does not travel with your notes. Credentials are
  per-vault and revocable/rotatable on your Obsyncian server — if one leaks,
  rotate it there.
- **Use HTTPS.** Point Server URL at an `https://` server (localhost is the only
  http exception). The plugin warns in settings when a remote `http://` URL would
  send your credential in cleartext, and only ever attaches your credential to the
  configured server's origin.
- **No end-to-end encryption yet (v0.1).** Notes are stored in plaintext on the
  server; use only a server you trust until the encryption milestone lands.
- **Replicated documents are treated as untrusted:** the plugin validates every
  incoming file path and only ever writes inside your vault (no path traversal,
  no writes to `.obsidian/` or `.trash/`).

## Limitations (v0.1)

- Notes only — non-`.md` files are ignored by design.
- Conflicts resolve last-write-wins; there is no manual merge UI yet.
- Each note's full content lives in one document (no chunking or dedup).

## Development

All repeatable actions go through `make`; CI invokes only these targets.

```bash
make            # list targets
make check      # lint + typecheck + test + build
make test       # unit tests (network-free)
make test-integration   # needs a local CouchDB (docker compose up -d)
```

## Releases

1. Run `make version BUMP=patch` (or `minor`, `major`, or an exact `X.Y.Z`).
   This updates `manifest.json`, `package.json` and `versions.json` together.
2. Commit the change and merge it to `main`.
3. Tag the merge commit with the bare version and push the tag:
   `git tag 0.1.1 && git push origin 0.1.1`.

The Release workflow checks that the files match the tag, runs `make ci`,
and creates the GitHub release.
