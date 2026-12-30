import { measuredEngine } from "./fixtures/engine.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";

const actionRoot = fileURLToPath(new URL("..", import.meta.url));
const entry = join(actionRoot, "dist/index.js");
const action = parseYaml(readFileSync(join(actionRoot, "action.yml"), "utf8")) as {
  inputs: Record<string, { default?: unknown }>;
};
const url = "https://example.test/Checkout";
const cleanAudit = {
  ...measuredEngine,
  status: "completed",
  job_id: "fixture-config",
  url,
  mode: "standard",
  scores: { overall: 80 },
  issues: [],
};
const criticalAudit = {
  ...cleanAudit,
  issues: [
    {
      category: "accessibility",
      ruleId: "button-name",
      severity: "critical",
      title: "Missing name",
      selector: "#save",
    },
  ],
};
const envelope = (data: unknown) => ({
  meta: { command: "audit", version: "0.8.3", args: [] },
  data,
});

function inputEnv(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(action.inputs).flatMap(([name, config]) =>
      config.default === undefined
        ? []
        : [[`INPUT_${name.toUpperCase()}`, String(config.default)]],
    ),
  );
}

function run({
  audit = cleanAudit,
  inputs = {},
  config,
  baseline,
}: {
  audit?: Record<string, unknown>;
  inputs?: Record<string, string>;
  config?: string;
  baseline?: number | string;
} = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "vx-action-config-"));
  try {
    const output = join(cwd, "outputs");
    const summary = join(cwd, "summary");
    const invoked = join(cwd, "npx-invoked");
    writeFileSync(output, "");
    writeFileSync(summary, "");
    writeFileSync(
      join(cwd, "npx"),
      '#!/bin/sh\n: > "$ACTION_INVOKED"\nprintf "%s\\n" "$AUDIT_FIXTURE"\n',
      { mode: 0o700 },
    );
    if (config !== undefined) writeFileSync(join(cwd, ".vertaaux.yml"), config);
    const file = join(cwd, ".vertaaux-baseline.json");
    if (baseline !== undefined) {
      writeFileSync(file, typeof baseline === "string" ? baseline : stored({ overall: baseline, engine_version: "5.0.0" }));
    }
    const child = spawnSync(process.execPath, [entry], {
      cwd,
      encoding: "utf8",
      timeout: 10_000,
      env: {
        PATH: [cwd, dirname(process.execPath)].join(delimiter),
        HOME: cwd,
        RUNNER_TEMP: cwd,
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: summary,
        GITHUB_EVENT_NAME: "push",
        GITHUB_REF: "refs/heads/feature",
        INPUT_URL: url,
        "INPUT_API-KEY": "synthetic",
        "INPUT_UPLOAD-SARIF": "false",
        ACTION_INVOKED: invoked,
        AUDIT_FIXTURE: JSON.stringify(envelope(audit)),
        ...inputEnv(),
        ...inputs,
      },
    });
    assert.ifError(child.error);
    return {
      status: child.status,
      log: child.stdout + child.stderr,
      outputs: readFileSync(output, "utf8"),
      summary: readFileSync(summary, "utf8"),
      invoked: existsSync(invoked),
      saved: existsSync(file) ? readFileSync(file, "utf8") : undefined,
    };
  } finally {
    rmSync(cwd, { force: true, recursive: true });
  }
}

function assertRejectedBeforeAudit(actual: ReturnType<typeof run>, secret?: string) {
  if (secret) assert.ok(!actual.log.includes(secret), actual.log);
  assert.equal(actual.status, 1, actual.log);
  assert.equal(actual.invoked, false, actual.log);
  assert.equal(actual.outputs, "");
  assert.equal(actual.summary, "");
}

for (const [label, config, override, enabled] of [
  ["defaults to comments", undefined, undefined, true],
  ["respects a file opt-out", "comment_on_pr: false", undefined, false],
  ["allows the workflow to opt in", "comment_on_pr: false", "true", true],
  ["allows the workflow to opt out", "comment_on_pr: true", "false", false],
] as const) {
  test(`PR comment policy ${label}`, () => {
    // With no token the packaged Action warns only if it would post a comment.
    const actual = run({
      config,
      inputs: {
        GITHUB_EVENT_NAME: "pull_request",
        "INPUT_GITHUB-TOKEN": "",
        ...(override === undefined ? {} : { "INPUT_COMMENT-ON-PR": override }),
      },
    });
    assert.equal(actual.status, 0, actual.log);
    assert.equal(actual.invoked, true);
    assert.equal(actual.log.includes("PR comment enabled but no github-token"), enabled, actual.log);
  });
}

