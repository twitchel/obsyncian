# VadeVault

Self-hosted Obsidian vault sync via CouchDB live replication.

VadeVault embeds PouchDB in the plugin as a local mirror of your vault and
replicates it continuously against an [VadeVault server](https://github.com/vadevault/server)
gateway. v0.1 syncs markdown notes only.

## Install

Releases attach `main.js`, `manifest.json` and `styles.css` (when present).

With BRAT:

1. Install the BRAT plugin and open its settings.
2. Choose **Add beta plugin** and enter `vadevault/obsidian-plugin`.
3. Enable VadeVault in Settings → Community plugins.

By hand:

1. Download `main.js` and `manifest.json` from the latest release.
2. Put them in `<vault>/.obsidian/plugins/vadevault/`.
3. Reload Obsidian and enable VadeVault.

## Setup

1. Create a vault on your VadeVault server. The server web UI shows the
   **vault location** (`https://<host>/v/<vault id>`) and the **access token**
   (`vvt_<id>_<secret>`). The server shows the token once.
2. In Obsidian: Settings → VadeVault, paste the **Vault location** and the
   **Access token**.
3. Press **Test connection**, then **Restart sync**.

There are two ways to connect. This is way A: copy the two values and paste them.
Way B is not available yet. It will use a QR code or an "Open in Obsidian" link.
The link will carry a single-use setup code, never the token.

If you change the vault location, reload Obsidian. Plain `http` works, but the
plugin warns when a remote host uses it.

## Security

- **The access token is stored unencrypted** in this plugin's
  `data.json` (`.obsidian/plugins/vadevault/data.json`, inside your vault).
  **Exclude that file from any external sync** (git, Dropbox, iCloud, other sync
  plugins) so your token does not travel with your notes. Tokens are
  per-vault and revocable/rotatable on your VadeVault server — if one leaks,
  rotate it there.
- **Use HTTPS.** Point the vault location at an `https://` server. The plugin
  warns in settings when a remote `http://` location would send your token in
  cleartext. It sends the token as `Authorization: Bearer`, and only to the
  origin of the vault location.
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

## License

VadeVault is free software under the GNU General Public License, version 3 or (at your option) any later version. See [`LICENSE`](LICENSE).
