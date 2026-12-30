import { expect, it } from "vitest";

import { formatPrComment } from "../src/lib/pr-comment-formatter";

for (const [name, render] of Object.entries({ "the PR comment": formatPrComment })) {
  it(`${name} marks first-run regression as skipped without promising a write`, () => {
    const comment = render(
      { url: "https://example.test", mode: "standard", scores: { overall: 80 }, issues: [] },
      { isNewPage: true, hasRegression: false },
      { failOnRegression: true },
    );
    expect(comment).toMatch(/Status:.*Warning/);
    expect(comment).toMatch(/regression check skipped/i);
    expect(comment).not.toContain("will become the baseline");
  });

  it(`${name} gives each current severity its own section and keeps repeated occurrences`, () => {
    const issues = ["info", "low", "medium", "high", "critical", " HIGH "].map((severity, index) => ({
      severity, title: `Finding ${index}`,
    }));
    const comment = render(
      { url: "https://example.test", mode: "standard", scores: { overall: 80 }, issues },
      null,
      { failOnCritical: true },
    );
    expect(comment).toMatch(/Status:.*Failed/);
    expect(comment).toContain("6 total: 1 critical, 2 high, 1 medium, 0 warnings, 1 low, 1 info");
    const groups = comment.split("#### ").slice(1).map(section => section.split("\n\n")[0]);
    expect(groups).toHaveLength(5);
    expect(groups[0]).toContain("Critical (1)\n- Finding 4");
    expect(groups[1]).toContain("High (2)\n- Finding 3\n- Finding 5");
    expect(groups[2]).toContain("Medium (1)\n- Finding 2");
    expect(groups[3]).toContain("Low (1)\n- Finding 1");
    expect(groups[4]).toContain("Info (1)\n- Finding 0");
  });

  it(`${name} keeps high findings visible without making them critical`, () => {
    const comment = render(
      { url: "https://example.test", mode: "standard", scores: {}, issues: [{ severity: "high", title: "Label" }] },
      null,
      { failOnCritical: true },
    );
    expect(comment).toMatch(/Status:.*Passed/);
    expect(comment).toContain("High (1)\n- Label");
    expect(comment).not.toContain("Info (1)");
  });

  it(`${name} preserves the legacy warning and error groups`, () => {
    const issues = ["error", "warning", "warn", "info"].map(severity => ({ severity, title: severity }));
    const comment = render(
      { url: "https://example.test", mode: "standard", scores: {}, issues },
      null,
      { failOnCritical: true },
    );
    expect(comment).toContain("4 total: 1 critical, 2 warnings, 1 info");
    expect(comment).toContain("Warnings (2)\n- warning\n- warn");
    expect(comment).toMatch(/Status:.*Failed/);
  });
}

it.each(Object.entries({ "the PR comment": formatPrComment }))("%s marks a skipped engine comparison as a warning or a strict failure", (_name, render) => {
  for (const strict of [false, true]) {
    const comment = render(
      { url: "https://example.test", mode: "standard", scores: { overall: 80 }, issues: [] },
      { isNewPage: false, hasRegression: false, skippedReason: "engine-mismatch" },
      { failOnRegression: strict },
    );
    expect(comment).toMatch(strict ? /Status:.*Failed/ : /Status:.*Warning/);
    expect(comment).toMatch(/regression check skipped.*engine/i);
    expect(comment).not.toMatch(/regression detected/i);
  }
});
