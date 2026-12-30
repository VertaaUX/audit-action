/**
 * PR comment formatter (Phase 112 / ECO-04; emoji swap DEVX-04 D-16).
 *
 * Pure function that converts an audit (+ optional baseline comparison +
 * optional policy config) into a GitHub PR-comment markdown artifact. Shared
 * by the GitHub Action (`action/src/comment.ts`) and the MCP tool
 * (`mcp-server/src/tools/format-pr-comment.ts`).
 *
 * Mirrored into mcp-server/src/lib/ and action/src/lib/ because both packages
 * use `rootDir=./src` and cannot import from this file directly (same pattern
 * as lib/audit-delta.ts). Manual sync required.
 *
 * Output format is byte-stable — do NOT tweak whitespace, header text, or
 * marker strings without regenerating the golden fixture in
 * `__tests__/lib/pr-comment-formatter.golden.md`.
 */

import { SEVERITY_EMOJI, OVERALL_PASS_EMOJI } from "./summary-builder.js";
import { escapeInlineMarkdown, safeLinkTarget } from "./sanitize-markdown.js";

// Re-export shared emoji constants so both the PR comment and the Job Summary
// consumers can import from one place (DEVX-04 D-16, RESEARCH Pattern 6).
export { SEVERITY_EMOJI, OVERALL_PASS_EMOJI };

export interface PrCommentScores {
  overall?: number;
  usability?: number;
  ux?: number;
  accessibility?: number;
  clarity?: number;
  [key: string]: number | undefined;
}

export interface PrCommentIssue {
  id?: string;
  title?: string;
  severity?: string;
  category?: string;
  description?: string;
}

export interface PrCommentBaselineComparison {
  overall?: { current: number; baseline: number; delta: number };
  usability?: { current: number; baseline: number; delta: number };
  accessibility?: { current: number; baseline: number; delta: number };
  clarity?: { current: number; baseline: number; delta: number };
  hasRegression: boolean;
  isNewPage: boolean;
  skippedReason?: "engine-mismatch" | "engine-unknown";
}

export interface PrCommentConfig {
  thresholds?: {
    overall?: number;
    usability?: number;
    accessibility?: number;
    clarity?: number;
  };
  failOnCritical?: boolean;
  failOnRegression?: boolean;
  regressionThreshold?: number;
}

export interface PrCommentAudit {
  url: string;
  mode: string;
  jobId?: string;
  scores: PrCommentScores;
  issues: PrCommentIssue[];
  reportUrl?: string;
}

// Comment marker for finding existing comments
export const PR_COMMENT_MARKER = "<!-- vertaaux-audit-comment -->";

/**
 * Return the severity emoji for a given severity string (D-16).
 * Exported so both PR comment and Job Summary consumers share the same icon.
 */
export function formatStatusIcon(severity: string): string {
  const normalized = severity.toLowerCase();
  if (normalized === "critical") return SEVERITY_EMOJI.critical;
  if (normalized === "high") return SEVERITY_EMOJI.high;
  if (normalized === "medium") return SEVERITY_EMOJI.medium;
  if (normalized === "low") return SEVERITY_EMOJI.low;
  return SEVERITY_EMOJI.info;
}

function formatDelta(delta: number | undefined): string {
  if (delta === undefined || delta === null) return "—";
  if (delta > 0) return `+${delta}`;
  if (delta < 0) return `${delta}`;
  return "—";
}

function getScoreStatus(
  score: number | undefined,
  threshold: number | undefined,
  delta: number | undefined,
): string {
  if (score === undefined) return "—";
  if (threshold !== undefined && score < threshold) return "fail";
  if (delta !== undefined && delta < 0) return "warn";
  return "pass";
}

interface GroupedIssues {
  critical: PrCommentIssue[];
  high: PrCommentIssue[];
  medium: PrCommentIssue[];
  warning: PrCommentIssue[];
  low: PrCommentIssue[];
  info: PrCommentIssue[];
}

function groupIssuesBySeverity(issues: PrCommentIssue[]): GroupedIssues {
  const grouped: GroupedIssues = { critical: [], high: [], medium: [], warning: [], low: [], info: [] };
  for (const issue of issues) {
    const severity = (issue.severity ?? "info").trim().toLowerCase();
    if (severity === "critical" || severity === "error") {
      grouped.critical.push(issue);
    } else if (severity === "high") {
      grouped.high.push(issue);
    } else if (severity === "medium") {
      grouped.medium.push(issue);
    } else if (severity === "low") {
      grouped.low.push(issue);
    } else if (severity === "warning" || severity === "warn") {
      grouped.warning.push(issue);
    } else {
      grouped.info.push(issue);
    }
  }
  return grouped;
}

function formatIssue(issue: PrCommentIssue): string {
  const id = issue.id ? `**[${escapeInlineMarkdown(issue.id)}]** ` : "";
  const title = escapeInlineMarkdown(issue.title ?? issue.description ?? "Unknown issue");
  return `- ${id}${title}`;
}

function determineOverallStatus(
  audit: PrCommentAudit,
  comparison: PrCommentBaselineComparison | null,
  config: PrCommentConfig,
): "pass" | "warn" | "fail" {
  const grouped = groupIssuesBySeverity(audit.issues);

  if (config.failOnCritical && grouped.critical.length > 0) return "fail";

  const thresholds = config.thresholds ?? {};
  const scores = audit.scores;
  const checks = [
    { score: scores.overall ?? scores.ux, threshold: thresholds.overall },
    { score: scores.usability ?? scores.ux, threshold: thresholds.usability },
    { score: scores.accessibility, threshold: thresholds.accessibility },
    { score: scores.clarity, threshold: thresholds.clarity },
  ];
  for (const { score, threshold } of checks) {
    if (score !== undefined && threshold !== undefined && score < threshold) {
      return "fail";
    }
  }

  if (comparison?.skippedReason) return config.failOnRegression ? "fail" : "warn";
  if (config.failOnRegression && comparison?.hasRegression) return "fail";
  if (comparison?.hasRegression || (config.failOnRegression && comparison?.isNewPage)) return "warn";
  return "pass";
}