test("PR comment policy rejects an invalid file setting before the audit", () => {
  assertRejectedBeforeAudit(run({ config: "comment_on_pr: sometimes" }));
});

test("a file regression gate is honored when the workflow omits the input", () => {
  const actual = run({
    config: "fail_on_regression: true\nregression_threshold: 5\n",
    baseline: 90,
  });
  assert.equal(actual.status, 1, actual.log);
  assert.match(actual.log, /regression detected/i);
});

test("an explicit workflow false overrides a file regression gate", () => {
  const actual = run({
    config: "fail_on_regression: true\nregression_threshold: 5\n",
    baseline: 90,
    inputs: { "INPUT_FAIL-ON-REGRESSION": "false" },
  });
  assert.equal(actual.status, 0, actual.log);
  assert.equal(actual.invoked, true);
});

test("a file can disable the default critical gate when the workflow omits it", () => {
  const actual = run({
    audit: criticalAudit,
    config: "fail_on_critical: false\n",
  });
  assert.equal(actual.status, 0, actual.log);
});

test("the built-in critical default still fails a critical finding", () => {
  const actual = run({ audit: criticalAudit });
  assert.equal(actual.status, 1, actual.log);
  assert.match(actual.log, /Found 1 critical issue/);
});

test("a mandatory workflow critical gate wins over a file opt-out", () => {
  const actual = run({
    audit: criticalAudit,
    config: "fail_on_critical: false\n",
    inputs: { "INPUT_FAIL-ON-CRITICAL": "true" },
  });
  assert.equal(actual.status, 1, actual.log);
  assert.match(actual.log, /Found 1 critical issue/);
});

test("rejects a misspelled file gate before invoking the CLI", () => {
  assertRejectedBeforeAudit(run({ config: "thresholdds: { overall: 95 }" }));
});

test("a decimal minimum is not truncated before evaluation", () => {
  const actual = run({ inputs: { INPUT_THRESHOLD: "80.5" } });
  assert.equal(actual.status, 1, actual.log);
  assert.match(actual.log, /80\.5/);
});

for (const [label, inputs, secret] of [
  ["trailing text in the overall minimum", { INPUT_THRESHOLD: "80oops" }, "80oops"],
  ["malformed thresholds YAML", { INPUT_THRESHOLDS: "overall: [SENSITIVE_VALUE" }, "SENSITIVE_VALUE"],
  ["an invalid boolean", { "INPUT_FAIL-ON-REGRESSION": "maybe" }, undefined],
  ["an unsupported YAML tag", { INPUT_THRESHOLDS: "overall: !PRIVATE_TAG 75" }, "PRIVATE_TAG"],
  ["an unknown threshold category", { INPUT_THRESHOLDS: "keyboard: 70" }, undefined],
] as const) {
  test(`rejects ${label} before invoking the CLI`, () => {
    assertRejectedBeforeAudit(run({ inputs }), secret);
  });
}

test("rejects a malformed default config without leaking its contents", () => {
  const secret = "SENSITIVE_CONFIG_VALUE";
  assertRejectedBeforeAudit(run({ config: `: ${secret}\n: : :\n\t` }), secret);
});

test("rejects an explicit missing config path before invoking the CLI", () => {
  assertRejectedBeforeAudit(
    run({ inputs: { "INPUT_CONFIG-FILE": "missing.yml" } }),
  );
});

test("accepts a quoted numeric action input at the exact minimum", () => {
  const actual = run({ inputs: { INPUT_THRESHOLD: "80" } });
  assert.equal(actual.status, 0, actual.log);
  assert.equal(actual.invoked, true);
});

test("an implicit missing default config keeps the ordinary audit path", () => {
  const actual = run();
  assert.equal(actual.status, 0, actual.log);
  assert.equal(actual.invoked, true);
});

