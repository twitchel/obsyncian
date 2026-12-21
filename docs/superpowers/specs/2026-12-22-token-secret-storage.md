# VadeVault — Token in SecretStorage (Spec Addendum, issue #30)

This addendum amends `2026-07-16-vadevault-plugin-design.md`. Where the two
disagree, this addendum wins for the access token only.

Sections amended in the design spec:

- **Connection model**: the access token no longer lives in plugin settings on disk.
- **Two ways to connect**: the setup link stores the token in SecretStorage.
- **Security model & trust boundaries**: the "stored unencrypted" statement ends.
- **Mobile**: the minimum Obsidian version rises.

## Context

The plugin keeps its settings in `.obsidian/plugins/vadevault/data.json`, inside
the vault. `loadSettings()` in `src/main.ts` merges `loadData()` into
`DEFAULT_SETTINGS`. `saveSettings()` passes the whole `settings` object to
`saveData()`. The object holds `accessToken`, so the token goes to disk in clear
text. A backup, a git repo or another sync tool can then copy it.

Three code paths write the token: the Settings tab (`src/SettingsTab.ts`), the
setup link (`src/setup/handleSetupLink.ts`) and the load of an old `data.json`.
Four paths read it: `settingsError`, `createRemotePouch`, `scrubError` through
`secrets()` in `src/main.ts`, and `testConnection`.

## Decision

SecretStorage (`app.secretStorage`) wins. There is no `data.json` fallback.

| Option | Risk |
|---|---|
| `data.json` (today) | The token is in clear text inside the vault. Backups, git and other sync tools copy it. A warning text is the only control. |
| SecretStorage | The plugin needs a newer Obsidian. The storage location is not documented in the typings (see Platform storage). The token is in Obsidian's store, not in the vault, but any plugin can read it: `getSecret` takes only an id. A bug in the migration can lose the token. |

SecretStorage removes the leak through the vault. It does not hide the token from
other plugins. The README must say this.

## API (from `obsidian.d.ts`)

`App.secretStorage: SecretStorage` (@since 1.11.4). `SecretStorage` extends
`Events` (@since 1.11.4):

- `setSecret(id: string, secret: string): void`. Synchronous. The id is
  "lowercase alphanumeric ID with optional dashes". It throws an `Error` if the id
  is invalid.
- `getSecret(id: string): string | null`. Synchronous. It returns `null` if the
  secret is not found.
- `listSecrets(): string[]`. Synchronous. It returns the secret ids.

The typings show no delete method and no named event. The typings do not state
whether the ids are shared by all plugins. Treat them as shared. Use a prefixed id.

`SecretComponent` (class @since 1.11.1) has `constructor(app, containerEl)`,
`setValue(value: string)` (@since 1.11.4) and
`onChange(cb: (value: string | null) => unknown)` (@since 1.11.4). It extends
`BaseComponent`, so `Setting.addComponent` can host it.

`SettingSecretControl` (`type: 'secret'`, @since 1.13.2) belongs to the new
settings page API (`SettingPage`, @since 1.13.0). Its comment says it "persists the
secret's key (a string reference), not the secret itself".

## minAppVersion

Set `minAppVersion` to **1.11.4**. Use `SecretComponent` and `app.secretStorage`.

Reasons:

1. 1.11.4 is the first version where `app.secretStorage`, `setValue` and `onChange`
   all exist. The class alone (1.11.1) is not enough.
2. The current tab extends `PluginSettingTab` and uses `Setting`. `SettingSecretControl`
   needs the `SettingPage` API (1.13.0 and later). Moving to it means a rewrite of
   the tab and a floor of 1.13.2 for no gain in the token path.
3. A lower floor keeps more users on the plugin.

A user on an older Obsidian does not see the plugin in the community list. An
installed plugin on an older Obsidian does not load. There is no fallback. The
release notes must state the new floor.

## Platform storage (unverified)

The typings state only that `SecretStorage` stores secrets by id. They do not
state where, or how, it keeps them on any platform. They do not state whether it
works on iOS and Android. The plugin has `isDesktopOnly: false`.

**Unverified: needs a device check on desktop, Android and iOS.** Checks:

1. On each platform, call `setSecret`, restart Obsidian, then call `getSecret`.
   The value must persist.
2. On desktop, search the vault and `.obsidian/` for the token. It must not appear
   in any file.
3. On desktop, find where Obsidian keeps the secret on Linux, macOS and Windows.
   Record the result in the README.
4. Confirm that `SecretComponent` renders and saves on Android and iOS.
5. Confirm that Obsidian Sync does not copy the secret to another device. Record
   the result. The token then needs a manual entry on each device.

Do not release until checks 1, 2 and 4 pass on all three platforms.

## Migration

The user does nothing and sync does not stop. The plugin migrates on load.

