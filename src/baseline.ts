/**
 * Baseline module for VertaaUX GitHub Action
 * Handles regression detection via committed baseline file
 */

/* eslint-disable security/detect-non-literal-fs-filename, security/detect-object-injection -- fs paths are validated by resolveBaselinePath() / validateBaselineFile(); page-keyed object access is the data shape of BaselineData.pages */

import * as fs from "fs";
import { execFileSync } from "node:child_process";
import { sep } from "node:path";
import type { FindingSnapshot } from "./findings.js";
import * as core from "@actions/core";

import { BASELINE_BASENAME_PATTERN } from "./config.js";
import { readFileNoFollow, resolveInsideCheckout, writeFileNoFollow } from "./lib/checkout-path.js";

export interface BaselineScores {
  engine_version?: string;
  /** This row uses a case-sensitive canonical URL key. */
  exact_url?: true;
  /** Requested scan mode. Older score-only files did not store it. */
  mode?: string;
  overall?: number;
  usability?: number;
  accessibility?: number;
  clarity?: number;
  issues_count?: number;
  findings?: FindingSnapshot;
  /** A score-only update must not turn old walk findings into a full snapshot. */
  pendingWalk?: FindingSnapshot;
}

export interface BaselineData {
  version: number;
  updated: string;
  pages: Record<string, BaselineScores>;
}

export interface ScoreComparison {
  overall?: { current: number; baseline: number; delta: number };
  usability?: { current: number; baseline: number; delta: number };
  accessibility?: { current: number; baseline: number; delta: number };
  clarity?: { current: number; baseline: number; delta: number };
  hasRegression: boolean;
  isNewPage: boolean;
  skippedReason?: "engine-mismatch" | "engine-unknown";
}

export interface CurrentScores {
  overall?: number;
  usability?: number;
  ux?: number;
  accessibility?: number;
  clarity?: number;
}

/** Never substitute the requested alias ("latest") or the version bundled in the Action. */
export function measuredVersion(value: unknown): string | undefined {
  return typeof value === "string" && /^(0|[1-9]\d*)\.\d+\.\d+$/.test(value) ? value : undefined;
}

const DEFAULT_BASELINE_PATH = ".vertaaux-baseline.json";

/**
 * Resolve `baselinePath` against `process.cwd()` and assert the result stays
 * inside the repository checkout.
 *
 * Layer 1 in `config.ts` already rejects absolute paths and `..` traversal at
 * input time; this is belt-and-braces in case a future code path reaches the
 * fs APIs without going through that validator (CWE-22 defense in depth).
 */
function resolveBaselinePath(baselinePath: string | undefined): string {
  return resolveInsideCheckout(baselinePath || DEFAULT_BASELINE_PATH, "baseline path", BASELINE_BASENAME_PATTERN);
}

/** Match the CLI's HTTPS default and the URL identity in finding snapshots. */
export function normalizeUrl(url: string): string {
  const target = /^https?:\/\//i.test(url) ? url : `https://${url}`;
  return new URL(target).href;
}

// Earlier v1 files folded case everywhere and removed one trailing slash.
function legacyKey(url: string): string {
  const parsed = new URL(url);
  if (parsed.pathname.length > 1 && parsed.pathname.endsWith("/")) {
    parsed.pathname = parsed.pathname.slice(0, -1);
  }
  return parsed.href.toLowerCase();
}

function storedProfile(snapshot: FindingSnapshot | undefined): unknown[] | undefined {
  const profile = snapshot?.profile;
  if (typeof profile !== "string") return;
  try {
    const data: unknown = JSON.parse(profile);
    if (Array.isArray(data)) return data;
  } catch {
    // Never log baseline contents or parser errors from the checkout.
  }
}

function profileTarget(page: BaselineScores | null | undefined): string | undefined {
  // A score-only update can leave the pending walk as the sole record of
  // the original page. Never let a folded key move those scores to a sibling.
  const active = snapshotTarget(page?.findings);
  const pending = snapshotTarget(page?.pendingWalk);
  if (active && pending && active !== pending) {
    throw new Error("Conflicting baseline URLs. Review the saved page before updating.");
  }
  return active ?? pending;
}

function snapshotTarget(snapshot: FindingSnapshot | undefined): string | undefined {
  const target = storedProfile(snapshot)?.[0];
  if (typeof target !== "string") return;
  try {
    return new URL(target).href;
  } catch {
    // A malformed URL provides no evidence for a legacy key.
  }
}

/** Legacy score rows have no mode. Finding snapshots have always included one. */
export function matchesBaselineMode(page: BaselineScores | undefined, mode: string): boolean {
  if (page?.mode !== undefined && page.mode !== mode) return false;
  // A score-only refresh can retain older walk evidence separately. A
  // contradictory mode must still block a write or strict comparison.
  return [page?.findings, page?.pendingWalk].every(
    (snapshot) => snapshot === undefined || storedProfile(snapshot)?.[1] === mode,
  );
}

const AMBIGUOUS_BASELINE = "Ambiguous legacy baseline URL. Verify its spelling on the trusted branch before checking regression.";

