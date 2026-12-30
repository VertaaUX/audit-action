import { measuredEngine } from "./fixtures/engine.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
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

const entry = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const url = "https://example.test/Checkout";
const issue = {
  category: "accessibility",
  ruleId: "button-name",
  severity: "critical",
  title: "Missing name",
  selector: "#save",
};
const audit = {
  ...measuredEngine,
  status: "completed",
  job_id: "fixture-1",
  url,
  mode: "standard",
  scores: { overall: 81 },
  issues: [issue],
};
const envelope = (data: unknown) => ({
  meta: { command: "audit", version: "0.9.0", args: [] },
  data,
});

// Exercise exactly what action.yml ships. Only our fixture executable can supply CLI output.
function run(
  result: unknown,
  inputs: Record<string, string> = {},
  base?: string,
  previous?: string,
) {
  const cwd = mkdtempSync(join(tmpdir(), "vx-action-"));
  try {
    const output = join(cwd, "outputs");
    const summary = join(cwd, "summary");
    writeFileSync(output, "");
    writeFileSync(summary, "");
    writeFileSync(
      join(cwd, "npx"),
      '#!/bin/sh\nprintf "%s\\n" "$AUDIT_FIXTURE"\n',
      { mode: 0o700 },
    );
    const file = join(cwd, ".vertaaux-baseline.json");
    if (previous !== undefined) writeFileSync(file, previous);
    if (base !== undefined) {
      // The PR checkout deliberately disagrees with the immutable base commit.
      const git = (...args: string[]) =>
        execFileSync("git", args, {
          cwd,
          encoding: "utf8",
          env: { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: "1" },
        }).trim();
      git("init", "--quiet");
      writeFileSync(file, base);
      git("add", ".vertaaux-baseline.json");
      git(
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "commit",
        "-qm",
        "Provide a fixed baseline for the offline Action test",
        "-m",
        "This temporary repository contains synthetic data only.",
      );
      const sha = git("rev-parse", "HEAD");
      writeFileSync(file, "{}");
      const event = join(cwd, "event.json");
      writeFileSync(
        event,
        JSON.stringify({ pull_request: { number: 1, base: { sha } } }),
      );
      inputs = {
        ...inputs,
        GITHUB_EVENT_NAME: "pull_request",
        GITHUB_EVENT_PATH: event,
      };
    }
    const child = spawnSync(process.execPath, [entry], {
      cwd,
      encoding: "utf8",
      timeout: 10000,
      env: {
        PATH: [cwd, dirname(process.execPath), "/usr/bin"].join(delimiter),
        INPUT_MODE: "standard",
        HOME: cwd,
        RUNNER_TEMP: cwd,
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: summary,
        INPUT_URL: url,
        "INPUT_API-KEY": "synthetic",
        "INPUT_UPLOAD-SARIF": "false",
        "INPUT_FAIL-ON-CRITICAL": "true",
        AUDIT_FIXTURE: JSON.stringify(result),
        ...inputs,
      },
    });
    assert.ifError(child.error);
    return {
      baseline: existsSync(file) ? readFileSync(file, "utf8") : undefined,
      status: child.status,
      log: child.stdout + child.stderr,
      outputs: readFileSync(output, "utf8"),
      summary: readFileSync(summary, "utf8"),
    };
  } finally {
    rmSync(cwd, { force: true, recursive: true });
  }
}

for (const [label, result] of [
  ["pinned CLI envelope", envelope(audit)],
  ["legacy flat result", audit],
] as const) {
  test(label + " uses reported scores and fails on a critical issue", () => {
    const actual = run(result);
    assert.equal(actual.status, 1, actual.log);
    assert.match(actual.log, /Found 1 critical issue/);
    assert.match(actual.outputs, /overall-score<<[^\n]+\n81\n/);
    assert.match(actual.outputs, /job-id<<[^\n]+\nfixture-1\n/);
    assert.match(actual.outputs, /critical-count<<[^\n]+\n1\n/);
    assert.ok(actual.outputs.includes(JSON.stringify(result)));
  });
}

test("a real zero fails the score threshold", () => {
  const actual = run(
    envelope({ ...audit, issues: [], scores: { overall: 0 } }),
    { INPUT_THRESHOLD: "10" },
  );
  assert.equal(actual.status, 1, actual.log);
  assert.match(actual.log, /Overall score 0 is below threshold 10/);
});

for (const [label, scores, metadata, inputs] of [
  ["missing overall", {}, {}, { INPUT_THRESHOLD: "0" }],
  ["missing category", { overall: 94 }, {}, { INPUT_THRESHOLDS: "accessibility: 80" }],
  ["non-numeric category", { clarity: "90" }, {}, { INPUT_THRESHOLDS: "clarity: 70" }],
  ["out-of-range score", { accessibility: 105 }, {}, { INPUT_THRESHOLDS: "accessibility: 70" }],
  ["partial result", { overall: 94 }, { partial: true }, { INPUT_THRESHOLD: "80" }],
  ["blocked result", { usability: 90 }, { blocked: true }, { INPUT_THRESHOLDS: "usability: 80" }],
] as const) {
  test(`a requested score gate rejects ${label}`, () => {
    const actual = run(envelope({ ...audit, issues: [], scores, metadata }), inputs);
    assert.equal(actual.status, 1, actual.log);
    assert.match(actual.log, /Cannot evaluate .*threshold/i);
    assert.doesNotMatch(actual.log, /All threshold checks passed/);
  });
}

