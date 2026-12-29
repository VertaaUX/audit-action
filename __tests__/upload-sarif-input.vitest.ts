// Contract:
//   - When upload-sarif input is "false" (default), NO codeql-action sub-step runs.
//   - When upload-sarif input is "true", the action invokes
//     github/codeql-action/upload-sarif@v3 as a sub-step.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Top-level mock for fs/promises (used by sarif-emitter).
const writeFileMock = vi.fn().mockResolvedValue(null);
vi.mock("node:fs/promises", () => ({ writeFile: writeFileMock }));

describe("action upload-sarif input gate", () => {
  let getBooleanInputMock: ReturnType<typeof vi.fn>;
  let getInputMock: ReturnType<typeof vi.fn>;
  let setFailedMock: ReturnType<typeof vi.fn>;
  let infoMock: ReturnType<typeof vi.fn>;
  let warningMock: ReturnType<typeof vi.fn>;
  let summaryWriteMock: ReturnType<typeof vi.fn>;
  let execMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    writeFileMock.mockReset();
    writeFileMock.mockResolvedValue(null);

    getBooleanInputMock = vi.fn().mockReturnValue(false);
    getInputMock = vi.fn().mockReturnValue("");
    setFailedMock = vi.fn();
    infoMock = vi.fn();
    warningMock = vi.fn();
    summaryWriteMock = vi.fn().mockResolvedValue(null);
    execMock = vi.fn().mockResolvedValue(0);

    const summaryChain = {
      addHeading: vi.fn().mockReturnThis(),
      addRaw: vi.fn().mockReturnThis(),
      addBreak: vi.fn().mockReturnThis(),
      addTable: vi.fn().mockReturnThis(),
      addLink: vi.fn().mockReturnThis(),
      write: summaryWriteMock,
    };

    vi.doMock("@actions/core", () => ({
      getBooleanInput: getBooleanInputMock,
      getInput: getInputMock,
      setFailed: setFailedMock,
      info: infoMock,
      warning: warningMock,
      debug: vi.fn(),
      error: vi.fn(),
      notice: vi.fn(),
      summary: summaryChain,
    }));

    vi.doMock("@actions/exec", () => ({
      exec: execMock,
    }));
  });

  afterEach(() => {
    vi.doUnmock("@actions/core");
    vi.doUnmock("@actions/exec");
    vi.resetModules();
  });

  it(
    "upload-sarif: false (default) does NOT invoke codeql-action sub-step",
    async () => {
      getBooleanInputMock.mockReturnValue(false);

      const { runSummary } = await import("../src/index");
      await runSummary({
        findings: [],
        score: 100,
        auditId: "test-audit",
        url: "https://example.com",
        uploadSarif: false,
      });

      // No codeql-action sub-step invocation.
      const codeqlCalls = execMock.mock.calls.filter(
        (call) => String(call[0]).includes("codeql") || String(call[1]).includes("upload-sarif"),
      );
      expect(codeqlCalls).toHaveLength(0);
    },
  );

  it(
    "upload-sarif: true invokes github/codeql-action/upload-sarif@v3 as sub-step",
    async () => {
      getBooleanInputMock.mockImplementation((name: string) => name === "upload-sarif");

      const { runSummary } = await import("../src/index");
      await runSummary({
        findings: [],
        score: 85,
        auditId: "test-audit-sarif",
        url: "https://example.com",
        uploadSarif: true,
      });

      // codeql-action/upload-sarif@v3 sub-step invoked via exec.
      const codeqlCalls = execMock.mock.calls.filter(
        (call) =>
          String(call[0]).includes("codeql") ||
          (Array.isArray(call[1]) && call[1].some((a: string) => String(a).includes("upload-sarif"))),
      );
      expect(codeqlCalls.length).toBeGreaterThanOrEqual(1);
    },
  );
});