/** Restore a legacy finding snapshot's actual address before any lookup or write. */
export function alignBaselinePage(baseline: BaselineData | null, url: string, strict = false): void {
  if (!baseline) return;
  const key = normalizeUrl(url);
  const old = legacyKey(key);
  const { pages } = baseline;
  const exact = profileTarget(pages[key]);
  if (exact && exact !== key && (key !== old || pages[key]?.exact_url || legacyKey(exact) !== key)) {
    throw new Error("The stored findings profile does not match the baseline URL.");
  }
  if (strict && !Object.hasOwn(pages, key) && !/^https?:\/\//i.test(url) && Object.hasOwn(pages, url.toLowerCase())) {
    throw new Error(AMBIGUOUS_BASELINE);
  }
  if (!Object.hasOwn(pages, old)) return;
  const page = pages[old];
  if (page?.exact_url === true) return;

  const original = profileTarget(page);
  if (page && original && legacyKey(original) === old) {
    if (original === old || (key !== old && key !== original)) return;
    if (Object.hasOwn(pages, original)) {
      throw new Error("Conflicting legacy baseline entries. Review the saved URLs before updating.");
    }
    pages[original] = page;
    delete pages[old];
  } else if (strict && key !== old && !Object.hasOwn(pages, key)) {
    throw new Error(AMBIGUOUS_BASELINE);
  }
}

/**
 * Load baseline data from file
 * Returns null if file doesn't exist (new repo scenario)
 */
export function loadBaseline(baselinePath?: string, requireValid = false): BaselineData | null {
  const filePath = resolveBaselinePath(baselinePath);

  if (!fs.existsSync(filePath)) {
    core.debug(`Baseline file not found: ${filePath}`);
    return null;
  }

  try {
    const content = readFileNoFollow(filePath);
    const data = JSON.parse(content) as BaselineData;

    // Validate structure
    if (data.version !== 1 || !data.pages || typeof data.pages !== "object" || Array.isArray(data.pages)) {
      throw new Error("Invalid baseline structure");
    }

    return data;
  } catch {
    // The error text is dropped on purpose: JSON.parse quotes the start of the
    // file, which a link could point at another file in the checkout (#1203).
    if (requireValid) throw new Error("Cannot read the existing v1 baseline. Check the file before retrying.");
    core.warning(`Failed to load baseline file at ${filePath}`);
    return null;
  }
}

/** Never trust a PR edit to the file that decides its own finding gate. */
export function loadBaseCommit(baselinePath: string, sha: string): BaselineData {
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error("Missing pull request base SHA");
  const file = baselinePath.split(sep).join("/");
  try {
    const raw = execFileSync("git", ["cat-file", "blob", `${sha}:${file}`], {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" },
      maxBuffer: 8 * 1024 * 1024,
    });
    const data = JSON.parse(raw);
    if (data?.version === 1 && data.pages && typeof data.pages === "object") return data;
  } catch {
    // Do not include file contents or untrusted parser errors in runner logs.
  }
  throw new Error("Cannot read the baseline at the PR base commit. Commit the baseline and fetch the base SHA.");
}

export function isScore(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;
}

const SCORE_FIELDS = ["overall", "usability", "accessibility", "clarity"];
const LEGACY_BASELINE = "The stored baseline for this page has no scores. It was written by Action v1.0.4 or earlier.";
const RECREATE_BASELINE = "To recreate it, run the Action once with update-baseline: true on a trusted branch and commit the file.";

/** Up to v1.0.4 the Action saved only an issue count, because it never read the scores (#2210). */
function isLegacyEntry(page: BaselineScores | null | undefined): boolean {
  return typeof page?.issues_count === "number" && page.findings === undefined &&
    !SCORE_FIELDS.some((field) => Object.hasOwn(page, field));
}

/**
 * Treat a legacy entry as a missing baseline, so it never reads as "no regression".
 * A strict check that cannot replace the entry fails instead.
 */
export function setAsideLegacyEntry(
  baseline: BaselineData | null,
  url: string,
  { failOnRegression, update }: { failOnRegression: boolean; update: boolean },
): BaselineData | null {
  const key = normalizeUrl(url);
  if (!baseline || !Object.hasOwn(baseline.pages, key) || !isLegacyEntry(baseline.pages[key])) return baseline;
  if (failOnRegression && !update) throw new Error(`${LEGACY_BASELINE} ${RECREATE_BASELINE}`);

  core.warning(
    `${LEGACY_BASELINE} Scores are not compared in this run. ` +
      (update ? "If the check passes, the Action writes a new baseline." : RECREATE_BASELINE),
  );
  const pages = Object.fromEntries(Object.entries(baseline.pages).filter(([page]) => page !== key));
  return { ...baseline, pages };
}

/** Missing pages are new. Existing pages must contain usable comparison evidence. */
export function recordedScores(baseline: BaselineData | null, url: string): BaselineScores | undefined {
  const key = normalizeUrl(url);
  if (!baseline || !Object.hasOwn(baseline.pages, key)) return undefined;

  const page = baseline.pages[key];
  const scores = [page?.overall, page?.usability, page?.accessibility, page?.clarity]
    .filter((score) => score !== undefined);
  if (!scores.length || !scores.every(isScore)) {
    throw new Error("Cannot compare against missing or invalid scores in the stored baseline.");
  }
  return page;
}

