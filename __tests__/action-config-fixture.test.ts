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
const auditForMode = (mode: string) => ({
  ...measuredEngine,
  metadata: { scanManifest: { ...measuredEngine.metadata.scanManifest, mode } },
  status: "completed",
  job_id: "fixture-config",
  url,
  mode,
  scores: { overall: 80 },
  issues: [],
});
const cleanAudit = auditForMode("basic");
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
  meta: { command: "audit", version: "0.9.0", args: [] },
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
    pages: { [url]: page },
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
  assert.equal(JSON.parse(actual.saved!).pages[url].overall, 80);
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
  assert.equal(JSON.parse(actual.saved!).pages[url].overall, 80);
});

test("a main-branch update replaces a baseline written without scores", () => {
  const actual = run({ baseline: legacy, inputs: { ...onMain, "INPUT_UPDATE-BASELINE": "" } });
  assert.equal(actual.status, 0, actual.log);
  assert.equal(JSON.parse(actual.saved!).pages[url].overall, 80);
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
  const pages = { [url]: { issues_count: 0 }, "https://example.test/other": other };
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
  assert.equal(JSON.parse(result.saved!).pages[url].engine_version, "5.1.0");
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
  assert.equal(JSON.parse(updated.saved!).pages[url].engine_version, "5.1.0");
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

// The shipped manifest defaults update-baseline to false. Only a blank
// workflow input lets the file setting control this automatic update.
const mainPush = { ...onMain, "INPUT_UPDATE-BASELINE": "" };
const fileUpdate = "update_baseline_on_main: true\n";

// run the packaged Action, including its on-disk v1 baseline.
const auditPage = (target: string, overall: number) => ({ ...cleanAudit, url: target, scores: { overall } });
const targetInputs = (target: string) => ({ INPUT_URL: target });
for (const [first, second] of [
  ["/Checkout", "/checkout"],
  ["/checkout", "/Checkout"],
  ["/cart/", "/cart"],
  ["/page?sku=A", "/page?sku=a"],
  ["/page#Top", "/page#top"],
]) {
  test(`page identity keeps ${first} and ${second} separate during updates and regression checks`, () => {
    const a = new URL(first, url).href;
    const b = new URL(second, url).href;
    const original = run({ audit: auditPage(a, 96), inputs: { ...targetInputs(a), ...update } });
    assert.equal(original.status, 0, original.log);
    const next = run({
      baseline: original.saved, audit: auditPage(b, 60),
      inputs: { ...targetInputs(b), ...strict, ...update },
    });
    assert.equal(next.status, 0, next.log);
    assert.match(next.outputs, /"isNewPage":true/);
    const pages = JSON.parse(next.saved!).pages;
    assert.equal(pages[a].overall, 96);
    assert.equal(pages[b].overall, 60);

    const drop = run({ baseline: next.saved, audit: auditPage(a, 75), inputs: { ...targetInputs(a), ...strict } });
    assert.equal(drop.status, 1, drop.log);
    assert.match(drop.outputs, /"delta":-21/);
    assert.equal(drop.saved, next.saved);
  });
}

test("page identity treats host case, default ports and the root slash as equivalent", () => {
  const root = "https://EXAMPLE.test:443";
  const baseline = JSON.stringify({ version: 1, pages: { "https://example.test/": { overall: 96, engine_version: "5.0.0" } } });
  const result = run({ baseline, audit: auditPage("https://example.test/", 75), inputs: { ...targetInputs(root), ...strict } });
  assert.equal(result.status, 1, result.log);
  assert.match(result.outputs, /"delta":-21/);
});

for (const [label, inputs] of [
  ["critical", {}],
  ["threshold", { "INPUT_FAIL-ON-CRITICAL": "false", INPUT_THRESHOLD: "90" }],
  ["score baseline", { ...strict, "INPUT_FAIL-ON-CRITICAL": "false" }],
  ["explicit update", { ...update, "INPUT_FAIL-ON-CRITICAL": "false" }],
  ["automatic update", { ...mainPush, "INPUT_FAIL-ON-CRITICAL": "false" }],
] as const) {
  test(`page identity rejects a contradictory CLI address before ${label}`, () => {
    const baseline = stored({ overall: 90 });
    const result = run({ baseline, inputs, config: fileUpdate, audit: auditPage(url.toLowerCase(), 100) });
    assert.equal(result.status, 1, result.log);
    assert.match(result.log, /requested page/i);
    assert.equal(result.outputs, "");
    assert.equal(result.summary, "");
    assert.equal(result.saved, baseline);
  });
}

test("page identity refuses an ambiguous older score key before a strict audit", () => {
  const baseline = JSON.stringify({ version: 1, pages: { [url.toLowerCase()]: { overall: 60 } } });
  const result = run({ baseline, inputs: strict });
  assertRejectedBeforeAudit(result);
  assert.match(result.log, /legacy baseline/i);
  assert.equal(result.saved, baseline);
});

test("page identity restores an older findings URL from its profile without overwriting it", () => {
  const old = { overall: 96, engine_version: "5.0.0", findings: { profile: JSON.stringify([url, "basic"]), issues: [] } };
  const lower = url.toLowerCase();
  const baseline = JSON.stringify({ version: 1, pages: { [lower]: old } });
  const drop = run({ baseline, inputs: strict, audit: auditPage(url, 75) });
  assert.equal(drop.status, 1, drop.log);
  assert.match(drop.outputs, /"delta":-21/);
  const saved = run({ baseline, inputs: { ...targetInputs(lower), ...update }, audit: auditPage(lower, 60) });
  assert.equal(saved.status, 0, saved.log);
  assert.deepEqual(JSON.parse(saved.saved!).pages[url], old);
  assert.equal(JSON.parse(saved.saved!).pages[lower].overall, 60);
});

test("page identity warns instead of announcing a pass on a mismatched report-only response", () => {
  const result = run({ audit: auditPage(url.toLowerCase(), 100), inputs: { "INPUT_FAIL-ON-CRITICAL": "false" } });
  assert.equal(result.status, 0, result.log);
  assert.match(result.log, /requested page/i);
  assert.doesNotMatch(result.log, /All threshold checks passed/);
  assert.match(result.summary, /requested page/i);
  assert.match(result.outputs, /result-json/);
  assert.doesNotMatch(result.outputs, /overall-score|baseline-comparison|critical-count/);
  assert.equal(result.saved, undefined);
});

test("page identity refuses two rows claiming the same legacy URL before a write", () => {
  const page = { overall: 96, findings: { profile: JSON.stringify([url, "standard"]), issues: [] } };
  const baseline = JSON.stringify({ version: 1, pages: { [url]: { overall: 60 }, [url.toLowerCase()]: page } });
  const result = run({ baseline, inputs: update });
  assertRejectedBeforeAudit(result);
  assert.equal(result.saved, baseline);
});

test("page identity rejects a stored finding profile naming an unrelated URL", () => {
  const page = { overall: 40, findings: { profile: JSON.stringify(["https://example.test/other", "standard"]), issues: [] } };
  const baseline = stored(page);
  const result = run({ baseline, inputs: { ...strict, ...update } });
  assertRejectedBeforeAudit(result);
  assert.equal(result.saved, baseline);
});

test("page identity can seed an exact row next to a legacy score without changing it", () => {
  const old = { overall: 96, issues_count: 7 };
  const baseline = JSON.stringify({ version: 1, pages: { [url.toLowerCase()]: old } });
  const result = run({ baseline, inputs: update });
  assert.equal(result.status, 0, result.log);
  const pages = JSON.parse(result.saved!).pages;
  assert.deepEqual(pages[url.toLowerCase()], old);
  assert.equal(pages[url].overall, 80);
});

test("page identity never downgrades a protected legacy snapshot during automatic refresh", () => {
  const page = { overall: 85, findings: { profile: JSON.stringify([url, "standard"]), issues: [] } };
  const baseline = JSON.stringify({ version: 1, pages: { [url.toLowerCase()]: page } });
  const result = run({ baseline, inputs: mainPush, config: fileUpdate });
  assertRejectedBeforeAudit(result);
  assert.equal(result.saved, baseline);
});

for (const reported of [null, 123, "not a URL", "https://example.test/checkout"]) {
  test(`page identity rejects ${JSON.stringify(reported)} even with a positive navigation marker`, () => {
    const audit = { ...cleanAudit, url: reported, metadata: { scanManifest: { targetMatched: true } } };
    const result = run({ audit, inputs: update });
    assert.equal(result.status, 1, result.log);
    assert.match(result.log, /requested page/i);
    assert.equal(result.outputs, "");
    assert.equal(result.saved, undefined);
  });
}

test("page identity accepts a matching bare hostname and legacy results without a URL", () => {
  for (const audit of [cleanAudit, { ...cleanAudit, url: undefined }]) {
    const result = run({ audit, inputs: targetInputs("example.test/Checkout") });
    assert.equal(result.status, 0, result.log);
    assert.match(result.log, /All threshold checks passed/);
  }
});

test("page identity protects a legacy bare-host regression key", () => {
  const baseline = JSON.stringify({ version: 1, pages: { "example.test/checkout": { overall: 99 } } });
  const result = run({ baseline, inputs: { ...strict, ...targetInputs("example.test/Checkout") } });
  assertRejectedBeforeAudit(result);
  assert.match(result.log, /legacy baseline/i);
  assert.equal(result.saved, baseline);
});

test("page identity preserves the CLI's bare hostname default for a finding snapshot", () => {
  const result = run({ inputs: { ...targetInputs("example.test/Checkout"), ...update, "INPUT_FINDING-COMPARISON": "report" } });
  assert.equal(result.status, 0, result.log);
  assert.equal(JSON.parse(JSON.parse(result.saved!).pages[url].findings.profile)[0], url);
});

// a scan can name the right page but contradict the requested mode.
function modeEvidence(mode: unknown) {
  return { scanManifest: {
    ...measuredEngine.metadata.scanManifest, mode, partial: false, requested: ["usability"], completed: ["usability"],
    skipped: [], advanced: [], advancedCompleted: [], advancedSkipped: [],
  } };
}

for (const [label, audit, inputs] of [
  ["critical check", { ...cleanAudit, mode: "standard" }, {}],
  ["threshold", { ...cleanAudit, mode: "deep" }, { INPUT_THRESHOLD: "70", "INPUT_FAIL-ON-CRITICAL": "false" }],
  ["score comparison", { ...cleanAudit, mode: "standard" }, { ...strict, "INPUT_FAIL-ON-CRITICAL": "false" }],
  ["baseline write", { ...cleanAudit, metadata: modeEvidence("standard") }, { ...update, "INPUT_FAIL-ON-CRITICAL": "false" }],
  ["workflow choice", cleanAudit, { INPUT_MODE: "deep" }],
  ["invalid mode", { ...cleanAudit, mode: null }, {}],
  ["invalid manifest mode", { ...cleanAudit, metadata: modeEvidence("") }, {}],
] as const) {
  test(`scan mode rejects contradictory evidence for ${label}`, () => {
    const baseline = label === "score comparison" || label === "baseline write"
      ? stored({ overall: 75 }) : undefined;
    const result = run({
      baseline, audit, inputs,
    });
    assert.equal(result.status, 1, result.log);
    assert.match(result.log, /requested mode/i);
    assert.equal(result.outputs, "");
    assert.equal(result.summary, "");
    assert.equal(result.saved, baseline);
  });
}

test("scan mode keeps report-only diagnostics without attributing scores", () => {
  const result = run({
    audit: { ...cleanAudit, mode: "standard" },
    inputs: { "INPUT_FAIL-ON-CRITICAL": "false" },
  });
  assert.equal(result.status, 0, result.log);
  assert.match(result.log, /requested mode/i);
  assert.doesNotMatch(result.log, /All threshold checks passed/);
  assert.match(result.summary, /requested mode/i);
  assert.match(result.outputs, /result-json/);
  assert.doesNotMatch(result.outputs, /overall-score|baseline-comparison|critical-count/);
});

test("scan mode accepts legacy omissions and matching manifest-only evidence", () => {
  for (const metadata of [undefined, modeEvidence("basic")]) {
    const result = run({ audit: { ...cleanAudit, mode: undefined, metadata } });
    assert.equal(result.status, 0, result.log);
    assert.match(result.outputs, /overall-score/);
  }
  const result = run({ audit: { ...cleanAudit, mode: undefined, metadata: modeEvidence("basic") }, inputs: update });
  assert.equal(result.status, 0, result.log);
  assert.equal(JSON.parse(result.saved!).pages[url].overall, 80);
});

// scores from different modes on one URL are not interchangeable.
test("baseline mode prevents a second mode from masking a 21-point drop", () => {
  const first = run({ inputs: update, audit: auditPage(url, 96) });
  assert.equal(first.status, 0, first.log);
  assert.ok(first.saved);
  const second = run({
    baseline: first.saved, inputs: { ...update, INPUT_MODE: "standard" },
    audit: { ...auditForMode("standard"), scores: { overall: 60 } },
  });
  assertRejectedBeforeAudit(second);
  assert.equal(second.saved, first.saved);
  const drop = run({ baseline: second.saved, inputs: strict, audit: auditPage(url, 75) });
  assert.equal(drop.status, 1, drop.log);
  assert.match(drop.outputs, /"delta":-21/);
});

for (const mode of ["basic", "standard", "deep"]) {
  test(`baseline mode records the requested ${mode} mode on score-only updates`, () => {
    const result = run({ inputs: { ...update, INPUT_MODE: mode }, audit: auditForMode(mode) });
    assert.equal(result.status, 0, result.log);
    assert.ok(result.saved);
    assert.equal(JSON.parse(result.saved).pages[url].mode, mode);
    const same = run({ baseline: result.saved, inputs: { ...strict, INPUT_MODE: mode }, audit: auditForMode(mode) });
    assert.equal(same.status, 0, same.log);
    assert.match(same.outputs, /"delta":0/);
  });
}

const otherSnapshot = { profile: JSON.stringify([url, "standard"]), issues: [] };
for (const [label, fields] of [
  ["different mode", { mode: "standard" }],
  ["legacy profile", { findings: otherSnapshot }],
  ["pending walk contradicting the saved mode", { mode: "basic", pendingWalk: otherSnapshot }],
  ["contradictory markers", { mode: "basic", findings: otherSnapshot }],
  ["invalid marker", { mode: "PRIVATE_MODE" }],
  ["malformed profile", { findings: { profile: "PRIVATE_MODE", issues: [] } }],
] as const) {
  test(`baseline mode stops a strict check before scanning for ${label}`, () => {
    const baseline = stored({ overall: 80, ...fields });
    const result = run({ baseline, inputs: strict });
    assertRejectedBeforeAudit(result, "PRIVATE_MODE");
    assert.match(result.log, /baseline mode/i);
    assert.equal(result.saved, baseline);
  });
}

test("baseline mode protects an automatic update when the config file changes mode", () => {
  const baseline = stored({ overall: 94, mode: "standard" });
  const result = run({
    baseline, inputs: { ...mainPush, INPUT_MODE: "" }, config: fileUpdate + "mode: basic\n", audit: { ...cleanAudit, mode: "basic" },
  });
  assertRejectedBeforeAudit(result);
  assert.equal(result.saved, baseline);
});

test("baseline mode skips only the optional comparison and keeps independent thresholds", () => {
  const baseline = stored({ overall: 95, mode: "standard", engine_version: "5.0.0" });
  for (const threshold of [70, 90]) {
    const result = run({ baseline, inputs: { INPUT_THRESHOLD: String(threshold) } });
    assert.equal(result.invoked, true);
    assert.equal(result.status, threshold > 80 ? 1 : 0, result.log);
    assert.match(result.log, /baseline mode/i);
    assert.match(result.outputs, /overall-score/);
    assert.doesNotMatch(result.outputs, /regression-detected|baseline-comparison/);
    assert.equal(result.saved, baseline);
  }
});

test("baseline mode preserves a legacy score-only check and records mode on refresh", () => {
  const baseline = stored({ overall: 95, engine_version: "5.0.0" });
  const drop = run({ baseline, inputs: strict });
  assert.equal(drop.status, 1, drop.log);
  assert.match(drop.outputs, /"delta":-15/);
  const result = run({ baseline, inputs: update });
  assert.equal(result.status, 0, result.log);
  assert.ok(result.saved);
  assert.equal(JSON.parse(result.saved).pages[url].mode, "basic");
});

for (const [label, inputs] of [
  ["strict regression", strict],
  ["explicit update", update],
  ["automatic update", mainPush],
] as const) {
  test('a legacy pending walk protects its mode before ' + label, () => {
    const baseline = stored({
      overall: 96, engine_version: "5.0.0",
      pendingWalk: { profile: JSON.stringify([url, "standard"]), issues: [], limitedWalk: true },
    });
    const result = run({ baseline, inputs, config: label === "automatic update" ? fileUpdate : undefined });
    assertRejectedBeforeAudit(result);
    assert.match(result.log, /baseline mode/i);
    assert.equal(result.saved, baseline);
  });
}

test("a legacy pending walk with the same mode keeps score regression active", () => {
  const baseline = stored({
    overall: 96, engine_version: "5.0.0",
    pendingWalk: { profile: JSON.stringify([url, "basic"]), issues: [], limitedWalk: true },
  });
  const result = run({ baseline, inputs: strict, audit: auditPage(url, 75) });
  assert.equal(result.status, 1, result.log);
  assert.match(result.outputs, /"delta":-21/);
  assert.equal(result.saved, baseline);
});

test("a legacy pending walk protects its original path and the 21-point drop", () => {
  const page = {
    overall: 96, engine_version: "5.0.0",
    pendingWalk: { profile: JSON.stringify([url, "basic"]), issues: [], limitedWalk: true },
  };
  const lower = url.toLowerCase();
  const baseline = JSON.stringify({ version: 1, pages: { [lower]: page } });
  const drop = run({ baseline, inputs: strict, audit: auditPage(url, 75) });
  assert.equal(drop.status, 1, drop.log);
  assert.match(drop.outputs, /"delta":-21/);

  const refresh = run({ baseline, inputs: { ...targetInputs(lower), ...update }, audit: auditPage(lower, 60) });
  assert.equal(refresh.status, 0, refresh.log);
  const pages = JSON.parse(refresh.saved!).pages;
  assert.deepEqual(pages[url], page);
  assert.equal(pages[lower].overall, 60);
});

test("contradictory pending and active URLs cannot replace a score baseline", () => {
  const baseline = stored({
    overall: 96, engine_version: "5.0.0", exact_url: true,
    findings: { profile: JSON.stringify([url, "basic"]), issues: [] },
    pendingWalk: { profile: JSON.stringify([url.toLowerCase(), "basic"]), issues: [], limitedWalk: true },
  });
  const result = run({ baseline, inputs: update });
  assertRejectedBeforeAudit(result);
  assert.equal(result.saved, baseline);
});
