import { createHash } from "node:crypto";
import { compareFindingOccurrences, type DeltaIssue } from "./finding-occurrences";
import { matchesProfile } from "../audit-engine/scan-manifest";
import type { ScanManifest } from "../audit-engine/scan-manifest";

type Finding = {
  id?: string;
  title?: string;
  severity?: string;
  category?: string;
  description?: string;
  ruleId?: string;
  rule_id?: string;
  type?: string;
  selector?: string;
  element?: string;
};

export interface CiAudit {
  job_id?: string;
  status?: string;
  url?: string;
  mode?: string;
  issues?: Finding[] | Record<string, Finding[]>;
  error?: string;
  total_issues?: number;
  total_pages?: number;
  engine_version?: string;
  ruleset_version?: string;
  metadata?: {
    partial?: boolean;
    keyboard_walk_partial?: boolean;
    blocked?: boolean;
    retryable?: boolean;
    failure_reason?: string;
    skipped_checks?: string[];
    scanManifest?: ScanManifest;
  };
}

export function validJobId(id: unknown): id is string {
  return typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id);
}

export type FindingSnapshot = {
  jobId?: string;
  profile: string;
  limitedWalk?: true;
  issues: DeltaIssue[];
};

/** Older CLI results omit pagination fields. A declared total must match
 * the complete list, including when a newer client has joined all pages. */
export function hasCompleteIssueCount(result: CiAudit, count: number): boolean {
  if (result.total_issues !== undefined) return result.total_issues === count;
  return result.total_pages === undefined || result.total_pages === 1 ||
    (result.total_pages === 0 && count === 0);
}

export function hasIncompleteScan(result: CiAudit): boolean {
  const meta = result.metadata;
  const manifest = meta?.scanManifest;
  if (meta?.partial || meta?.blocked || meta?.retryable || meta?.failure_reason ||
      meta?.skipped_checks?.length) return true;
  if (!manifest) return false;
  return manifest.partial !== false ||
    !Array.isArray(manifest.skipped) || manifest.skipped.length > 0 ||
    !Array.isArray(manifest.advancedSkipped) || manifest.advancedSkipped.length > 0 ||
    !Array.isArray(manifest.requested) || !manifest.requested.length ||
    !Array.isArray(manifest.completed) || !Array.isArray(manifest.advanced) ||
    !Array.isArray(manifest.advancedCompleted) || !matchesProfile(manifest, manifest);
}

export function snapshot(
  result: CiAudit,
  target: string,
  mode: string,
): FindingSnapshot {
  const manifest = result.metadata?.scanManifest;
  if (manifest && (manifest.cache !== "fresh" || manifest.mode !== mode)) {
    throw new Error(
      "Incomplete or cached scan manifest. Cannot compare findings.",
    );
  }
  if (
    result.mode !== mode ||
    !result.url ||
    new URL(result.url).href !== new URL(target).href ||
    hasIncompleteScan(result)
  ) {
    throw new Error(
      "Incomplete or incompatible audit. Cannot compare findings.",
    );
  }
  const findings = Array.isArray(result.issues)
    ? result.issues
    : Object.entries(result.issues ?? {}).flatMap(([category, items]) =>
        items.map((item) => ({ ...item, category: item.category ?? category })),
      );
  if (!hasCompleteIssueCount(result, findings.length)) {
    throw new Error("Incomplete audit pagination. Cannot compare findings.");
  }
  const issues = findings.map((issue: Finding) => {
    const message = issue.title ?? issue.description;
    if (!message?.trim() || !issue.severity?.trim())
      throw new Error("Incomplete finding identity");
    const id = issue.ruleId ?? issue.rule_id;
    // The pinned CLI synthesizes IDs ending in the array index when no rule is supplied.
    const rule =
      id && !id.startsWith("synthetic/") ? id : (issue.type ?? message);
    const selector = issue.selector ?? issue.element;
    return {
      ruleId: `${issue.category ?? "general"}/${rule}`,
      message,
      severity: issue.severity.trim().toLowerCase(),
      selector: selector
        ? createHash("sha256").update(selector).digest("hex")
        : undefined,
    };
  });
  const profile = JSON.stringify([
    new URL(target).href,
    mode,
    result.engine_version,
    result.ruleset_version,
    manifest?.version,
    manifest?.engineVersion,
    manifest?.rulesetVersion,
    manifest?.requested,
    manifest?.advanced,
  ]);
  return {
    profile,
    issues,
    ...(result.metadata?.keyboard_walk_partial && { limitedWalk: true as const }),
    ...(validJobId(result.job_id) ? { jobId: result.job_id } : {}),
  };
}