/**
 * Save updated baseline data to file
 * Preserves other URLs in the baseline while updating the target URL
 */
export function saveBaseline(
  baselinePath: string | undefined,
  url: string,
  scores: CurrentScores,
  issuesCount: number,
  evidence: Pick<BaselineScores, "findings" | "pendingWalk" | "mode"> = {},
  engineVersion?: string,
): void {
  const filePath = resolveBaselinePath(baselinePath);

  // Load existing baseline or create new
  let baseline = loadBaseline(baselinePath, true);

  if (!baseline) {
    baseline = {
      version: 1,
      updated: new Date().toISOString(),
      pages: {},
    };
  }

  alignBaselinePage(baseline, url);
  const normalizedUrl = normalizeUrl(url);

  // Recheck the file read for the write, in case it changed during the scan.
  if (evidence.mode && !matchesBaselineMode(baseline.pages[normalizedUrl], evidence.mode)) {
    throw new Error("Cannot replace a baseline for a different scan mode.");
  }

  baseline.pages[normalizedUrl] = {
    exact_url: true,
    engine_version: engineVersion,
    overall: scores.overall ?? scores.ux,
    usability: scores.usability ?? scores.ux,
    accessibility: scores.accessibility,
    clarity: scores.clarity,
    issues_count: evidence.findings?.issues.length ?? issuesCount,
    ...evidence,
  };

  // Update timestamp
  baseline.updated = new Date().toISOString();

  // Write to file
  try {
    const content = JSON.stringify(baseline, null, 2);
    writeFileNoFollow(filePath, content);
    core.info(`Baseline updated: ${filePath}`);
  } catch (error) {
    core.warning(`Failed to save baseline file: ${error}`);
    throw error;
  }
}

/**
 * Compare current scores to baseline for regression detection
 * Marks an absent URL as a new page
 */
export function compareToBaseline(
  baseline: BaselineData | null,
  url: string,
  currentScores: CurrentScores,
  regressionThreshold: number = 0,
  engineVersion?: string,
): ScoreComparison {
  // No baseline file at all
  if (!baseline) {
    return {
      hasRegression: false,
      isNewPage: true,
    };
  }

  const normalizedUrl = normalizeUrl(url);
  const pageBaseline = baseline.pages[normalizedUrl];

  // URL not in baseline (new page)
  if (!pageBaseline) {
    return {
      hasRegression: false,
      isNewPage: true,
    };
  }

  // Score-only v1 files cannot establish which rules produced the scores.
  const prior = measuredVersion(pageBaseline.engine_version);
  if (!prior || !engineVersion || prior.split(".")[0] !== engineVersion.split(".")[0]) {
    return {
      isNewPage: false,
      hasRegression: false,
      skippedReason: prior && engineVersion ? "engine-mismatch" : "engine-unknown",
    };
  }

  const comparison: ScoreComparison = {
    hasRegression: false,
    isNewPage: false,
  };

  // Helper to compare a single category
  const compareCategory = (
    category: "overall" | "usability" | "accessibility" | "clarity",
    currentKey: keyof CurrentScores = category
  ) => {
    const baselineScore = pageBaseline[category];
    let currentScore = currentScores[currentKey];

    // Handle 'ux' alias for usability/overall
    if (currentScore === undefined && (category === "usability" || category === "overall")) {
      currentScore = currentScores.ux;
    }

    if (baselineScore !== undefined && currentScore !== undefined) {
      const delta = currentScore - baselineScore;
      comparison[category] = {
        current: currentScore,
        baseline: baselineScore,
        delta,
      };

      // Check for regression (score dropped more than threshold)
      if (delta < -regressionThreshold) {
        comparison.hasRegression = true;
      }
    }
  };

  compareCategory("overall");
  compareCategory("usability");
  compareCategory("accessibility");
  compareCategory("clarity");

  return comparison;
}

/**
 * Create a baseline for multiple URLs at once
 * Useful for initial baseline creation
 */
export function createBaseline(
  baselinePath: string | undefined,
  pages: Array<{
    url: string;
    scores: CurrentScores;
    mode?: string;
    issuesCount: number;
  }>
): void {
  const baseline: BaselineData = {
    version: 1,
    updated: new Date().toISOString(),
    pages: {},
  };

  for (const page of pages) {
    const normalizedUrl = normalizeUrl(page.url);
    baseline.pages[normalizedUrl] = {
      exact_url: true,
      mode: page.mode,
      overall: page.scores.overall ?? page.scores.ux,
      usability: page.scores.usability ?? page.scores.ux,
      accessibility: page.scores.accessibility,
      clarity: page.scores.clarity,
      issues_count: page.issuesCount,
    };
  }

  const filePath = resolveBaselinePath(baselinePath);

  const content = JSON.stringify(baseline, null, 2);
  writeFileNoFollow(filePath, content);
  core.info(`Baseline created: ${filePath}`);
}