const low = { ...issue, severity: "low" };
const firstPage = {
  ...audit,
  issues: Array.from({ length: 100 }, () => low),
  total_issues: 101,
  total_pages: 2,
  page: 1,
  per_page: 100,
};

for (const [label, result] of [
  ["a first page missing one finding", firstPage],
  ["multiple pages without a total", { ...audit, issues: [low], total_pages: 2 }],
  ["a partial scan", { ...audit, issues: [low], metadata: { partial: true } }],
  ["a blocked scan", { ...audit, issues: [], metadata: { blocked: true } }],
  ["a skipped check", { ...audit, issues: [], metadata: { skipped_checks: ["keyboard"] } }],
  ["a partial manifest", { ...audit, issues: [], metadata: { scanManifest: { partial: true } } }],
  ["mismatched check coverage", {
    ...audit,
    issues: [],
    metadata: {
      scanManifest: {
        requested: ["keyboard", "accessibility"], completed: ["keyboard"],
        advanced: [], advancedCompleted: [], skipped: [], advancedSkipped: [], partial: false,
      },
    },
  }],
  ["an unclassified finding", { ...audit, issues: [{ title: "Unknown severity" }] }],
] as const) {
  test(`the critical gate cannot pass ${label} without a score threshold`, () => {
    const actual = run(envelope(result));
    assert.equal(actual.status, 1, actual.log);
    assert.match(actual.log, /Cannot evaluate.*critical/i);
    assert.doesNotMatch(actual.log, /All threshold checks passed/);
    assert.doesNotMatch(actual.outputs, /critical-count<</);
  });
}

test("a report-only run can still expose a partial page when the critical check is off", () => {
  const actual = run(envelope(firstPage), { "INPUT_FAIL-ON-CRITICAL": "false" });
  assert.equal(actual.status, 0, actual.log);
  assert.match(actual.outputs, /issues-count<<[^\n]+\n100\n/);
});

test("a client that collected all pages can still clear the critical check", () => {
  const result = { ...firstPage, issues: [...firstPage.issues, low] };
  const actual = run(envelope(result));
  assert.equal(actual.status, 0, actual.log);
  assert.match(actual.outputs, /issues-count<<[^\n]+\n101\n/);
});

test("the critical check counts complete grouped issues across categories", () => {
  const result = { ...audit, issues: { keyboard: [low], accessibility: [issue] }, total_issues: 2 };
  const actual = run(envelope(result));
  assert.equal(actual.status, 1, actual.log);
  assert.match(actual.log, /Found 1 critical issue/);
});

test("a measured zero can pass a zero threshold", () => {
  const actual = run(envelope({ ...audit, issues: [], scores: { accessibility: 0 } }), {
    INPUT_THRESHOLDS: "accessibility: 0",
  });
  assert.equal(actual.status, 0, actual.log);
});

test("no score gate leaves an unscored response available for reporting", () => {
  const actual = run(envelope({ ...audit, issues: [], scores: {} }));
  assert.equal(actual.status, 0, actual.log);
});

test("incomplete or unrelated CLI output cannot produce a passing check", () => {
  for (const result of [
    envelope({ status: "failed" }),
    envelope({ status: "processing" }),
    envelope(null),
    {},
    { meta: { command: "diff" }, data: audit },
  ]) {
    const actual = run(result, { "INPUT_FAIL-ON-CRITICAL": "false" });
    assert.equal(actual.status, 1, actual.log);
    assert.doesNotMatch(actual.log, /All threshold checks passed/);
  }
});

test("keeps a clean grouped response and a disabled critical gate green", () => {
  for (const issues of [{ accessibility: [] }, [issue]]) {
    const actual = run(envelope({ ...audit, issues }), {
      "INPUT_FAIL-ON-CRITICAL": "false",
    });
    assert.equal(actual.status, 0, actual.log);
    assert.match(actual.log, /All threshold checks passed/);
  }
});

test("missing issue data cannot be interpreted as a clean audit", () => {
  for (const issues of [undefined, null, { accessibility: null }]) {
    const actual = run(envelope({ ...audit, issues }));
    assert.equal(actual.status, 1, actual.log);
    assert.match(actual.log, /missing issue data/);
  }
});

const policy = {
  "INPUT_FINDING-COMPARISON": "fail-on-new-critical",
  "INPUT_FAIL-ON-CRITICAL": "false",
};
function saveBase() {
  const saved = run(envelope(audit), {
    ...policy,
    "INPUT_UPDATE-BASELINE": "true",
    GITHUB_REF: "refs/heads/main",
  });
  assert.equal(saved.status, 0, saved.log);
  assert.ok(saved.baseline);
  assert.ok(!saved.baseline.includes("#save"));
  return saved.baseline;
}

const trap = { ...issue, ruleId: "custom/keyboard-trap", title: "Tab blocked", selector: "#next" };
const limitedWalk = envelope({
  ...audit, issues: [], metadata: { ...audit.metadata, keyboard_walk_partial: true },
});

