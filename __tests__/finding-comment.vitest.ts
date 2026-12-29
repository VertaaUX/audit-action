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
  expect(result.markdown).toContain(current.issues[0].selector!.slice(0, 8));
  expect(result.markdown).not.toContain(
    current.issues[1].selector!.slice(0, 8),
  );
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