/**
 * Format audit results as a GitHub PR-comment markdown artifact.
 *
 * Byte-stable — identical inputs produce identical bytes across both the
 * GitHub Action and the MCP tool. Do not reformat without refreshing the
 * golden fixture.
 */
export function formatPrComment(
  audit: PrCommentAudit,
  comparison: PrCommentBaselineComparison | null,
  config: PrCommentConfig,
): string {
  const { url, mode, jobId, scores, issues, reportUrl } = audit;
  const grouped = groupIssuesBySeverity(issues);
  const overallStatus = determineOverallStatus(audit, comparison, config);
  const thresholds = config.thresholds ?? {};

  const statusText =
    overallStatus === "pass"
      ? "Passed"
      : overallStatus === "warn"
        ? "Warning"
        : "Failed";

  // D-16: emoji palette (replaces ASCII V/!/X at lines 165, 185).
  const statusIcon =
    overallStatus === "pass"
      ? OVERALL_PASS_EMOJI
      : overallStatus === "warn"
        ? SEVERITY_EMOJI.high
        : SEVERITY_EMOJI.critical;

  const scoreRows: string[] = [];
  const addScoreRow = (
    category: string,
    score: number | undefined,
    threshold: number | undefined,
    compData?: { current: number; baseline: number; delta: number },
  ): void => {
    if (score === undefined) return;
    const delta = compData?.delta;
    const deltaStr = formatDelta(delta);
    const deltaArrow =
      delta !== undefined && delta !== 0 ? (delta > 0 ? "up" : "down") : "same";
    const status = getScoreStatus(score, threshold, delta);
    // D-16: emoji palette (replaces ASCII V/!/X at lines 181-186).
    const statusChar =
      status === "pass"
        ? OVERALL_PASS_EMOJI
        : status === "warn"
          ? SEVERITY_EMOJI.high
          : status === "fail"
            ? SEVERITY_EMOJI.critical
            : "—";
    scoreRows.push(
      `| ${category} | ${score} | ${threshold ?? "-"} | ${deltaArrow === "up" ? "^" : deltaArrow === "down" ? "v" : "-"} ${deltaStr} | ${statusChar} |`,
    );
  };

  addScoreRow(
    "Overall",
    scores.overall ?? scores.ux,
    thresholds.overall,
    comparison?.overall,
  );
  addScoreRow(
    "Usability",
    scores.usability ?? scores.ux,
    thresholds.usability,
    comparison?.usability,
  );
  addScoreRow(
    "Accessibility",
    scores.accessibility,
    thresholds.accessibility,
    comparison?.accessibility,
  );
  addScoreRow("Clarity", scores.clarity, thresholds.clarity, comparison?.clarity);

  // Preserve the three legacy counts for older inputs and empty reports.
  // Show each additional severity only when the audit contains it.
  const groups = [
    ["Critical", grouped.critical, SEVERITY_EMOJI.critical],
    ["High", grouped.high, SEVERITY_EMOJI.high],
    ["Medium", grouped.medium, SEVERITY_EMOJI.medium],
    ["Warnings", grouped.warning, SEVERITY_EMOJI.high],
    ["Low", grouped.low, SEVERITY_EMOJI.low],
    ["Info", grouped.info, SEVERITY_EMOJI.info],
  ] as const;
  const counts = groups
    .filter(([label, items]) => items.length || label === "Critical" || label === "Warnings" || label === "Info")
    .map(([label, items]) => `${items.length} ${label.toLowerCase()}`);
  const issuesSummary = `${issues.length} total: ${counts.join(", ")}`;

  let issuesContent = "";
  for (const [label, items, icon] of groups) {
    if (!items.length) continue;
    issuesContent += `\n#### ${icon} ${label} (${items.length})\n`;
    issuesContent += items.map(formatIssue).join("\n");
    issuesContent += "\n";
  }

  let regressionBanner = "";
  if (comparison?.skippedReason) {
    regressionBanner = `
> **Warning:** Regression check skipped. The engine versions differ or are unknown. Review the baseline on the trusted branch.

`;
  } else if (comparison?.hasRegression) {
    regressionBanner = `
> **Warning:** Score regression detected compared to baseline. Review the changes below.

`;
  } else if (comparison?.isNewPage) {
    regressionBanner = `
> **Note:** Regression check skipped. No baseline is available for this page.

`;
  }

  const finalReportUrl = safeLinkTarget(
    reportUrl ?? (jobId ? `https://vertaaux.ai/reports/${encodeURIComponent(jobId)}` : null),
  );

  return `${PR_COMMENT_MARKER}
## VertaaUX Audit Results

**URL:** ${escapeInlineMarkdown(url)}
**Mode:** ${escapeInlineMarkdown(mode)} | **Status:** ${statusIcon} ${statusText}

${regressionBanner}### Scores

| Category | Score | Threshold | Delta | Status |
|----------|-------|-----------|-------|--------|
${scoreRows.join("\n")}

<details>
<summary>Issues (${issuesSummary})</summary>
${issuesContent || "\nNo issues found.\n"}
</details>

${
  finalReportUrl
    ? `<details>
<summary>Full Report</summary>

[View detailed report on VertaaUX](${finalReportUrl})

</details>
`
    : ""
}
---
*Powered by [VertaaUX](https://vertaaux.ai) | [Docs](https://docs.vertaaux.ai)*
`;
}
