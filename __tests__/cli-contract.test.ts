import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { PINNED_CLI_VERSION } from "../src/cli.js";

// Unedited stdout of the published CLI, captured against a loopback API that
// returned one critical finding and scores of 90. After a pin bump, capture it
// again with the new version: v1.0.4 passed every page because nothing compared
// the Action with what the CLI really prints.
const fixture = fileURLToPath(new URL("./fixtures/cli-audit-output.json", import.meta.url));
const bundle = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const cliOutput = JSON.parse(readFileSync(fixture, "utf8"));

interface ActionRun {
  status: number | null;
  log: string;
}

describe("the bundled Action reads the published CLI's real output", () => {
  let workspace: string;

  function runAction(inputs: Record<string, string>): ActionRun {
    const child = spawnSync(process.execPath, [bundle], {
      cwd: workspace,
      encoding: "utf8",
      timeout: 10000,
      env: {
        PATH: [workspace, dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter),
        HOME: workspace,
        RUNNER_TEMP: workspace,
        GITHUB_OUTPUT: join(workspace, "outputs"),
        GITHUB_STEP_SUMMARY: join(workspace, "summary"),
        INPUT_URL: cliOutput.data.url,
        "INPUT_API-KEY": "synthetic",
        "INPUT_UPLOAD-SARIF": "false",
        CLI_OUTPUT_FILE: fixture,
        ...inputs,
      },
    });
    assert.ifError(child.error);
    return { status: child.status, log: child.stdout + child.stderr };
  }

  before(() => {
    workspace = mkdtempSync(join(tmpdir(), "vx-cli-contract-"));
    writeFileSync(join(workspace, "outputs"), "");
    writeFileSync(join(workspace, "summary"), "");
    writeFileSync(join(workspace, "npx"), '#!/bin/sh\ncat "$CLI_OUTPUT_FILE"\n', { mode: 0o700 });
  });

  after(() => rmSync(workspace, { recursive: true, force: true }));

  it("uses output captured from the pinned CLI version", () => {
    assert.equal(cliOutput.meta.version, PINNED_CLI_VERSION);
  });

  it("logs the score inside the envelope", () => {
    assert.match(runAction({}).log, /^Overall Score: 90$/m);
  });

  it("logs the finding counts inside the envelope", () => {
    assert.match(runAction({}).log, /^Issues: 1 \(1 critical\)$/m);
  });

  it("fails on the critical finding by default", () => {
    assert.equal(runAction({}).status, 1);
  });

  it("fails when the score is below the threshold", () => {
    const { log } = runAction({ "INPUT_FAIL-ON-CRITICAL": "false", INPUT_THRESHOLD: "95" });

    assert.match(log, /Overall score 90 is below threshold 95/);
  });

  it("passes in report-only mode", () => {
    assert.equal(runAction({ "INPUT_FAIL-ON-CRITICAL": "false" }).status, 0);
  });
});
