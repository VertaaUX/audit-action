import {
  compareCiSnapshots,
  validJobId,
  type FindingSnapshot,
} from "../lib/audit/ci-findings.js";
import { escapeInlineMarkdown } from "./lib/sanitize-markdown.js";

export { snapshot, type FindingSnapshot } from "../lib/audit/ci-findings.js";

/** The report page 404s until the website enables CI_REPORTS_ENABLED. */
export function compareFindings(
  before: FindingSnapshot | undefined,
  after: FindingSnapshot,
  { shouldLinkReport = false }: { shouldLinkReport?: boolean } = {},
) {
  const { added, resolved, worse, better, counts } = compareCiSnapshots(
    before,
    after,
  );
  const { unchanged } = counts;
  const comparisonUrl =
    shouldLinkReport &&
    validJobId(before?.jobId) &&
    validJobId(after.jobId) &&
    before.jobId !== after.jobId
      ? `https://vertaaux.ai/reports/${after.jobId}?baseline=${before.jobId}`
      : undefined;
  const lines = [
    "### Findings since the base commit",
    "",
    `${added.length} new, ${resolved.length} resolved, ${unchanged} unchanged, ${worse.length} regressed, ${better.length} improved`,
    "",
  ];
  const changes = [
    ...added.map((issue) => ({ kind: "New", issue })),
    ...worse.map(({ issue, from, to }) => ({
      kind: `Regressed (${from} → ${to})`,
      issue,
    })),
    ...resolved.map((issue) => ({ kind: "Resolved", issue })),
    ...better.map(({ issue, from, to }) => ({
      kind: `Improved (${from} → ${to})`,
      issue,
    })),
  ];
  for (const { kind, issue } of changes.slice(0, 20)) {
    lines.push(
      `- **${escapeInlineMarkdown(kind)}**: ${escapeInlineMarkdown(issue.severity)}, ${escapeInlineMarkdown(issue.message)}${issue.selector ? ` (selector ${escapeInlineMarkdown(issue.selector.slice(0, 8))})` : ""}`,
    );
  }
  if (changes.length > 20) lines.push(`- ${changes.length - 20} more changes`);
  lines.push(
    "",
    "Resolved means absent from this scan. It does not confirm a fix.",
  );
  if (comparisonUrl)
    lines.push("", `[View full comparison on VertaaUX](${comparisonUrl})`);
  return { counts, markdown: lines.join("\n"), comparisonUrl };
}