function stored(page: unknown) {
  return JSON.stringify({
    version: 1,
    updated: "2026-12-15T00:00:00.000Z",
    pages: { [url.toLowerCase()]: page },
  });
}

const strict = { "INPUT_FAIL-ON-REGRESSION": "true" };
const update = { "INPUT_UPDATE-BASELINE": "true" };

for (const [label, baseline] of [
  ["malformed JSON", '{"PRIVATE_MARKER":'],
  ["an unsupported version", '{"version":2,"pages":{}}'],
  ["an array of pages", '{"version":1,"pages":[]}'],
  ["a null page", stored(null)],
  ["an empty page", stored({ issues_count: 0 })],
  ["a numeric string", stored({ overall: "75" })],
  ["an out-of-range baseline", stored({ accessibility: -1 })],
] as const) {
  test(`strict regression rejects ${label} before the audit`, () => {
    const actual = run({ baseline, inputs: strict });
    assertRejectedBeforeAudit(actual, "PRIVATE_MARKER");
    assert.equal(actual.saved, baseline);
  });
}

for (const [label, scores, metadata] of [
  ["missing scores", {}, {}],
  ["a malformed overall despite a usable category", { overall: "80", accessibility: 80 }, {}],
  ["a missing recorded category", { overall: 80 }, {}],
  ["a nonnumeric category", { overall: 80, accessibility: "80" }, {}],
  ["an invalid category", { overall: 80, accessibility: 105 }, {}],
  ["a partial audit", { overall: 80, accessibility: 80 }, { partial: true }],
  ["a blocked audit", { overall: 80, accessibility: 80 }, { blocked: true }],
  ["a skipped check", { overall: 80, accessibility: 80 }, { skipped_checks: ["forms"] }],
  ["a skipped manifest check", { overall: 80, accessibility: 80 }, { scanManifest: { skipped: ["forms"] } }],
  ["a partial manifest", { overall: 80, accessibility: 80 }, { scanManifest: { partial: true } }],
] as const) {
  test(`strict regression refuses ${label} before publishing a result`, () => {
    const baseline = stored({ overall: 80, accessibility: 75 });
    const actual = run({ baseline, inputs: strict, audit: { ...cleanAudit, scores, metadata } });
    assert.equal(actual.status, 1, actual.log);
    assert.equal(actual.outputs, "");
    assert.equal(actual.summary, "");
    assert.equal(actual.saved, baseline);
    assert.doesNotMatch(actual.log, /All threshold checks passed/);
  });
}

test("a first run stays usable and explicitly reports that regression was skipped", () => {
  const actual = run({ inputs: { ...strict, ...update } });
  assert.equal(actual.status, 0, actual.log);
  assert.match(actual.outputs, /"isNewPage":true/);
  assert.match(actual.summary, /regression check skipped/i);
  assert.doesNotMatch(actual.log, /All threshold checks passed/);
  assert.equal(JSON.parse(actual.saved!).pages[url.toLowerCase()].overall, 80);
});

test("strict regression accepts zero, the ux alias and a drop equal to tolerance", () => {
  const actual = run({
    baseline: stored({ overall: 5, usability: 0, engine_version: "5.0.0" }),
    audit: { ...cleanAudit, scores: { ux: 0 } },
    inputs: strict,
  });
  assert.equal(actual.status, 0, actual.log);
  assert.match(actual.outputs, /"delta":-5/);
  assert.match(actual.outputs, /"isNewPage":false/);
});

test("an update cannot overwrite a malformed baseline even in warning mode", () => {
  const baseline = '{"PRIVATE_MARKER":';
  const actual = run({ baseline, inputs: update });
  assertRejectedBeforeAudit(actual, "PRIVATE_MARKER");
  assert.equal(actual.saved, baseline);
});

test("an update cannot drop an existing score even in warning mode", () => {
  const baseline = stored({ overall: 80, accessibility: 80 });
  const actual = run({ baseline, inputs: update });
  assert.equal(actual.status, 1, actual.log);
  assert.equal(actual.saved, baseline);
});