Settings on disk gain `accessTokenSecretId` (string, default
`vadevault-access-token`). The `accessToken` field leaves the persisted type.

`loadSettings()` runs these steps:

1. Read `data.json` through `loadData()`.
2. If the data has no `accessToken` field with a non-empty string, go to step 7.
3. Let `old` be that string. Let `id` be `accessTokenSecretId`, or the default.
4. If `getSecret(id)` already returns `old`, go to step 6.
5. Call `setSecret(id, old)`. This overwrites a different stored value. Then call
   `getSecret(id)`. If the result is not equal to `old`, stop the migration. Keep
   `data.json` unchanged. Log "token migration failed" without the token. Use `old`
   in memory for this run.
6. Delete `accessToken` from the data. Write the data with `saveData()`. Use `old`
   in memory.
7. Set the in-memory token to `getSecret(id)`, or the empty string if it is `null`.

Failure cases:

- `setSecret` throws: step 5 stops. `data.json` keeps the token. Sync runs with the
  in-memory token. The next load tries again.
- The read-back differs: same as above.
- `saveData` fails after step 5: the token is in both places. The next load takes
  step 4 and tries to save again.
- The app closes between steps 5 and 6: same result as the previous case.
- `secretStorage` is missing at run time: this cannot occur above the floor. Treat
  it as "not configured" and keep `data.json` unchanged.

The order never removes the old field before the new copy is read back.

## Settings tab and setup link changes

In `src/SettingsTab.ts`:

1. Replace the password text field for the token with a `SecretComponent` inside a
   `Setting` (`addComponent`). Call `setValue(accessTokenSecretId)`.
2. In `onChange`, store the returned id in `settings.accessTokenSecretId`. This assumes `onChange` returns an id (see Open questions 1). Read the
   token with `getSecret`. Update the in-memory token. Call `saveSettings()`.
3. Replace the "stored unencrypted" banner (from #26). The new text states that
   the token is in Obsidian's secret storage, not in the vault, and that other
   plugins can read it. Keep the revoke advice.

In `src/setup/handleSetupLink.ts`: replace `plugin.settings.accessToken = result.token`
with a call to a plugin method `setAccessToken(token)`. That method runs the
write-and-read-back of steps 5 and 6. If it fails, the handler shows a Notice
and does not report setup as saved. The Notice must not include the token.

`saveSettings()` must build the object for `saveData()` from the persisted fields
only. It must never spread the in-memory token into it.

## Testability

Core logic must not import `obsidian`. Add `src/secrets/SecretStore.ts`:

```ts
export interface SecretStore {
  get(id: string): string | null;
  set(id: string, value: string): void; // throws on an invalid id
}
```

`src/main.ts` passes an adapter over `app.secretStorage`. Tests pass a
`Map`-backed fake. Add the pure functions `migrateToken(data, store)` and
`toPersisted(settings)` in `src/secrets/` and `src/settings.ts`.

Tests (write each first, confirm it fails for the right reason):

1. With the fake store, `setAccessToken` then a fresh load returns the same token.
2. The object that `saveSettings()` passes to `saveData()` has no token, at any
   depth. Check the serialised JSON for the token text.
3. With an empty store, load gives the "not configured" state
   (`settingsError` returns "Access token is not set."). It does not throw.
4. Migration moves the token: the store has it, the saved data has no
   `accessToken`.
5. Migration with a failing `set` keeps the token in the data and in memory.
6. Migration with a wrong read-back keeps the token in the data.
7. Migration with an existing different secret overwrites it with the `data.json` token.
8. Migration is idempotent: a second run changes nothing.
9. No log call in any test contains the token.

## Docs to update

- `README.md`, Security section: replace the "stored unencrypted" bullet. State the
  new storage, that other plugins can read it, and the platform results.
- `README.md`: state the minimum Obsidian version.
- `CLAUDE.md`: update the connection model and the module map.
- Design spec: apply the amendments listed at the top.
- `manifest.json` and `versions.json`: set `minAppVersion` to 1.11.4.
- `docs/superpowers/plans/2026-12-15-roadmap.md`: mark #30 done when it ships.

## Open questions

1. Does `SecretComponent.onChange` return a secret id or the secret value? The
   typings do not say. The `SettingSecretControl` comment says it persists the
   secret's key, not the secret, so this addendum assumes an id. A device check
   must confirm this before the Settings tab change.
2. Does the user choose the secret id, or does the plugin fix it? The component
   may let the user pick any stored secret. The design above accepts any id.
3. Is the secret store shared between devices by Obsidian Sync? See check 5.
4. Is there a way to delete a secret? The typings show none. After migration the
   token stays in the store if the user revokes it. Revoke on the server.
5. Should a later release also store the setup link's single-use code? The code is
   short-lived, so this addendum keeps it in memory only.
