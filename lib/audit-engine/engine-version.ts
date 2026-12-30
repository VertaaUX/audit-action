/**
 * Audit engine version utilities (BASE-01, BASE-03).
 *
 * The engine version is persisted on every Audit row so that later deltas
 * can refuse (or explicitly allow) cross-major comparisons where rule
 * behaviour may have changed in incompatible ways.
 *
 * 5.0.0: axe-core findings count in production for the first time (#2270).
 */

export const CURRENT_ENGINE_VERSION = "5.0.0";
export const RULESET_VERSION = "1.0.0";

export interface EngineVersion {
  major: number;
  minor: number;
  patch: number;
}

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/;

export function parseEngineVersion(v: string): EngineVersion {
  const match = SEMVER_RE.exec(v);
  if (!match) {
    throw new Error(`invalid engine version: ${v}`);
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

/** Rows stored before the version was recorded. */
export const LEGACY_ENGINE_VERSION = "4.0.0";

/** The version that produced a stored result, from its scan manifest. */
export function storedEngineVersion(metadata: unknown): string {
  const manifest: unknown =
    typeof metadata === "object" && metadata !== null ? Reflect.get(metadata, "scanManifest") : null;
  const version: unknown =
    typeof manifest === "object" && manifest !== null ? Reflect.get(manifest, "engineVersion") : null;
  return typeof version === "string" && SEMVER_RE.test(version) ? version : LEGACY_ENGINE_VERSION;
}

/**
 * Whether two stored scores may be subtracted. Another engine major measured
 * other things, so the difference says nothing about the page (#2270). Unlike
 * `isCrossMajor` this never throws: it runs while pages render.
 */
export function areScoresComparable(a?: string | null, b?: string | null): boolean {
  const major = (version?: string | null) =>
    parseEngineVersion(version && SEMVER_RE.test(version) ? version : LEGACY_ENGINE_VERSION).major;
  return major(a) === major(b);
}

export function isCrossMajor(a: string, b: string): boolean {
  return parseEngineVersion(a).major !== parseEngineVersion(b).major;
}
