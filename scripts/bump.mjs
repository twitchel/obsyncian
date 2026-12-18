// Pure release-version logic. No file or process access, so tests run in Node.

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

/** @param {string} v */
function parse(v) {
  const m = SEMVER.exec(v);
  if (!m) throw new Error(`not a plain X.Y.Z version (no "v" prefix): ${JSON.stringify(v)}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** True when a is newer than b. */
function isNewer(a, b) {
  const [pa, pb] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] > pb[i];
  return false;
}

/**
 * Resolve a bump argument ("patch", "minor", "major" or "X.Y.Z") against the current version.
 * @param {string} current
 * @param {string} arg
 */
export function nextVersion(current, arg) {
  const [maj, min, pat] = parse(current);
  if (arg === "patch") return `${maj}.${min}.${pat + 1}`;
  if (arg === "minor") return `${maj}.${min + 1}.0`;
  if (arg === "major") return `${maj + 1}.0.0`;
  parse(arg);
  return arg;
}

/**
 * Set the version in manifest, package and versions maps. Returns new objects.
 * @param {{manifest: any, pkg: any, versions: Record<string,string>}} files
 * @param {string} version
 */
export function bumpFiles(files, version) {
  parse(version);
  if (!isNewer(version, files.manifest.version)) {
    throw new Error(`${version} is not newer than ${files.manifest.version}`);
  }
  return {
    manifest: { ...files.manifest, version },
    pkg: { ...files.pkg, version },
    // Obsidian reads this map to pick a compatible release for older app versions.
    versions: { ...files.versions, [version]: files.manifest.minAppVersion },
  };
}

/**
 * Throw unless every file carries the given version (the release tag).
 * @param {{manifest: any, pkg: any, versions: Record<string,string>}} files
 * @param {string} version
 */
export function checkInStep(files, version) {
  parse(version);
  if (files.manifest.version !== version) {
    throw new Error(`manifest.json version ${files.manifest.version} != ${version}`);
  }
  if (files.pkg.version !== version) {
    throw new Error(`package.json version ${files.pkg.version} != ${version}`);
  }
  if (!(version in files.versions)) {
    throw new Error(`versions.json has no entry for ${version}`);
  }
}
