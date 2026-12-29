/**
 * Audit engine version utilities (BASE-01, BASE-03).
 *
 * The engine version is persisted on every Audit row so that later deltas
 * can refuse (or explicitly allow) cross-major comparisons where rule
 * behaviour may have changed in incompatible ways.
 */

export const CURRENT_ENGINE_VERSION = "4.0.0";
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

export function isCrossMajor(a: string, b: string): boolean {
  return parseEngineVersion(a).major !== parseEngineVersion(b).major;
}
