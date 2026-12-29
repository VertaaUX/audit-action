/**
 * Shared markdown renderer for GitHub Action PR comment + Job Summary (DEVX-04 D-16).
 *
 * Produces a single SummaryShape consumed by both renderers so the PR comment
 * and the core.summary Job Summary stay in sync from one shape.
 *
 * RESEARCH Pattern 6: factor the shared markdown builder out of pr-comment-formatter.ts.
 */

// Local severity union matching lib/audit/severity.ts (Phase 137 VOICE-02).
// Inlined here because action/tsconfig.json uses rootDir=./src and cannot
// reach outside the action package at compile time.
type Severity = "critical" | "high" | "medium" | "low" | "info";

// D-16: canonical 5-tier severity emoji palette shared across web, PDF, OG,
// CLI, MCP, SDK, and Action.
export const SEVERITY_EMOJI: Record<Severity, string> = {
  critical: "❌",
  high: "⚠️",
  medium: "🟡",
  low: "🔵",
  info: "ℹ️",
};

export const OVERALL_PASS_EMOJI = "✅";

interface IssueCounts {
  critical: number;
  high: number;
  medium: number;
  low: number;
  info: number;
}

/**
 * Return overall status emoji.
 * Pass (✅) when no critical or high findings; warn (⚠️) otherwise.
 */
export function getOverallEmoji(counts: IssueCounts): string {
  if (counts.critical === 0 && counts.high === 0) {
    return OVERALL_PASS_EMOJI;
  }
  return SEVERITY_EMOJI.high;
}

export interface SummaryRow {
  severity: Severity;
  count: number;
  detail: string;
}

export interface SummaryShape {
  heading: string;
  runDetails: string;
  rows: SummaryRow[];
  reportUrl: string;
}

interface SummaryAudit {
  url: string;
  score?: number;
  jobId?: string;
  counts: IssueCounts;
  reportUrl?: string;
  shortSha?: string;
  timestamp?: string;
}

/**
 * Build the shared SummaryShape consumed by both the PR-comment renderer and
 * the core.summary Job Summary writer.
 */
export function buildSummary(audit: SummaryAudit): SummaryShape {
  const { url, score, jobId, counts, shortSha, timestamp } = audit;
  const emoji = getOverallEmoji(counts);
  const scoreLabel = score !== undefined ? `${score}/100` : "N/A";
  const heading = `VertaaUX UX audit. ${emoji} ${scoreLabel}`;
  const shaLabel = shortSha ?? "";
  const tsLabel = timestamp ?? new Date().toISOString();
  const runDetails = [shaLabel && `Commit ${shaLabel}`, tsLabel]
    .filter(Boolean)
    .join(", ");

  const reportUrl =
    audit.reportUrl ??
    (jobId ? `https://vertaaux.ai/reports/${jobId}` : `https://vertaaux.ai`);

  // Explicit destructuring avoids generic object injection sink.
  const rows: SummaryRow[] = [
    { severity: "critical", count: counts.critical, detail: url },
    { severity: "high", count: counts.high, detail: url },
    { severity: "medium", count: counts.medium, detail: url },
    { severity: "low", count: counts.low, detail: url },
    { severity: "info", count: counts.info, detail: url },
  ];

  return { heading, runDetails, rows, reportUrl };
}
