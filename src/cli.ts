import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { StringDecoder } from "node:string_decoder";

import * as core from "@actions/core";
import * as exec from "@actions/exec";

import type { CiAudit } from "../lib/audit/ci-findings.js";

/** Published @vertaaux/cli release the action runs; bump deliberately. */
export const PINNED_CLI_VERSION = "0.9.0";

export interface CliResult extends CiAudit {
  page?: number;
  per_page?: number;
  scores?: Record<string, number>;
  /** Untyped on purpose: it decides what a gate may trust, so it is checked at runtime. */
  tier_shaping?: unknown;
}

export type FindingVisibility =
  | { kind: "full" }
  | { kind: "restricted"; hidden: number }
  | { kind: "malformed" };

/**
 * Whether the API returned every finding. Free plans and prepaid credits get at
 * most three per category, and `gatedIssues` counts the rest, low and info
 * included. Older responses have no `tier_shaping` and hold every finding.
 */
export function readFindingVisibility({ tier_shaping: shaping }: CliResult): FindingVisibility {
  if (shaping === undefined) return { kind: "full" };
  const gated = shaping && typeof shaping === "object" ? Reflect.get(shaping, "gatedIssues") : undefined;
  if (!gated || typeof gated !== "object" || Array.isArray(gated)) return { kind: "malformed" };
  const counts: unknown[] = Object.values(gated);
  if (!counts.every((count): count is number => Number.isSafeInteger(count) && Number(count) >= 0)) {
    return { kind: "malformed" };
  }
  const hidden = counts.reduce((sum, count) => sum + count, 0);
  return hidden > 0 ? { kind: "restricted", hidden } : { kind: "full" };
}

type CliOutput = CliResult | { meta: { command: string }; data: CliResult };

/** Keep result-json byte-compatible while enforcing thresholds on the audit. */
export function readAudit(output: CliOutput): CliResult {
  if (!output || typeof output !== "object") throw new Error("Missing CLI audit");
  if ("meta" in output && output.meta?.command !== "audit") {
    throw new Error("Unexpected CLI command");
  }
  const audit = "meta" in output ? output.data : output;
  if (!audit || typeof audit !== "object") throw new Error("Missing CLI audit");
  if (audit.error || audit.status === "failed") {
    throw new Error(`Audit failed: ${audit.error || "Unknown error"}`);
  }
  if (audit.status !== "completed") throw new Error("CLI audit did not complete");
  if (!audit.issues || typeof audit.issues !== "object" ||
      (!Array.isArray(audit.issues) && !Object.values(audit.issues).every(Array.isArray))) {
    throw new Error("CLI audit is missing issue data");
  }
  return audit;
}

/**
 * Execute CLI and capture JSON output
 */
export async function executeCli(
  url: string,
  mode: string,
  timeout: number,
  apiKey: string,
  run: typeof exec.exec = exec.exec
): Promise<CliOutput> {
  // A pipe can split a UTF-8 character between buffers. Keep each stream's
  // partial bytes separate so finding identities survive the round trip.
  const outDecoder = new StringDecoder("utf8");
  const errDecoder = new StringDecoder("utf8");
  let stdout = "";
  let stderr = "";

  // Pinned and run from an empty temp dir: an unpinned `npx @vertaaux/cli` inside
  // a pull-request checkout resolves the PR's own node_modules/.bin, letting the
  // PR run its code with the action's API key (#1158).
  const args = [
    "--yes",
    "--package",
    `@vertaaux/cli@${PINNED_CLI_VERSION}`,
    "--",
    "vertaa",
    "audit",
    url,
    "--mode",
    mode,
    "--wait",
    "--format",
    "json",
  ];

  // Add timeout in seconds (CLI uses ms internally but we pass the value)
  if (timeout > 0) {
    args.push("--timeout", timeout.toString());
  }

  core.info(`Running: npx ${args.join(" ")}`);

  // RUNNER_TEMP is runner-owned and outside the checkout; tmpdir covers local runs.
  const cliCwd = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), "vertaaux-cli-"));
  try {
    await run("npx", args, {
      cwd: cliCwd,
      env: {
        ...process.env,
        VERTAAUX_API_KEY: apiKey,
      },
      listeners: {
        stdout: (data: Buffer) => {
          stdout += outDecoder.write(data);
        },
        stderr: (data: Buffer) => {
          stderr += errDecoder.write(data);
        },
      },
      silent: false,
    });
  } catch (error) {
    // CLI might have exited with non-zero due to threshold, check if we got JSON
    stderr += errDecoder.end();
    core.debug(`CLI stderr: ${stderr}`);
    if (!stdout.trim()) {
      throw new Error(`CLI execution failed: ${stderr || error}`);
    }
  } finally {
    fs.rmSync(cliCwd, { recursive: true, force: true });
  }

  stdout += outDecoder.end();

  // Parse JSON output
  try {
    // Find JSON in output (might have other text around it)
    const jsonMatch = stdout.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      throw new Error("No JSON found in CLI output");
    }
    return JSON.parse(jsonMatch[0]) as CliOutput;
  } catch (parseError) {
    core.error(`Failed to parse CLI output as JSON`);
    core.debug(`stdout: ${stdout}`);
    throw new Error(`Failed to parse audit result: ${parseError}`);
  }
}
