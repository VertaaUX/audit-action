// Contract:
//   - formatStatusIcon(severity) returns the locked map values.
//   - PR comment and core.summary both consume the same SEVERITY_EMOJI constant.
//   - Overall-pass marker: "✅".

import { describe, it, expect } from "vitest";

// Expected emoji per severity.
const EXPECTED_SEVERITY_EMOJI = {
  critical: "❌",
  high: "⚠️",
  medium: "🟡",
  low: "🔵",
  info: "ℹ️",
} as const;

type Severity = keyof typeof EXPECTED_SEVERITY_EMOJI;

describe("action PR comment formatter — shared severity emoji renderer", () => {
  it(
    "formatStatusIcon returns '❌' for critical severity",
    async () => {
      const { formatStatusIcon } = await import(
        "../src/lib/pr-comment-formatter"
      );

      expect(formatStatusIcon("critical")).toBe("❌");
    },
  );

  it(
    "formatStatusIcon returns the correct emoji for all 5 severity levels",
    async () => {
      const { formatStatusIcon } = await import(
        "../src/lib/pr-comment-formatter"
      );

      const severities: Severity[] = ["critical", "high", "medium", "low", "info"];
      for (const sev of severities) {
        expect(formatStatusIcon(sev), `severity '${sev}'`).toBe(
          EXPECTED_SEVERITY_EMOJI[sev],
        );
      }
    },
  );

  it(
    "overall-pass marker is '✅' when there are no critical or high findings",
    async () => {
      const { OVERALL_PASS_EMOJI } = await import(
        "../src/lib/pr-comment-formatter"
      );

      expect(OVERALL_PASS_EMOJI).toBe("✅");
    },
  );

  it(
    "PR comment table and core.summary share the same SEVERITY_EMOJI constant (one renderer)",
    async () => {
      const { SEVERITY_EMOJI } = await import(
        "../src/lib/pr-comment-formatter"
      );

      // The constant must be exported so both PR comment and Job Summary consumers can import it.
      expect(SEVERITY_EMOJI).toMatchObject(EXPECTED_SEVERITY_EMOJI);
    },
  );
});