// Flattened responses can omit the category. Older snapshots also use
// "general" for those findings. Other keyboard checks run independently.
export function fromTabWalk({ ruleId }: DeltaIssue): boolean {
  const slash = ruleId.indexOf("/");
  const category = ruleId.slice(0, slash);
  const rule = ruleId.slice(slash + 1);
  return ((category === "accessibility" || category === "general") &&
    (rule === "custom/keyboard-trap" || rule === "custom/keyboard-order_mismatch")) ||
    ((category === "keyboard" || category === "general") &&
      (rule === "trap" || rule === "order_mismatch"));
}

export function compareCiSnapshots(
  before: FindingSnapshot | undefined,
  after: FindingSnapshot,
) {
  if (
    !before ||
    before.profile !== after.profile ||
    !Array.isArray(before.issues) ||
    !before.issues.every(
      (item) =>
        item &&
        typeof item.message === "string" &&
        typeof item.ruleId === "string" &&
        typeof item.severity === "string" &&
        item.severity.trim().length > 0,
    )
  ) {
    throw new Error(
      "A matching finding baseline is required. Update the baseline on the base branch.",
    );
  }
  // Older saved baselines lowercased severities but kept surrounding spaces.
  const baseline = before.issues.map((issue) => ({
    ...issue,
    severity: issue.severity.trim().toLowerCase(),
  }));
  const delta = compareFindingOccurrences({ issues: baseline }, after);
  // Keep the occurrence matcher intact. Only an unmatched finding can
  // depend on a control the opposite walk never reached.
  const notChecked = [
    ...(before.limitedWalk ? delta.new_findings.filter(fromTabWalk) : []),
    ...(after.limitedWalk ? delta.fixed_findings.filter(fromTabWalk) : []),
  ];
  const unchecked = new Set(notChecked);
  const added = delta.new_findings.filter((issue) => !unchecked.has(issue));
  const resolved = delta.fixed_findings.filter((issue) => !unchecked.has(issue));
  const worse = delta.regressed_findings;
  const better = delta.improved_findings;
  const unchanged =
    after.issues.length - delta.new_findings.length - worse.length - better.length;
  const newCritical =
    added.filter((item) => item.severity === "critical").length +
    worse.filter((item) => item.to === "critical").length;
  const counts = {
    added: added.length,
    resolved: resolved.length,
    unchanged,
    regressed: worse.length,
    improved: better.length,
    newCritical,
    ...(notChecked.length > 0 && { notChecked: notChecked.length }),
  };
  return { added, resolved, worse, better, counts, notChecked };
}

/**
 * Calculate overall score from individual scores
 */
export function calculateOverallScore(
  scores: Record<string, number | null>,
): number | null {
  if (!scores || Object.keys(scores).length === 0) {
    return null;
  }
  // If there's an explicit overall score, use it
  if (typeof scores.overall === "number") {
    return scores.overall;
  }
  if (typeof scores.ux === "number") {
    return scores.ux;
  }
  // Calculate average of all numeric scores
  const numericScores = Object.values(scores).filter(
    (v): v is number => typeof v === "number" && Number.isFinite(v),
  );
  if (numericScores.length === 0) {
    return null;
  }
  return Math.round(
    numericScores.reduce((sum, v) => sum + v, 0) / numericScores.length,
  );
}
