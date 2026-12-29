import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type * as exec from "@actions/exec";

import { PINNED_CLI_VERSION, executeCli } from "../src/cli.js";

// The CLI runs with the action's API key, so it must never resolve from the
// pull request's checkout.
type ExecOptions = NonNullable<Parameters<typeof exec.exec>[2]>;

interface RecordedRun {
  command: string;
  args: string[];
  options: ExecOptions;
  isCwdPresentDuringRun: boolean;
}

function createFakeRun(recorded: RecordedRun[]): typeof exec.exec {
  return async (command, args = [], options = {}) => {
    recorded.push({
      command,
      args,
      options,
      isCwdPresentDuringRun: typeof options.cwd === "string" && fs.existsSync(options.cwd),
    });
    options.listeners?.stdout?.(Buffer.from('{"status":"completed","scores":{}}'));
    return 0;
  };
}

describe("action runs a pinned CLI outside the checkout", () => {
  let runnerTemp: string;
  let previousRunnerTemp: string | undefined;
  let recorded: RecordedRun[];

  beforeEach(async () => {
    runnerTemp = fs.mkdtempSync(path.join(os.tmpdir(), "vx-runner-temp-"));
    previousRunnerTemp = process.env.RUNNER_TEMP;
    process.env.RUNNER_TEMP = runnerTemp;
    recorded = [];
    await executeCli("https://example.com", "basic", 0, "vx_live_test", createFakeRun(recorded));
  });

  afterEach(() => {
    if (previousRunnerTemp === undefined) delete process.env.RUNNER_TEMP;
    else process.env.RUNNER_TEMP = previousRunnerTemp;
    fs.rmSync(runnerTemp, { recursive: true, force: true });
  });

  it("pins an exact @vertaaux/cli version", () => {
    assert.match(PINNED_CLI_VERSION, /^\d+\.\d+\.\d+$/);
  });

  it("pins the CLI release that installs on Node 20 and fetches every findings page", () => {
    assert.equal(PINNED_CLI_VERSION, "0.8.3");
  });

  it("leaves the workflow's PATH to choose the Node that runs the CLI", () => {
    assert.equal(recorded[0]?.options.env?.PATH, process.env.PATH);
  });

  it("passes the pinned package to npx", () => {
    assert.deepEqual(recorded[0]?.args.slice(0, 3), ["--yes", "--package", `@vertaaux/cli@${PINNED_CLI_VERSION}`]);
  });

  it("runs npx from a directory under the runner temp dir", () => {
    assert.equal(path.dirname(String(recorded[0]?.options.cwd)), runnerTemp);
  });

  it("does not run npx from the checkout", () => {
    assert.notEqual(path.resolve(String(recorded[0]?.options.cwd)), path.resolve(process.cwd()));
  });

  it("creates the working directory before running npx", () => {
    assert.equal(recorded[0]?.isCwdPresentDuringRun, true);
  });

  it("removes the working directory afterwards", () => {
    assert.equal(fs.existsSync(String(recorded[0]?.options.cwd)), false);
  });

  it("passes the API key through the environment", () => {
    assert.equal(recorded[0]?.options.env?.VERTAAUX_API_KEY, "vx_live_test");
  });
});
