# VadeVault

Self-hosted Obsidian vault sync via CouchDB live replication.

VadeVault embeds PouchDB in the plugin as a local mirror of your vault and
replicates it continuously against an [VadeVault server](https://github.com/vadevault/server)
gateway. It syncs every file in the vault: notes and attachments such as images
and PDFs. Files in dot-folders, such as `.obsidian/` and `.trash/`, do not sync.

## Install

VadeVault needs Obsidian 1.11.4 or later.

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
2. In Obsidian: Settings → VadeVault, paste the **Vault location** and enter
   the **Access token**. Obsidian keeps the token in its secret storage.
3. Press **Test connection**, then **Restart sync**.

There are two ways to connect. This is way A: copy the two values and paste them.

Way B uses a setup link:

1. On the VadeVault server, open the vault and scan the QR code, or choose
   **Open in Obsidian**. The link is `obsidian://vadevault-setup?...`.
2. Obsidian shows the server host. Check that you trust it, then choose **Connect**.
   If the vault already has a connection, the dialog warns that it will replace it.
3. The plugin trades the single-use setup code with the server for the vault
   location and the access token, and saves them. The link never carries the token.
4. Reload Obsidian to start sync with the new vault location.

If you change the vault location, reload Obsidian. Plain `http` works, but the
plugin warns when a remote host uses it.

## Security

- **The access token is in Obsidian's secret storage**, not in the vault. The
  plugin settings file (`.obsidian/plugins/vadevault/data.json`) holds only the
  vault location and the secret id. A token from an older version moves there
  on the first load. **Other plugins can read the secret storage**, so install
  only plugins you trust. Tokens are per-vault and revocable/rotatable on your
  VadeVault server — if one leaks, rotate it there. Obsidian has no way to
  delete a secret, so revoke an old token on the server.
- **Platform storage is not yet verified.** Where Obsidian keeps the secret on
  Linux, macOS, Windows, Android and iOS, and whether Obsidian Sync copies it to
  other devices, needs a device check. If it does not sync, enter the token on
  each device.
- **Use HTTPS.** Point the vault location at an `https://` server. The plugin
  warns in settings when a remote `http://` location would send your token in
  cleartext. It sends the token as `Authorization: Bearer`, and only to the
  origin of the vault location.
- **No end-to-end encryption yet.** Notes and attachments are stored in plaintext
  on the server; use only a server you trust until the encryption milestone lands.
- **Replicated documents are treated as untrusted:** the plugin validates every
  incoming file path and only ever writes inside your vault (no path traversal,
  no writes to `.obsidian/` or `.trash/`).

## Limitations

- **Maximum file size.** A file larger than Settings → VadeVault → **Maximum file
  size (MB)** does not sync. The default is 50 MB and the highest value is 64 MB
  (1 MB = 1,048,576 bytes). The plugin shows a notice once for each such file.
- **Memory.** The plugin holds a whole file in memory while it syncs it. A 50 MB
  file needs about 150 to 250 MB for a short time. This can be too much on a phone.
- Conflicts resolve last-write-wins; there is no manual merge UI yet.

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
   In the same PR, update `compat.json`. `serverMin` is the oldest server that works
   with this plugin. `serverPair` is the server version that ships with this plugin.
2. Commit the change and merge it to `main`.
3. Tag the merge commit with the bare version and push the tag:
   `git tag 0.1.1 && git push origin 0.1.1`.

The Release workflow checks that the files match the tag, runs `make ci`,
and creates the GitHub release. The first line of the notes is the "Compatible with" line.
The release stops before it creates anything if `compat.json` has a missing or invalid value.
To preview the line, run `make release-compat`.

## License

VadeVault is free software under the GNU General Public License, version 3 or (at your option) any later version. See [`LICENSE`](LICENSE).