for (const comparison of ["report", "fail-on-new-critical"]) {
  test(`limited walk preserves independent findings in ${comparison}`, () => {
    const saved = run(envelope({ ...audit, issues: [issue, trap] }), {
      ...policy, "INPUT_UPDATE-BASELINE": "true",
    });
    assert.ok(saved.baseline, saved.log);
    const actual = run(limitedWalk, { ...policy, "INPUT_FINDING-COMPARISON": comparison }, saved.baseline);
    assert.equal(actual.status, 0, actual.log);
    assert.match(actual.outputs, /"notChecked":1/);
    assert.match(actual.summary, /0 new, 1 resolved, 0 unchanged/);
    assert.match(actual.summary, /Resolved.*Missing name/);
    assert.match(actual.summary, /Not checked.*Tab blocked/);
    assert.doesNotMatch(actual.summary, /Resolved.*Tab blocked/);
  });
}

const updateFindings = { ...policy, "INPUT_UPDATE-BASELINE": "true" };

function singlePage(data: string) {
  return Object.values(JSON.parse(data).pages)[0] as {
    overall: number; issues_count: number;
    findings?: { limitedWalk?: boolean; issues: { ruleId: string }[]; jobId?: string };
  };
}

test("limited walk can seed a baseline and does not gate a newly reached trap", () => {
  const prior = run(limitedWalk, updateFindings);
  assert.equal(prior.status, 0, prior.log);
  assert.ok(prior.baseline);
  assert.equal(singlePage(prior.baseline).findings?.limitedWalk, true);
  const actual = run(envelope({ ...audit, issues: [trap] }), policy, prior.baseline);
  assert.equal(actual.status, 0, actual.log);
  assert.match(actual.outputs, /"newCritical":0/);
  assert.match(actual.outputs, /"notChecked":1/);
  assert.match(actual.summary, /0 new, 0 resolved, 0 unchanged/);
  const real = run(envelope({ ...audit, issues: [trap, issue] }), policy, prior.baseline);
  assert.equal(real.status, 1, real.log);
  assert.match(real.outputs, /"newCritical":1/);
});

test("limited walk retains only missed occurrences and complete walks replace them", () => {
  const order = { ...trap, ruleId: "custom/keyboard-order_mismatch", title: "Focus order" };
  const full = run(envelope({ ...audit, issues: [trap, trap, order, issue] }), updateFindings);
  assert.ok(full.baseline);
  assert.equal(singlePage(full.baseline).findings?.limitedWalk, undefined);
  let file = full.baseline;
  for (let i = 0; i < 2; i++) {
    const saved = run(envelope({ ...audit, issues: [trap], job_id: "short",
      metadata: { ...audit.metadata, keyboard_walk_partial: true } }), updateFindings, undefined, file);
    assert.equal(saved.status, 0, saved.log);
    assert.ok(saved.baseline);
    file = saved.baseline;
    const page = singlePage(file);
    assert.equal(page.issues_count, 3);
    assert.equal(page.findings?.limitedWalk, true);
    assert.equal(page.findings?.jobId, undefined);
    assert.deepEqual(page.findings?.issues.map((item) => item.ruleId), [
      "accessibility/custom/keyboard-trap", "accessibility/custom/keyboard-trap",
      "accessibility/custom/keyboard-order_mismatch",
    ]);
  }
  const short = run(limitedWalk, policy, file);
  assert.equal(short.status, 0, short.log);
  assert.match(short.outputs, /"notChecked":3/);
  assert.match(short.outputs, /"resolved":0/);
  const corrected = run(envelope({ ...audit, issues: [] }), updateFindings, undefined, file);
  assert.equal(corrected.status, 0, corrected.log);
  assert.ok(corrected.baseline);
  assert.equal(singlePage(corrected.baseline).findings?.limitedWalk, undefined);
  assert.equal(singlePage(corrected.baseline).issues_count, 0);
});

test("limited walk keeps old keyboard debt through a score-only update without claiming full coverage", () => {
  const full = run(envelope({ ...audit, issues: [issue, trap] }), updateFindings);
  assert.ok(full.baseline);
  const scores = run(limitedWalk, { ...updateFindings, "INPUT_FINDING-COMPARISON": "off" }, undefined, full.baseline);
  assert.equal(scores.status, 0, scores.log);
  assert.ok(scores.baseline);
  assert.equal(singlePage(scores.baseline).findings, undefined);
  const resumed = run(limitedWalk, updateFindings, undefined, scores.baseline);
  assert.equal(resumed.status, 0, resumed.log);
  assert.ok(resumed.baseline);
  assert.deepEqual(singlePage(resumed.baseline).findings?.issues.map((item) => item.ruleId),
    ["accessibility/custom/keyboard-trap"]);
});

test("limited walk never carries a trap from a different page profile", () => {
  const full = run(envelope({ ...audit, issues: [trap] }), updateFindings);
  assert.ok(full.baseline);
  const old = JSON.parse(full.baseline);
  const page = Object.values(old.pages)[0] as { findings: { profile: string } };
  page.findings.profile = JSON.stringify([url, "standard", "different rules"]);
  const updated = run(limitedWalk, updateFindings, undefined, JSON.stringify(old));
  assert.equal(updated.status, 0, updated.log);
  assert.ok(updated.baseline);
  assert.deepEqual(singlePage(updated.baseline).findings?.issues, []);
});

