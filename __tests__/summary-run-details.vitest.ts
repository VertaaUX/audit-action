// The Job Summary run line separates the commit and the time with a comma.
import { describe, expect, it } from "vitest";

import { buildSummary } from "../src/lib/summary-builder";

const NO_ISSUES = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
const TIMESTAMP = "2026-12-19T21:00:00.000Z";

describe("buildSummary run details", () => {
  it("should join the commit and the timestamp with a comma", () => {
    const summary = buildSummary({
      url: "https://example.com",
      counts: NO_ISSUES,
      shortSha: "abc1234",
      timestamp: TIMESTAMP,
    });

    expect(summary.runDetails).toBe(`Commit abc1234, ${TIMESTAMP}`);
  });

  it("should show only the timestamp when there is no commit", () => {
    const summary = buildSummary({
      url: "https://example.com",
      counts: NO_ISSUES,
      timestamp: TIMESTAMP,
    });

    expect(summary.runDetails).toBe(TIMESTAMP);
  });
});
