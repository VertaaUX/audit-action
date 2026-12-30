// Keep occurrence matching independent of scoring so the packaged Action
// only includes code needed to compare two sets of findings.
export interface DeltaIssue {
  ruleId: string;
  severity: string;
  message: string;
  selector?: string;
}

interface SeverityChange {
  issue: DeltaIssue;
  from: string;
  to: string;
}

export type RegressedFinding = SeverityChange;

interface FindingSnapshot {
  issues: DeltaIssue[];
  isComplete?: boolean;
}

// Lower rank = worse. Keep this table in sync with the standalone MCP mirror.
const SEVERITY_RANK = new Map<string, number>([
  ["critical", 0],
  ["high", 1],
  ["serious", 1],
  ["error", 1],
  ["medium", 2],
  ["moderate", 2],
  ["warning", 2],
  ["low", 3],
  ["minor", 3],
  ["info", 4],
]);

function severityRank(severity: string): number {
  return SEVERITY_RANK.get(severity) ?? 4;
}

function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trimEnd()
    .replace(/[.,;:!?]+$/g, "")
    .trim();
}

function stableFingerprint(issue: DeltaIssue): string {
  return `${issue.ruleId}::${normalizeText(issue.message)}`;
}

function positionalFingerprint(issue: DeltaIssue): string {
  return `${issue.ruleId}::${issue.selector ?? ""}::${normalizeText(issue.message)}`;
}

/** The Action and the web app validate scan compatibility before matching. */
export function compareFindingOccurrences(
  baseline: FindingSnapshot,
  current: FindingSnapshot,
  // Callers can supply a domain identity without replacing the original
  // objects that report renderers use to distinguish changed occurrences.
  identityFor?: (issue: DeltaIssue) => string | undefined,
) {
  // Keep every occurrence. A Map<string, DeltaIssue> collapses two elements
  // that fail the same rule with the same message.
  const matchedBaselineIndexes = new Set<number>();
  const matchedCurrentIndexes = new Map<number, number>();

  // If neither location nor equal rank settles a pair, match the most
  // severe remaining copies first. Keep original indexes for output order.
  const ranked = (issues: DeltaIssue[]) =>
    [...issues.entries()].sort(([, a], [, b]) => severityRank(a.severity) - severityRank(b.severity));
  const beforeByRank = ranked(baseline.issues);
  const afterByRank = ranked(current.issues);

  // Location takes precedence over severity. Within a group of indistinguishable
  // occurrences, reserve equal ranks before inferring any change in severity.
  for (const fingerprint of [positionalFingerprint, stableFingerprint]) {
    for (const sameRank of [true, false]) {
      const key = (issue: DeltaIssue) => {
        const identity = identityFor?.(issue) ?? fingerprint(issue);
        return sameRank ? `${severityRank(issue.severity)}:${identity}` : identity;
      };
      const available = new Map<string, number[]>();
      for (const [index, issue] of beforeByRank) {
        if (matchedBaselineIndexes.has(index)) continue;
        const id = key(issue);
        const bucket = available.get(id);
        if (bucket) bucket.push(index);
        else available.set(id, [index]);
      }
      // Preserve input order for ties without repeatedly scanning used indexes.
      for (const bucket of available.values()) bucket.reverse();
      for (const [index, issue] of afterByRank) {
        if (matchedCurrentIndexes.has(index)) continue;
        const before = available.get(key(issue))?.pop();
        if (before === undefined) continue;
        matchedBaselineIndexes.add(before);
        matchedCurrentIndexes.set(index, before);
      }
    }
  }

  const newFindings: DeltaIssue[] = [];
  const regressed: RegressedFinding[] = [];
  const improved: SeverityChange[] = [];
  for (const [currentIndex, curIssue] of current.issues.entries()) {
    const matchedIndex = matchedCurrentIndexes.get(currentIndex);
    if (matchedIndex === undefined) {
      newFindings.push(curIssue);
      continue;
    }
    const matched = baseline.issues.at(matchedIndex);
    if (!matched) continue;

    const shift = severityRank(curIssue.severity) - severityRank(matched.severity);
    if (shift !== 0) {
      const bucket = shift < 0 ? regressed : improved;
      bucket.push({
        issue: curIssue,
        from: matched.severity,
        to: curIssue.severity,
      });
    }
  }

  const fixedFindings =
    baseline.isComplete === false || current.isComplete === false
      ? []
      : baseline.issues.filter(
          (_issue, index) => !matchedBaselineIndexes.has(index),
        );

  return {
    new_findings: newFindings,
    fixed_findings: fixedFindings,
    regressed_findings: regressed,
    improved_findings: improved,
  };
}
