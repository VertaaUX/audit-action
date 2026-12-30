// Contract:
//   - buildSarif(findings) returns valid SARIF 2.1.0 with version, $schema,
//     runs[0].tool.driver.name === "VertaaUX".
//   - Severity-to-SARIF level map: critical/high -> error, medium -> warning, low/info -> note.
//   - Output path is ${process.env.RUNNER_TEMP}/vertaa-findings.sarif.

import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import path from "node:path";
import os from "node:os";

// Top-level mock so vitest's hoisting works correctly.
const writeMock = vi.fn();
vi.mock("node:fs/promises", () => ({ writeFile: writeMock }));

describe("action SARIF emitter", () => {
  beforeEach(() => {
    writeMock.mockReset();
    writeMock.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it(
    "buildSarif returns a document with version: '2.1.0' and correct $schema",
    async () => {
      const { buildSarif } = await import("../src/lib/sarif-emitter");

      const sarif = buildSarif([]);

      expect(sarif.version).toBe("2.1.0");
      expect(sarif.$schema).toContain("sarif");
    },
  );

  it(
    "buildSarif runs[0].tool.driver.name === 'VertaaUX'",
    async () => {
      const { buildSarif } = await import("../src/lib/sarif-emitter");

      const sarif = buildSarif([]);

      expect(sarif.runs[0]?.tool.driver.name).toBe("VertaaUX");
    },
  );

  it(
    "severity-to-level map: critical -> error, high -> error, medium -> warning, low -> note, info -> none",
    async () => {
      const { buildSarif } = await import("../src/lib/sarif-emitter");

      const findings = [
        { id: "f1", severity: "critical", title: "Critical issue" },
        { id: "f2", severity: "high", title: "High issue" },
        { id: "f3", severity: "medium", title: "Medium issue" },
        { id: "f4", severity: "low", title: "Low issue" },
        { id: "f5", severity: "info", title: "Info issue" },
      ];

      const sarif = buildSarif(findings);
      const results = sarif.runs[0]?.results ?? [];
      expect(results).toHaveLength(findings.length);

      const levels = Object.fromEntries(
        findings.map(({ severity }, i) => [severity, results[i]?.level]),
      );

      expect(levels.critical).toBe("error");
      expect(levels.high).toBe("error");
      expect(levels.medium).toBe("warning");
      expect(levels.low).toBe("note");
      expect(levels.info).toBe("none");
    },
  );

  it(
    "SARIF output path is ${RUNNER_TEMP}/vertaa-findings.sarif",
    async () => {
      vi.stubEnv("RUNNER_TEMP", os.tmpdir());

      const { writeSarifFile } = await import("../src/lib/sarif-emitter");
      await writeSarifFile([]);

      expect(writeMock).toHaveBeenCalledWith(
        path.join(os.tmpdir(), "vertaa-findings.sarif"),
        expect.any(String),
      );
    },
  );
});