test("an unscored audit cannot seed an empty baseline", () => {
  const actual = run({ inputs: update, audit: { ...cleanAudit, scores: {} } });
  assert.equal(actual.status, 1, actual.log);
  assert.equal(actual.saved, undefined);
});

for (const [label, inputs, audit] of [
  ["regression", strict, cleanAudit],
  ["minimum", { INPUT_THRESHOLD: "85" }, cleanAudit],
  ["critical finding", {}, criticalAudit],
] as const) {
  test(`a failed ${label} gate leaves the previous file intact`, () => {
    const baseline = stored({ overall: 90, engine_version: "5.0.0" });
    const actual = run({ baseline, inputs: { ...update, ...inputs }, audit });
    assert.equal(actual.status, 1, actual.log);
    assert.equal(actual.saved, baseline);
  });
}

test("a new page preserves other entries when seeding the baseline", () => {
  const other = "https://example.test/other";
  const pages = { [other]: { overall: 70, issues_count: 2 } };
  const actual = run({ baseline: JSON.stringify({ version: 1, pages }), inputs: { ...strict, ...update } });
  assert.equal(actual.status, 0, actual.log);
  assert.match(actual.summary, /regression check skipped/i);
  assert.deepEqual(JSON.parse(actual.saved!).pages[other], pages[other]);
});

test("a requested write to a missing directory cannot report success", () => {
  const actual = run({ inputs: { ...update, "INPUT_BASELINE-FILE": "missing/baseline.json" } });
  assert.equal(actual.status, 1, actual.log);
  assert.doesNotMatch(actual.log, /All threshold checks passed/);
});

const legacy = stored({ issues_count: 0 });
const onMain = { GITHUB_REF: "refs/heads/main" };

test("an update replaces a baseline written without scores by v1.0.4", () => {
  const actual = run({ baseline: legacy, inputs: update });
  assert.equal(actual.status, 0, actual.log);
  assert.match(actual.log, /::warning::.*written by Action v1\.0\.4 or earlier/);
  assert.match(actual.outputs, /"isNewPage":true/);
  assert.equal(JSON.parse(actual.saved!).pages[url.toLowerCase()].overall, 80);
});

test("a main-branch update replaces a baseline written without scores", () => {
  const actual = run({ baseline: legacy, inputs: { ...onMain, "INPUT_UPDATE-BASELINE": "" } });
  assert.equal(actual.status, 0, actual.log);
  assert.equal(JSON.parse(actual.saved!).pages[url.toLowerCase()].overall, 80);
});

test("a strict update without stored scores says that regression was skipped", () => {
  const actual = run({ baseline: legacy, inputs: { ...strict, ...update } });
  assert.equal(actual.status, 0, actual.log);
  assert.match(actual.summary, /regression check skipped/i);
  assert.doesNotMatch(actual.log, /All threshold checks passed/);
});

test("strict regression without an update explains how to recreate a baseline without scores", () => {
  const actual = run({ baseline: legacy, inputs: strict });
  assertRejectedBeforeAudit(actual);
  assert.match(actual.log, /v1\.0\.4 or earlier.*update-baseline: true/);
});

test("a baseline without scores never counts as no regression in warning mode", () => {
  const actual = run({ baseline: legacy });
  assert.equal(actual.status, 0, actual.log);
  assert.match(actual.log, /::warning::.*Scores are not compared/);
  assert.match(actual.outputs, /"isNewPage":true/);
  assert.equal(actual.saved, legacy);
});

test("a failed gate leaves a baseline without scores intact", () => {
  const actual = run({ baseline: legacy, inputs: update, audit: criticalAudit });
  assert.equal(actual.status, 1, actual.log);
  assert.equal(actual.saved, legacy);
});

test("replacing one page without scores preserves the other entries", () => {
  const other = { issues_count: 3 };
  const pages = { [url.toLowerCase()]: { issues_count: 0 }, "https://example.test/other": other };
  const actual = run({ baseline: JSON.stringify({ version: 1, pages }), inputs: update });
  assert.equal(actual.status, 0, actual.log);
  assert.deepEqual(JSON.parse(actual.saved!).pages["https://example.test/other"], other);
});

