import { expect, it } from "vitest";
import { compareFindings, snapshot } from "../src/findings.js";

const url = "https://example.test/Checkout";
const slow = { title: "Slow page load time", severity: "medium" };
const verySlow = { title: "Very slow page load time", severity: "high" };

function capture(...issues: (typeof slow & Record<string, unknown>)[]) {
  return snapshot({ url, mode: "standard", status: "completed", issues }, url, "standard");
}

it.each([
  { before: slow, after: verySlow, regressed: 1, improved: 0 },
  { before: verySlow, after: slow, regressed: 0, improved: 1 },
])("compares the old flat baseline with $after.title", ({ before, after, regressed, improved }) => {
  const historical = {
    profile: capture().profile,
    issues: [{ ruleId: "general/" + before.title, message: before.title, severity: before.severity }],
  };
  const current = capture({ ...after, category: "usability" });
  const result = compareFindings(historical, current);
  expect(result.counts).toEqual({ added: 0, resolved: 0, unchanged: 0, regressed, improved, newCritical: 0 });
  expect(result.markdown).toContain(after.title);
});

it("reserves the unchanged copy and preserves a real new critical finding", () => {
  const previous = capture(slow, slow);
  const current = capture(
    { ...verySlow, ruleId: "synthetic/usability-very-slow-page-load-time-10" },
    { ...slow, ruleId: "synthetic/usability-slow-page-load-time-2" },
    { title: "Missing accessible name", severity: "critical" },
  );
  expect(compareFindings(previous, current).counts).toEqual({
    added: 1, resolved: 0, unchanged: 1, regressed: 1, improved: 0, newCritical: 1,
  });
});

it.each([
  { category: "accessibility" }, { ruleId: "another" }, { rule_id: "another" }, { type: "another" },
  { id: "external" }, { selector: "#hero" }, { element: "main" }, { ruleId: "synthetic/unrelated-1" },
])("keeps explicitly identified or targeted issues distinct with %j", (extra) => {
  const saved = JSON.parse(JSON.stringify(capture({ ...slow, ...extra })));
  const current = capture({ ...verySlow, ...extra });
  expect(compareFindings(saved, current).counts).toMatchObject({ added: 1, resolved: 1, regressed: 0 });
});

it("keeps additions and actual resolutions visible, including the original high-severity label", () => {
  const empty = capture();
  const current = capture(verySlow);
  expect(compareFindings(empty, current).counts.added).toBe(1);
  expect(compareFindings(current, empty).counts.resolved).toBe(1);
  expect(compareFindings(current, empty).markdown).toContain(verySlow.title);
});
