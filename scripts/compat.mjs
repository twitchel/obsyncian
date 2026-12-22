// Pure builder for the "Compatible with" line that starts each release note.

const SEMVER = /^\d+\.\d+\.\d+$/;

/** @param {string} name @param {unknown} value */
function plain(name, value) {
  if (value === undefined || value === null || value === "") throw new Error(`${name} is missing`);
  if (typeof value !== "string" || !SEMVER.test(value)) {
    throw new Error(`${name} must be a plain X.Y.Z version: ${JSON.stringify(value)}`);
  }
  return value;
}

/**
 * @param {string} pluginVersion
 * @param {string} serverMin  oldest server version that works with this plugin
 * @param {string} serverPair server version released with this plugin
 */
export function compatLine(pluginVersion, serverMin, serverPair) {
  const v = plain("plugin version", pluginVersion);
  const min = plain("serverMin", serverMin);
  const pair = plain("serverPair", serverPair);
  return `**Compatible with:** VadeVault server ${min} or later. Pair: plugin ${v} with server ${pair}.`;
}
