import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { validateConfigFile, loadConfig, mergeConfig, validateConfig } from "../src/config.js";

describe("validateConfigFile", () => {
  it("accepts the default-style relative .yml path", () => {
    assert.equal(
      validateConfigFile(".vertaaux.yml", "test"),
      ".vertaaux.yml"
    );
  });

  it("accepts a relative .yaml path", () => {
    assert.equal(
      validateConfigFile(".vertaaux.yaml", "test"),
      ".vertaaux.yaml"
    );
  });

  it("accepts a nested relative path under repo root", () => {
    const normalized = validateConfigFile(".configs/audit.yml", "test");
    assert.equal(normalized, path.normalize(".configs/audit.yml"));
  });

  it("rejects /proc/self/environ (the reporter's env-leak vector)", () => {
    assert.throws(
      () => validateConfigFile("/proc/self/environ", "config-file input"),
      /relative path/
    );
  });

  it("rejects an absolute path to /etc/passwd", () => {
    assert.throws(
      () => validateConfigFile("/etc/passwd", "test"),
      /relative path/
    );
  });

  it("rejects parent-directory traversal targeting .env", () => {
    assert.throws(
      () => validateConfigFile("../../../../.env", "test"),
      /\.\./
    );
  });

  it("rejects ~/.aws/credentials shape", () => {
    // The literal '~' is treated as a relative path component on
    // most filesystems; node does not expand it. Even so, the basename
    // pattern must reject 'credentials' (no .yml/.yaml extension).
    assert.throws(
      () => validateConfigFile("~/.aws/credentials", "test"),
      /\.yml or \.yaml/
    );
  });

  it("rejects .env files (no yaml extension)", () => {
    assert.throws(
      () => validateConfigFile(".env", "test"),
      /\.yml or \.yaml/
    );
  });

  it("rejects .json files (would be confusing to accept)", () => {
    assert.throws(
      () => validateConfigFile("config.json", "test"),
      /\.yml or \.yaml/
    );
  });

  it("rejects basenames with shell-special characters", () => {
    assert.throws(
      () => validateConfigFile("config$.yml", "test"),
      /[A-Za-z0-9._-]/
    );
    assert.throws(
      () => validateConfigFile("config space.yml", "test"),
      /[A-Za-z0-9._-]/
    );
  });

  it("includes the source label in the error message", () => {
    assert.throws(
      () => validateConfigFile("/proc/self/environ", "config-file input"),
      /config-file input/
    );
  });
});

describe("loadConfig (security: config-file)", () => {
  let tmpRepo: string;
  let originalCwd: string;

  before(() => {
    originalCwd = process.cwd();
    tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "audit-action-cfg-"));
    process.chdir(tmpRepo);
  });

  after(() => {
    process.chdir(originalCwd);
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  });

  it("rejects /proc/self/environ via Layer 1 validation", () => {
    assert.throws(
      () => loadConfig("/proc/self/environ"),
      /relative path/
    );
  });

  it("rejects ../../../../.env via Layer 1 validation", () => {
    assert.throws(
      () => loadConfig("../../../../.env"),
      /\.\./
    );
  });

  it("refuses a committed .vertaaux.yml symlink that points outside the checkout", () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "audit-action-outside-"));
    const link = path.join(tmpRepo, ".vertaaux.yml");
    try {
      fs.writeFileSync(path.join(outside, "secret.yml"), "fail_on_critical: false\n");
      fs.symlinkSync(path.join(outside, "secret.yml"), link);

      assert.throws(() => loadConfig(), /through a symlink/);
    } finally {
      fs.rmSync(link, { force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("defaults only when neither optional file exists", () => {
    assert.deepEqual(loadConfig(), {});
    assert.throws(() => loadConfig("missing.yml"), /not found/i);
  });

  it("loads a valid YAML file from a relative path", () => {
    fs.writeFileSync(
      path.join(tmpRepo, ".vertaaux.yml"),
      "fail_on_critical: false\nregression_threshold: 7\n",
      "utf-8"
    );
    const result = loadConfig(".vertaaux.yml");
    assert.equal(result.fail_on_critical, false);
    assert.equal(result.regression_threshold, 7);
  });

  it("keeps YAML snippets out of configuration errors", () => {
    const marker = "SYNTHETIC_PRIVATE_VALUE";
    fs.writeFileSync(path.join(tmpRepo, "leaky.yml"), `thresholds: [${marker}`);
    assert.throws(() => loadConfig("leaky.yml"), (error: Error) => {
      assert.match(error.message, /leaky.yml/);
      assert.ok(!error.message.includes(marker));
      return true;
    });
  });

  it("preserves CLI settings and applies the file's singular threshold", () => {
    fs.writeFileSync(path.join(tmpRepo, "shared.yml"), "threshold: 80.5\nfailOn: error\noutput: {format: json}\n");
    assert.equal(mergeConfig(loadConfig("shared.yml"), {}).thresholds.overall, 80.5);
  });
});

describe("score gate input validation", () => {
  it("isolates defaults across multiple invocations", () => {
    const first = mergeConfig({}, { threshold: "99" });
    const second = mergeConfig({}, {});
    assert.deepEqual(second.thresholds, {});
    assert.equal(first.thresholds.overall, 99);
  });

  it("keeps fractions and explicit zero while merging only supplied categories", () => {
    const config = mergeConfig(
      { thresholds: { usability: 75, overall: 95 } },
      { threshold: "80.5", thresholds: 'accessibility: 0\nclarity: "70"' },
    );
    assert.deepEqual(config.thresholds, { overall: 80.5, usability: 75, accessibility: 0, clarity: 70 });
  });

  for (const value of ["eighty", "20%", "-5", "101", "Infinity", "0x10", "90.1.1"]) {
    it(`rejects invalid single threshold ${value}`, () => {
      assert.throws(() => mergeConfig({}, { threshold: value }), /threshold/i);
    });
  }

  for (const value of ["[]", "false", "overall: .nan", "clarity: null", "usability: true",
    "bad: 10", "overall: 10\noverall: 20", "accessibility: [80]", "overall: {}"]) {
    it(`rejects unusable thresholds ${value}`, () => {
      assert.throws(() => mergeConfig({}, { thresholds: value }), /threshold/i);
    });
  }

  it("rejects conflicting overall minimums in a single config file", () => {
    assert.throws(() => mergeConfig({ threshold: 70, thresholds: { overall: 80 } }, {}), /either threshold/);
  });

  it("rejects an invalid regression tolerance", () => {
    assert.throws(() => mergeConfig({ regression_threshold: -1 }, {}), /regression_threshold/);
  });

  it("checks raw non-finite numbers in the final configuration too", () => {
    const config = mergeConfig({}, {});
    config.thresholds.overall = Number.NaN;
    config.regressionThreshold = Number.POSITIVE_INFINITY;
    assert.equal(validateConfig(config).length, 2);
  });
});
