import {
  compareCiSnapshots,
  fromTabWalk,
  type CiAudit,
  validJobId,
  type FindingSnapshot,
} from "../lib/audit/ci-findings.js";
import type { BaselineScores } from "./baseline.js";
import { escapeInlineMarkdown } from "./lib/sanitize-markdown.js";

export { snapshot, type FindingSnapshot } from "../lib/audit/ci-findings.js";

export function updatedFindings(
  previous: BaselineScores | undefined,
  current: FindingSnapshot | undefined,
  metadata: CiAudit["metadata"],
): Pick<BaselineScores, "findings" | "pendingWalk"> {
  const prior = previous?.findings ?? previous?.pendingWalk;
  if (!metadata?.keyboard_walk_partial || !prior) return { findings: current };
  if (!current) {
    // No fresh full list to compare. Retain only walk evidence, separately
    // from findings, so the existing PR check still rejects this baseline.
    const issues = prior.issues.filter(fromTabWalk);
    return issues.length ? { pendingWalk: { profile: prior.profile, issues, limitedWalk: true } } : {};
  }
  if (prior.profile !== current.profile) return { findings: current };
  // Only carry missing earlier occurrences. A new control unseen by a
  // limited baseline is already present in the current snapshot.
  const { notChecked } = compareCiSnapshots({ ...prior, limitedWalk: undefined }, current);
  if (!notChecked.length) return { findings: current };
  // No single job represents this combined list. Do not link it as one.
  return { findings: {
    profile: current.profile,
    limitedWalk: true,
    issues: [...current.issues, ...notChecked],
  } };
}

/** The report page 404s until the website enables CI_REPORTS_ENABLED. */
export function compareFindings(
  before: FindingSnapshot | undefined,
  after: FindingSnapshot,
  { shouldLinkReport = false }: { shouldLinkReport?: boolean } = {},
) {
  const { added, resolved, worse, better, counts, notChecked } = compareCiSnapshots(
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
  if (notChecked.length) {
    lines.push(`The Tab walk ended early in at least one scan. Unchecked findings: ${notChecked.length}.`, "");
  }
  const changes = [
    ...added.map((issue) => ({ kind: "New", issue })),
    ...worse.map(({ issue, from, to }) => ({
      kind: `Regressed (${from} → ${to})`,
      issue,
    })),
    ...resolved.map((issue) => ({ kind: "Resolved", issue })),
    ...notChecked.map((issue) => ({ kind: "Not checked", issue })),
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
