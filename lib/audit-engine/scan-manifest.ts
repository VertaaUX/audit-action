import { CURRENT_ENGINE_VERSION, RULESET_VERSION } from "./engine-version";

export const SCAN_CONTRACT_VERSION = 1;
export const CORE_CATEGORIES = [
  "accessibility",
  "keyboard",
  "usability",
  "clarity",
  "ia",
  "conversion",
  "semantic",
] as const;
export type ScanCategory = (typeof CORE_CATEGORIES)[number];
export type ScanOptions = {
  categories?: ScanCategory[];
  mode?: "basic" | "standard" | "deep";
  /** Internal verification runs must never consume a cached observation. */
  fresh?: boolean;
  /** Internal to a single fresh scan. Excluded from profiles and serialized results. */
  axeRecheck?: unknown;
};

export function scanProfile(options?: ScanOptions) {
  const selected = options?.categories;
  const requested = CORE_CATEGORIES.filter(
    (key) => !selected?.length || selected.includes(key),
  );
  // The public category filter controls the seven core checks only.
  const advanced = ["cognitive", "friction", "cta", "visual-hierarchy"];
  if (process.env.AUDIT_ENABLE_CSS_MODERNIZATION_ANALYZER === "true") {
    advanced.push("css-modernization");
  }
  return {
    version: SCAN_CONTRACT_VERSION,
    engineVersion: CURRENT_ENGINE_VERSION,
    rulesetVersion: RULESET_VERSION,
    mode: options?.mode ?? "standard",
    requested,
    advanced,
  };
}

export type ScanManifest = ReturnType<typeof scanProfile> & {
  completed: ScanCategory[];
  skipped: ScanCategory[];
  advancedCompleted: string[];
  advancedSkipped: string[];
  partial: boolean;
  freshness: "required" | "allow-cache";
  cache: "fresh" | "memory" | "persistent";
  /** Browser address matched the requested URL before and after analysis. */
  targetMatched?: boolean;
  /** Original observation time, retained when a result is reused. */
  observedAt: string;
};

export function scanManifest(
  profile: ReturnType<typeof scanProfile>,
  observedAt: string,
  skipped: readonly string[],
  advancedCompleted: string[],
  fresh = false,
): ScanManifest {
  const missing = profile.requested.filter((key) => skipped.includes(key));
  return {
    ...profile,
    completed: profile.requested.filter((key) => !skipped.includes(key)),
    skipped: missing,
    advancedCompleted,
    advancedSkipped: profile.advanced.filter(
      (key) => !advancedCompleted.includes(key),
    ),
    partial: missing.length > 0,
    freshness: fresh ? "required" : "allow-cache",
    cache: "fresh",
    observedAt,
  };
}

/** A cache key alone is insufficient proof that the stored run is comparable. */
export function matchesProfile(
  manifest: ScanManifest,
  profile: ReturnType<typeof scanProfile>,
): boolean {
  return (
    manifest.version === profile.version &&
    manifest.engineVersion === profile.engineVersion &&
    manifest.rulesetVersion === profile.rulesetVersion &&
    manifest.mode === profile.mode &&
    manifest.requested?.join(",") === profile.requested.join(",") &&
    manifest.completed?.join(",") === profile.requested.join(",") &&
    manifest.advanced?.join(",") === profile.advanced.join(",") &&
    manifest.advancedCompleted?.join(",") === profile.advanced.join(",")
  );
}