for (const [label, page] of [
  ["a null score", { overall: null, issues_count: 0 }],
  ["an out-of-range score", { accessibility: -1, issues_count: 0 }],
  ["no issue count", {}],
  ["findings but no scores", { issues_count: 0, findings: { profile: "x", issues: [] } }],
] as const) {
  test(`an update still rejects a stored page with ${label}`, () => {
    const baseline = stored(page);
    const actual = run({ baseline, inputs: update });
    assertRejectedBeforeAudit(actual);
    assert.equal(actual.saved, baseline);
  });
}

test("the default audit mode stays basic, as in v1.0.4", () => {
  assert.equal(action.inputs.mode.default, "basic");
  for (const mode of ["basic", ""]) {
    assert.match(run({ inputs: { INPUT_MODE: mode } }).log, /^Mode: basic$/m);
  }
});

test("an array of values cannot stand in for a score record", () => {
  const actual = run({ baseline: 80, inputs: strict, audit: { ...cleanAudit, scores: [95] } });
  assert.equal(actual.status, 1, actual.log);
  assert.equal(actual.outputs, "");
});

const older = stored({ overall: 95, engine_version: "4.0.0" });
const refresh = { ...onMain, ...strict, ...update };

test("save the measured engine, not the latest alias, even with finding comparison off", () => {
  const result = run({ inputs: refresh });
  assert.equal(result.status, 0, result.log);
  assert.equal(JSON.parse(result.saved!).pages[url.toLowerCase()].engine_version, "5.1.0");
});

for (const [label, reason, baseline] of [
  ["another major", "engine-mismatch", older],
  ["missing version", "engine-unknown", stored({ overall: 95 })],
  ["alias", "engine-unknown", stored({ overall: 95, engine_version: "latest" })],
] as const) {
  test("incomparable scores (" + label + ") never report a regression or a clean check", () => {
    for (const blocking of [false, true]) {
      const actual = run({ baseline, inputs: blocking ? strict : {} });
      assert.equal(actual.status, Number(blocking), actual.log);
      assert.equal(actual.saved, baseline);
      assert.match(actual.summary, /regression check skipped.*engine/i);
      assert.match(actual.outputs, new RegExp('"skippedReason":"' + reason + '"'));
      assert.doesNotMatch(actual.outputs, /"delta":|regression-detected<<[^\n]+\n(?:true|false)\n/);
      assert.doesNotMatch(actual.log, /regression detected|All threshold checks passed/i);
    }
  });
}

test("a deliberate refresh on main keeps minimums and subsequent same-major checks", () => {
  const failed = run({ baseline: older, inputs: { ...refresh, INPUT_THRESHOLD: "85" } });
  assert.equal(failed.status, 1, failed.log);
  assert.match(failed.log, /below threshold 85/);
  assert.equal(failed.saved, older);
  const updated = run({ baseline: older, inputs: refresh });
  assert.equal(updated.status, 0, updated.log);
  assert.match(updated.summary, /regression check skipped/i);
  assert.equal(JSON.parse(updated.saved!).pages[url.toLowerCase()].engine_version, "5.1.0");
  const lower = run({ baseline: updated.saved, inputs: refresh, audit: { ...cleanAudit, scores: { overall: 70 } } });
  assert.equal(lower.status, 1, lower.log);
  assert.match(lower.outputs, /"delta":-10/);
  assert.equal(lower.saved, updated.saved);
});

test("no implicit update, feature push or PR can replace incompatible history", () => {
  for (const inputs of [
    { ...refresh, "INPUT_UPDATE-BASELINE": "" },
    { ...refresh, GITHUB_REF: "refs/heads/feature" },
    { ...refresh, GITHUB_EVENT_NAME: "pull_request_target" },
  ]) {
    const actual = run({ baseline: older, inputs });
    assert.equal(actual.status, 1, actual.log);
    assert.match(actual.log, /update-baseline: true/);
    assert.equal(actual.saved, older);
  }
});

test("an absent measured version cannot replace an existing baseline", () => {
  const actual = run({ baseline: older, inputs: refresh, audit: { ...cleanAudit, metadata: {} } });
  assert.equal(actual.status, 1, actual.log);
  assert.match(actual.log, /engine version/i);
  assert.equal(actual.saved, older);
});
