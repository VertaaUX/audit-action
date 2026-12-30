import { expect, it } from "vitest";
import { formatComment } from "../src/comment";
import { compareFindings, snapshot } from "../src/findings";
import {
  scanManifest,
  scanProfile,
} from "../lib/audit-engine/scan-manifest";

const url = "https://example.test/Checkout";
const mode = "standard";
const issue = {
  title: "Missing name",
  severity: "critical",
  category: "accessibility",
  ruleId: "button-name",
  selector: "#save",
};
const audit = {
  url,
  mode,
  status: "completed",
  issues: [issue],
  scores: { overall: 80 },
};
const before = snapshot(audit, url, mode);

it.each([
  { category: "keyboard", type: "trap" },
  { category: "keyboard", type: "order_mismatch", rule_id: "synthetic/keyboard-0" },
  { category: "accessibility", rule_id: "custom/keyboard-trap" },
  { ruleId: "custom/keyboard-order_mismatch" },
])("keeps a limited walk from clearing a stored $category issue", (identity) => {
  const prior = snapshot({
    ...audit, issues: [{ title: "Focus", severity: "medium", ...identity }],
  }, url, mode);
  const current = snapshot({
    ...audit,
    metadata: { keyboard_walk_partial: true },
    issues: [issue],
  }, url, mode);
  const changes = compareFindings(prior, current);
  expect(changes.counts).toMatchObject({
    added: 1, newCritical: 1, resolved: 0, notChecked: 1, unchanged: 0,
  });
  expect(changes.markdown).toContain("Not checked");
});

it("keeps real severity changes on controls reached by both limited walks", () => {
  const limited = { ...audit, metadata: { keyboard_walk_partial: true } };
  const focus = { ...issue, ruleId: "custom/keyboard-trap" };
  const prior = snapshot({ ...limited, issues: [{ ...focus, severity: "medium" }] }, url, mode);
  const current = snapshot({ ...limited, issues: [focus] }, url, mode);
  const changes = compareFindings(prior, current);
  expect(changes.counts).toMatchObject({ regressed: 1, newCritical: 1, added: 0, resolved: 0 });
  expect(changes.counts).not.toHaveProperty("notChecked");
});

it("reports a severity increase despite whitespace after punctuation", () => {
  const prior = { ...audit, issues: [{ ...issue, severity: "high" }] };
  const current = { ...audit, issues: [{ ...issue, title: "Missing name!\n" }] };
  const changes = compareFindings(snapshot(prior, url, mode), snapshot(current, url, mode));

  expect(changes.counts).toMatchObject({ added: 0, resolved: 0, regressed: 1, newCritical: 1 });
  expect(changes.markdown).toContain("0 new, 0 resolved, 0 unchanged, 1 regressed");
});

it("reports the changed finding alongside the real score delta and neutralizes page text", () => {
  const extra = {
    ...issue,
    title: "[open](https://example.test) @team\n#123",
    selector: "#new",
  };
  const current = { ...audit, issues: [issue, extra] };
  const changes = compareFindings(before, snapshot(current, url, mode));
  const body = formatComment(
    current,
    {
      overall: { baseline: 83, current: 80, delta: -3 },
      hasRegression: false,
      isNewPage: false,
    },
    { failOnCritical: true },
    changes.markdown,
  );
  expect(body).toContain("1 new, 0 resolved, 1 unchanged, 0 regressed, 0 improved");
  expect(body).toContain("Failed");
  expect(body).toContain("-3");
  expect(body).not.toContain("[open](");
  expect(body).not.toContain("@team");
  expect(body).not.toContain("#123");
  expect(body).not.toContain("#new");
});

it("reserves exact selectors first and never mistakes an index-based ID for a rule", () => {
  const moved = { ...issue, selector: "#moved" };
  const current = snapshot({ ...audit, issues: [moved, issue] }, url, mode);
  const result = compareFindings(before, current);
  const [added, retained] = current.issues;
  if (!added?.selector || !retained?.selector) throw new Error("Missing comparison selectors");
  expect(result.markdown).toContain(added.selector.slice(0, 8));
  expect(result.markdown).not.toContain(retained.selector.slice(0, 8));
  const synthetic = (index: number) =>
    snapshot(
      { ...audit, issues: [{ ...issue, ruleId: "synthetic/name-" + index }] },
      url,
      mode,
    );
  expect(compareFindings(synthetic(1), synthetic(2)).counts.unchanged).toBe(1);
});

it("reports the same severity change when a duplicate disappears in either order", () => {
  const low = { ...issue, severity: "low" };
  const medium = { ...issue, severity: "medium" };
  const current = snapshot({ ...audit, issues: [medium] }, url, mode);
  for (const issues of [[low, issue], [issue, low]]) {
    const result = compareFindings(snapshot({ ...audit, issues }, url, mode), current);
    expect(result.counts).toMatchObject({ resolved: 1, regressed: 0, improved: 1 });
    expect(result.markdown).toContain("Improved (critical → medium)");
    expect(result.markdown).toContain("**Resolved**: low");
  }
});

it("rejects skipped checks, cached observations and mismatched coverage", () => {
  const profile = scanProfile({ mode });
  const manifest = scanManifest(
    profile,
    "2026-12-01T00:00:00Z",
    [],
    profile.advanced,
  );
  const capture = (scan: typeof manifest) =>
    snapshot({ ...audit, metadata: { scanManifest: scan } }, url, mode);
  expect(() => capture({ ...manifest, cache: "memory" })).toThrow();
  expect(() => capture({ ...manifest, advancedSkipped: ["cta"] })).toThrow();
  expect(() => capture({ ...manifest, completed: [] })).toThrow();
  expect(() =>
    compareFindings(
      capture(manifest),
      capture({ ...manifest, engineVersion: "9.0.0" }),
    ),
  ).toThrow();
});

it("should separate each listed change with a colon and commas", () => {
  const added = { ...issue, title: "Missing label", selector: "#email" };
  const result = compareFindings(
    before,
    snapshot({ ...audit, issues: [issue, added] }, url, mode),
  );
  expect(result.markdown).toMatch(
    /^- \*\*New\*\*: critical, Missing label \(selector [0-9a-f]{8}\)$/m,
  );
});