test("limited walk retains standalone score checks", () => {
  const actual = run(limitedWalk, { "INPUT_FAIL-ON-CRITICAL": "false", INPUT_THRESHOLD: "60" });
  assert.equal(actual.status, 0, actual.log);
  assert.match(actual.outputs, /81/);
});

function withTarget(targetMatched: unknown, issues: (typeof issue)[] = []) {
  const scanManifest = { ...measuredEngine.metadata.scanManifest, targetMatched };
  return envelope({ ...audit, issues, metadata: { scanManifest } });
}

function saveTargetBase() {
  const saved = run(withTarget(true, [issue]), { ...policy, "INPUT_UPDATE-BASELINE": "true" });
  assert.equal(saved.status, 0, saved.log);
  assert.ok(saved.baseline);
  return saved.baseline;
}

for (const marker of [false, null, "true"]) {
  test(`page evidence blocks a critical verdict for ${JSON.stringify(marker)}`, () => {
    const actual = run(withTarget(marker));
    assert.equal(actual.status, 1, actual.log);
    assert.match(actual.log, /requested page/i);
    assert.equal(actual.outputs, "");
    assert.doesNotMatch(actual.log, /All threshold checks passed/);
  });
}

for (const comparison of ["off", "report"]) {
  test(`page evidence protects existing baseline bytes with comparison ${comparison}`, () => {
    const original = saveTargetBase();
    const actual = run(withTarget(false), {
      ...policy,
      "INPUT_FINDING-COMPARISON": comparison,
      "INPUT_UPDATE-BASELINE": "true",
    }, undefined, original);
    assert.equal(actual.status, 1, actual.log);
    assert.match(actual.log, /requested page/i);
    assert.equal(actual.baseline, original);
    assert.equal(actual.outputs, "");
  });
}

test("page evidence refuses a false resolution on a pull request", () => {
  const actual = run(withTarget(false), policy, saveTargetBase());
  assert.equal(actual.status, 1, actual.log);
  assert.match(actual.log, /requested page/i);
  assert.equal(actual.baseline, "{}");
  assert.doesNotMatch(actual.summary, /1 resolved/);
  assert.equal(actual.outputs, "");
});

test("page evidence blocks score comparisons even when regression gating is off", () => {
  const original = saveTargetBase();
  const actual = run(withTarget(false), { "INPUT_FAIL-ON-CRITICAL": "false" }, undefined, original);
  assert.equal(actual.status, 1, actual.log);
  assert.match(actual.log, /requested page/i);
  assert.equal(actual.baseline, original);
  assert.equal(actual.outputs, "");
});

test("page evidence blocks a passing score threshold from another page", () => {
  const actual = run(withTarget(false), { "INPUT_FAIL-ON-CRITICAL": "false", INPUT_THRESHOLD: "60" });
  assert.equal(actual.status, 1, actual.log);
  assert.match(actual.log, /requested page/i);
  assert.equal(actual.outputs, "");
});

test("page evidence permits an explicit report-only scan with a warning", () => {
  const actual = run(withTarget(false), { "INPUT_FAIL-ON-CRITICAL": "false" });
  assert.equal(actual.status, 0, actual.log);
  assert.match(actual.log, /requested page/i);
  assert.ok(actual.outputs.includes(JSON.stringify(withTarget(false))));
  assert.match(actual.summary, /No checks were evaluated/);
  assert.doesNotMatch(actual.outputs, /regression-detected|baseline-comparison|overall-score/);
  assert.doesNotMatch(actual.log, /All threshold checks passed/);
  assert.equal(actual.baseline, undefined);
});

test("page evidence keeps matching and older scans usable", () => {
  for (const result of [withTarget(true), envelope({ ...audit, issues: [] })]) {
    const actual = run(result, { "INPUT_UPDATE-BASELINE": "true" });
    assert.equal(actual.status, 0, actual.log);
    assert.ok(actual.baseline);
    assert.doesNotMatch(actual.log, /requested page/i);
  }
});

test("even a deliberate engine refresh requires a matching page", () => {
  const saved = JSON.parse(saveTargetBase());
  saved.pages[url].engine_version = "4.0.0";
  const original = JSON.stringify(saved);
  const actual = run(withTarget(false), {
    ...policy,
    GITHUB_REF: "refs/heads/main",
    "INPUT_FAIL-ON-REGRESSION": "true",
    "INPUT_UPDATE-BASELINE": "true",
  }, undefined, original);
  assert.equal(actual.status, 1, actual.log);
  assert.match(actual.log, /requested page/i);
  assert.equal(actual.baseline, original);
  assert.equal(actual.outputs, "");
});

const restricted = {
  ...audit,
  issues: { accessibility: [{ ...issue, title: "Visible issue", ruleId: "contrast", severity: "high" }] },
  tier_shaping: { gatedIssues: { usability: 0, accessibility: 2 } },
};
const malformed = [
  ["a text count", { gatedIssues: { usability: "0" } }],
  ["a negative count", { gatedIssues: { usability: -1 } }],
  ["a missing count map", {}],
  ["an array instead of a count map", { gatedIssues: [] }],
  ["no value", null],
] as const;

test("the critical check passes when only findings that are not critical are visible", () => {
  const actual = run(envelope(restricted));
  assert.equal(actual.status, 0, actual.log);
  assert.match(actual.log, /visible findings only\. This account's plan hides 2 more/);
  assert.match(actual.summary, /visible findings only/);
  assert.match(actual.outputs, /critical-count<<[^\n]+\n0\n/);
});

test("the critical check fails on a visible critical when others are hidden", () => {
  const actual = run(envelope({ ...restricted, issues: { accessibility: [issue] } }));
  assert.equal(actual.status, 1, actual.log);
  assert.match(actual.log, /Found 1 critical issue/);
});

for (const [label, tier_shaping] of malformed) {
  test(`the critical check rejects finding visibility with ${label}`, () => {
    const actual = run(envelope({ ...restricted, tier_shaping }));
    assert.equal(actual.status, 1, actual.log);
    assert.match(actual.log, /invalid finding visibility data/);
    assert.equal(actual.outputs, "");
  });
}

test("report-only mode shows a report with invalid finding visibility and says so", () => {
  const actual = run(envelope({ ...restricted, tier_shaping: {} }), { "INPUT_FAIL-ON-CRITICAL": "false" });
  assert.equal(actual.status, 0, actual.log);
  assert.match(actual.summary, /may not include every finding/);
});

for (const [label, gatedIssues] of [
  ["a paid response", {}],
  ["a restricted plan that hides nothing", { accessibility: 0, usability: 0 }],
] as const) {
  test(`does not mention hidden findings for ${label}`, () => {
    const actual = run(envelope({ ...restricted, tier_shaping: { gatedIssues } }));
    assert.equal(actual.status, 0, actual.log);
    assert.doesNotMatch(actual.log, /visible findings only/);
  });
}

for (const comparison of ["report", "fail-on-new-critical"]) {
  for (const [label, tier_shaping] of [["hidden findings", restricted.tier_shaping], ...malformed] as const) {
    test(`a PR ${comparison} comparison cannot report a resolution with ${label}`, () => {
      const actual = run(
        envelope({ ...restricted, tier_shaping }),
        { ...policy, "INPUT_FINDING-COMPARISON": comparison },
        saveBase(),
      );
      assert.equal(actual.status, 1, actual.log);
      assert.match(actual.log, /did not return every finding/);
      assert.equal(actual.outputs, "");
      assert.equal(actual.summary, "");
    });
  }
}

test("a restricted update saves scores without findings, so a later comparison stops", () => {
  const saved = run(envelope(restricted), { ...policy, "INPUT_UPDATE-BASELINE": "true" });
  assert.equal(saved.status, 0, saved.log);
  assert.match(saved.log, /::warning::The baseline keeps scores only/);
  const [page] = Object.values(JSON.parse(saved.baseline!).pages) as Record<string, unknown>[];
  assert.equal(page.overall, 81);
  assert.equal(page.findings, undefined);

  const compared = run(envelope({ ...audit, issues: [] }), policy, saved.baseline);
  assert.equal(compared.status, 1, compared.log);
  assert.match(compared.log, /Missing or incomplete findings/);
});

for (const severity of ["blocker", "serious", "urgent\u2028"]) {
  test(`the critical check rejects the unknown severity ${JSON.stringify(severity)}`, () => {
    const actual = run(envelope({ ...audit, issues: [{ ...issue, severity }] }));
    assert.equal(actual.status, 1, actual.log);
    assert.match(actual.log, /unknown severity "/);
    assert.equal(actual.outputs, "");
  });
}

test("the critical check accepts every current and legacy severity except critical", () => {
  const issues = ["high", " Medium ", "LOW", "info", "error", "warning"].map((severity) => ({ ...issue, severity }));
  const actual = run(envelope({ ...audit, issues }));
  assert.equal(actual.status, 0, actual.log);
  assert.match(actual.outputs, /issues-count<<[^\n]+\n6\n/);
});

test("report-only mode still reports an unknown severity", () => {
  const issues = [{ ...issue, severity: "blocker" }];
  const actual = run(envelope({ ...audit, issues }), { "INPUT_FAIL-ON-CRITICAL": "false" });
  assert.equal(actual.status, 0, actual.log);
});

test("a new-critical comparison rejects an unknown severity", () => {
  const issues = [issue, { ...issue, severity: "blocker" }];
  const actual = run(envelope({ ...audit, issues }), policy, saveBase());
  assert.equal(actual.status, 1, actual.log);
  assert.match(actual.log, /unknown severity "blocker"/);
});

test("a PR cannot use a valid finding snapshot to mask invalid base scores", () => {
  const base = JSON.parse(saveBase());
  const page = Object.values(base.pages)[0] as { overall: unknown };
  page.overall = "unmeasured";
  const actual = run(envelope(audit), {
    ...policy,
    "INPUT_FAIL-ON-REGRESSION": "true",
  }, JSON.stringify(base));
  assert.equal(actual.status, 1, actual.log);
  assert.match(actual.log, /invalid scores/i);
  assert.doesNotMatch(actual.log, /Running: npx/);
  assert.equal(actual.outputs, "");
  assert.equal(actual.baseline, "{}");
});

test("a PR comparison still fails on a base commit baseline without scores or findings", () => {
  const legacy = { version: 1, updated: "", pages: { [url.toLowerCase()]: { issues_count: 0 } } };
  for (const comparison of ["report", "fail-on-new-critical"]) {
    const actual = run(envelope(audit), { "INPUT_FINDING-COMPARISON": comparison }, JSON.stringify(legacy));
    assert.equal(actual.status, 1, actual.log);
    assert.match(actual.log, /Missing or incomplete findings/);
    assert.doesNotMatch(actual.log, /Running: npx/);
  }
});

test("a PR cannot publish resolved findings when a required score is missing", () => {
  const actual = run(envelope({ ...audit, issues: [], scores: {} }), {
    ...policy,
    "INPUT_FAIL-ON-REGRESSION": "true",
  }, saveBase());
  assert.equal(actual.status, 1, actual.log);
  assert.match(actual.log, /complete, measured score/);
  assert.equal(actual.outputs, "");
  assert.equal(actual.summary, "");
  assert.equal(actual.baseline, "{}");
});

test("a PR adding a repeated critical finding fails against the base commit", () => {
  const actual = run(
    envelope({
      ...audit,
      scores: { overall: 78 },
      issues: [{ ...issue, selector: "#post" }, issue],
    }),
    policy,
    saveBase(),
  );
  assert.equal(actual.status, 1, actual.log);
  assert.match(actual.log, /1 new critical/);
  assert.match(actual.summary, /1 new, 0 resolved, 1 unchanged,/);
  assert.match(actual.summary, /Missing name/);
  assert.match(actual.outputs, /"delta":-3/);
  assert.equal(actual.baseline, "{}");
});

test("a PR removing a finding passes and names the resolved issue", () => {
  const actual = run(envelope({ ...audit, issues: [] }), policy, saveBase());
  assert.equal(actual.status, 0, actual.log);
  assert.match(actual.summary, /0 new, 1 resolved, 0 unchanged,/);
  assert.match(actual.summary, /Resolved.*Missing name/);
});

test("a renamed control is unchanged, and report mode does not gate additions", () => {
  const base = saveBase();
  const actual = run(
    envelope({ ...audit, issues: [{ ...issue, selector: "#renamed" }] }),
    policy,
    base,
  );
  assert.equal(actual.status, 0, actual.log);
  assert.match(actual.summary, /0 new, 0 resolved, 1 unchanged,/);
  const added = run(
    envelope({ ...audit, issues: [issue, issue] }),
    { ...policy, "INPUT_FINDING-COMPARISON": "report" },
    base,
  );
  assert.equal(added.status, 0, added.log);
  assert.match(added.summary, /1 new, /);
});

test("strict comparison cannot pass without matching, complete evidence", () => {
  const base = saveBase();
  for (const [result, source] of [
    [audit, "{}"],
    [{ ...audit, total_issues: 2 }, base],
    [{ ...audit, metadata: { partial: true } }, base],
    [{ ...audit, mode: "deep" }, base],
  ] as const) {
    const actual = run(envelope(result), policy, source);
    assert.equal(actual.status, 1, actual.log);
    assert.doesNotMatch(actual.summary, /1 resolved/);
  }
});

for (const previous of ["absent", "warning"] as const) {
  test(`padded critical severity fails comparison after ${previous}`, () => {
    const saved = run(
      envelope({ ...audit, issues: previous === "absent" ? [] : [{ ...issue, severity: previous }] }),
      { ...policy, "INPUT_UPDATE-BASELINE": "true" },
    );
    assert.ok(saved.baseline);
    const result = envelope({ ...audit, issues: [{ ...issue, severity: " CRITICAL " }] });
    const actual = run(result, policy, saved.baseline);
    assert.equal(actual.status, 1, actual.log);
    assert.match(actual.outputs, /"newCritical":1/);
    assert.match(actual.outputs, /critical-count<<[^\n]+\n1\n/);
    assert.ok(actual.outputs.includes(JSON.stringify(result)));
    assert.match(actual.summary, /Critical<\/td><td>1<\/td>/);
  });
}

function withLegacySeverity(severity: string) {
  const base = JSON.parse(saveBase());
  const page = Object.values(base.pages)[0] as { findings: { issues: { severity: string }[] } };
  const [first] = page.findings.issues;
  assert.ok(first, "expected a saved baseline finding");
  first.severity = severity;
  return JSON.stringify(base);
}

test("a blank severity in a legacy baseline cannot produce a verdict", () => {
  const actual = run(envelope(audit), policy, withLegacySeverity("   "));
  assert.equal(actual.status, 1, actual.log);
  assert.doesNotMatch(actual.outputs, /finding-counts<</);
});

test("a padded critical severity in a legacy baseline remains unchanged", () => {
  const actual = run(envelope(audit), policy, withLegacySeverity(" CRITICAL "));
  assert.equal(actual.status, 0, actual.log);
  assert.match(actual.outputs, /"unchanged":1/);
  assert.match(actual.outputs, /"newCritical":0/);
});

test("the new-critical check also catches severity escalation", () => {
  const saved = run(
    envelope({ ...audit, issues: [{ ...issue, severity: "warning" }] }),
    { ...policy, "INPUT_UPDATE-BASELINE": "true" },
  );
  assert.ok(saved.baseline);
  const actual = run(envelope(audit), policy, saved.baseline);
  assert.equal(actual.status, 1, actual.log);
  assert.match(actual.outputs, /"regressed":1/);
  assert.match(actual.outputs, /"newCritical":1/);
});

test("a missing base commit cannot fall back to the checkout or start a scan", () => {
  const actual = run(envelope(audit), {
    ...policy,
    GITHUB_EVENT_NAME: "pull_request",
  });
  assert.equal(actual.status, 1, actual.log);
  assert.doesNotMatch(actual.log, /Running: npx/);
});

const linked = { ...policy, "INPUT_COMPARISON-LINK": "true" };

test("links the stored job pair without sending findings or the target in the link", () => {
  const saved = saveBase();
  const actual = run(
    envelope({ ...audit, job_id: "job-current", issues: [] }),
    linked,
    saved,
  );
  assert.equal(actual.status, 0, actual.log);
  const link = "https://vertaaux.ai/reports/job-current?baseline=fixture-1";
  assert.ok(actual.outputs.includes("report-url<<"));
  assert.match(
    actual.outputs,
    /report-url<<[^\n]+\nhttps:\/\/vertaaux.ai\/reports\/job-current\n/,
  );
  assert.match(
    actual.outputs,
    /comparison-url<<[^\n]+\nhttps:\/\/vertaaux.ai\/reports\/job-current\?baseline=fixture-1\n/,
  );
  assert.ok(actual.summary.includes(link));
});

test("old snapshots, identical jobs and invalid references never manufacture a comparison URL", () => {
  const saved = saveBase();
  const parsed = JSON.parse(saved);
  const entry = Object.values(parsed.pages)[0] as {
    findings: { jobId?: string };
  };
  const current = envelope({ ...audit, job_id: "job-current" });
  for (const id of [undefined, "job-current", "other?name=value"]) {
    entry.findings.jobId = id;
    const actual = run(current, linked, JSON.stringify(parsed));
    assert.equal(actual.status, 0, actual.log);
    assert.doesNotMatch(actual.outputs, /comparison-url<</);
    assert.doesNotMatch(actual.summary, /\?baseline=/);
  }
});

test("should not emit a comparison URL unless comparison-link is true", () => {
  const actual = run(
    envelope({ ...audit, job_id: "job-current", issues: [] }),
    policy,
    saveBase(),
  );
  assert.doesNotMatch(actual.outputs, /comparison-url<</);
});

test("should not link the comparison in the summary by default", () => {
  const actual = run(
    envelope({ ...audit, job_id: "job-current", issues: [] }),
    policy,
    saveBase(),
  );
  assert.doesNotMatch(actual.summary, /\?baseline=/);
});

test("should reject an invalid comparison-link value before starting a scan", () => {
  const actual = run(
    envelope({ ...audit, job_id: "job-current" }),
    { ...policy, "INPUT_COMPARISON-LINK": "yes" },
    saveBase(),
  );
  assert.doesNotMatch(actual.log, /Running: npx/);
});

test("reordering repeated findings does not trip the new-critical gate", () => {
  const low = { ...issue, severity: "low" };
  const saved = run(
    envelope({ ...audit, issues: [low, issue] }),
    { ...policy, "INPUT_UPDATE-BASELINE": "true" },
  );
  assert.ok(saved.baseline);
  const reordered = run(envelope({ ...audit, issues: [issue, low] }), policy, saved.baseline);
  assert.equal(reordered.status, 0, reordered.log);
  assert.match(reordered.outputs, /"unchanged":2/);
  assert.match(reordered.outputs, /"newCritical":0/);

  const escalated = run(envelope({ ...audit, issues: [issue, issue] }), policy, saved.baseline);
  assert.equal(escalated.status, 1, escalated.log);
  assert.match(escalated.outputs, /"newCritical":1/);
});

test("padding after punctuation cannot turn an existing critical issue into a new one", () => {
  const padded = { ...issue, title: "Missing name! \n" };
  const actual = run(envelope({ ...audit, issues: [padded] }), policy, saveBase());
  assert.equal(actual.status, 0, actual.log);
  assert.match(actual.summary, /0 new, 0 resolved, 1 unchanged/);
  assert.match(actual.outputs, /"newCritical":0/);
});

test("a slower page changes severity instead of becoming a new issue and a fix", () => {
  const slow = { title: "Slow page load time", severity: "medium" };
  const verySlow = {
    title: "Very slow page load time", severity: "high",
    ruleId: "synthetic/usability-very-slow-page-load-time-12",
  };
  const save = (timing: typeof slow) => run(
    envelope({ ...audit, issues: [timing] }),
    { ...policy, "INPUT_UPDATE-BASELINE": "true" },
  ).baseline;
  const worse = run(envelope({ ...audit, issues: [verySlow] }), policy, save(slow));
  assert.equal(worse.status, 0, worse.log);
  assert.match(worse.summary, /0 new, 0 resolved, 0 unchanged, 1 regressed, 0 improved/);
  assert.match(worse.summary, /Regressed.*Very slow page load time/);
  assert.match(worse.outputs, /"newCritical":0/);

  const better = run(envelope({ ...audit, issues: [slow] }), policy, save(verySlow));
  assert.equal(better.status, 0, better.log);
  assert.match(better.summary, /0 new, 0 resolved, 0 unchanged, 0 regressed, 1 improved/);
  assert.match(better.summary, /Improved.*Slow page load time/);

  const critical = run(envelope({ ...audit, issues: [verySlow, issue] }), policy, save(slow));
  assert.equal(critical.status, 1, critical.log);
  assert.match(critical.outputs, /"newCritical":1/);
  assert.match(critical.summary, /1 new, 0 resolved, 0 unchanged, 1 regressed, 0 improved/);
});

// a matching row count alone cannot establish that the last page arrived.
const withoutCount = { ...audit, issues: firstPage.issues };
const conflicting = { ...firstPage, total_issues: firstPage.issues.length };
for (const [label, result] of [
  ["a full default page without metadata", withoutCount],
  ["a full maximum page without metadata", { ...audit, issues: Array.from({ length: 1000 }, () => ({ severity: "low" })) }],
  ["a full custom page without a total", { ...audit, issues: [low], page: 1, per_page: 1 }],
  ["a matching count but a contradictory page count", conflicting],
  ["a second page presented as the whole result", { ...audit, issues: [low], page: 2, total_issues: 1 }],
  ["an invalid page size", { ...audit, issues: [low], per_page: 0, total_issues: 1 }],
  ["a nonnumeric page count", { ...audit, issues: [low], total_issues: 1, total_pages: "1" }],
] as const) {
  test(`pagination evidence blocks a critical pass for ${label}`, () => {
    const actual = run(envelope(result));
    assert.equal(actual.status, 1, actual.log);
    assert.match(actual.log, /Cannot evaluate.*critical/i);
    assert.doesNotMatch(actual.log, /All threshold checks passed/);
    assert.doesNotMatch(actual.outputs, /critical-count<</);
  });
}

for (const comparison of ["off", "report"]) {
  test(`pagination evidence preserves the baseline with comparison ${comparison}`, () => {
    const previous = saveBase();
    const actual = run(envelope(conflicting), {
      ...policy,
      "INPUT_FINDING-COMPARISON": comparison,
      "INPUT_UPDATE-BASELINE": "true",
    }, undefined, previous);
    assert.equal(actual.status, 1, actual.log);
    assert.match(actual.log, /pagination/i);
    assert.equal(actual.baseline, previous);
    assert.doesNotMatch(actual.outputs, /finding-counts/);
  });
}

for (const comparison of ["report", "fail-on-new-critical"]) {
  test(`pagination evidence blocks a false resolution with ${comparison}`, () => {
    const actual = run(envelope(withoutCount), {
      ...policy, "INPUT_FINDING-COMPARISON": comparison,
    }, saveBase());
    assert.equal(actual.status, 1, actual.log);
    assert.match(actual.log, /pagination/i);
    assert.doesNotMatch(actual.summary, /1 resolved/);
    assert.doesNotMatch(actual.outputs, /finding-counts/);
  });
}

test("pagination evidence keeps explicit report-only output and warns", () => {
  const actual = run(envelope(conflicting), { "INPUT_FAIL-ON-CRITICAL": "false" });
  assert.equal(actual.status, 0, actual.log);
  assert.match(actual.log, /pagination/i);
  assert.ok(actual.outputs.includes(JSON.stringify(envelope(conflicting))));
});

test("pagination evidence preserves inline groups and confirmed full pages", () => {
  for (const result of [
    { ...audit, issues: { accessibility: firstPage.issues } },
    { ...firstPage, total_issues: 100, total_pages: 1 },
    { ...firstPage, issues: [], total_issues: 0, total_pages: 0 },
    { ...firstPage, issues: [], total_issues: 0, total_pages: 1 },
    { ...audit, issues: [low] },
    { ...audit, issues: [...firstPage.issues, low] },
  ]) {
    const actual = run(envelope(result));
    assert.equal(actual.status, 0, actual.log);
    assert.match(actual.log, /All threshold checks passed/);
    assert.doesNotMatch(actual.log, /pagination/i);
  }
});

test("page identity reads a case-preserving finding profile from a legacy PR baseline", () => {
  const saved = JSON.parse(saveBase());
  const page = saved.pages[url];
  delete page.exact_url;
  const legacy = JSON.stringify({ ...saved, pages: { [url.toLowerCase()]: page } });
  const result = run(envelope({ ...audit, job_id: "job-current", issues: [] }), policy, legacy);
  assert.equal(result.status, 0, result.log);
  assert.match(result.summary, /1 resolved/);
});

test("page identity rejects a different PR page before looking up its findings", () => {
  const saved = saveBase();
  const wrong = url.toLowerCase();
  const result = run(envelope({ ...audit, url: wrong, issues: [] }), { ...policy, INPUT_URL: wrong }, saved);
  assert.equal(result.status, 1, result.log);
  assert.match(result.log, /missing or incomplete findings/i);
  assert.doesNotMatch(result.summary, /1 resolved/);
});

test("baseline mode rejects a mismatched finding profile at the pinned PR base before scanning", () => {
  const original = JSON.parse(saveBase());
  delete original.pages[url].mode;
  const result = run(envelope({ ...audit, mode: "basic" }), { ...policy, INPUT_MODE: "basic" }, JSON.stringify(original));
  assert.equal(result.status, 1, result.log);
  assert.match(result.log, /baseline mode/i);
  assert.doesNotMatch(result.log, /Running: npx/);
  assert.equal(result.outputs, "");
  assert.equal(result.summary, "");
});
