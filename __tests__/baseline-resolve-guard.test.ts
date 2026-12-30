import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { loadBaseline, saveBaseline, createBaseline } from "../src/baseline.js";

// Layer 2 belt-and-braces: even if config.ts validation is bypassed, the
// fs-touching call sites in baseline.ts must refuse to escape repo root.
describe("baseline.ts resolveBaselinePath guard", () => {
  let tmpRepo: string;
  let originalCwd: string;

  before(() => {
    originalCwd = process.cwd();
    tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "audit-action-test-"));
    process.chdir(tmpRepo);
  });

  after(() => {
    process.chdir(originalCwd);
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  });

  it("loadBaseline refuses a committed symlink that points outside the checkout", () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "audit-action-outside-"));
    try {
      fs.writeFileSync(path.join(outside, "secret.json"), "{}");
      fs.symlinkSync(path.join(outside, "secret.json"), path.join(tmpRepo, "linked-baseline.json"));

      assert.throws(() => loadBaseline("linked-baseline.json"), /through a symlink/);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("saveBaseline refuses to write through a symlinked directory", () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "audit-action-outside-"));
    try {
      fs.symlinkSync(outside, path.join(tmpRepo, "linked-dir"));

      assert.throws(
        () => saveBaseline("linked-dir/baseline.json", "https://example.com", { overall: 90 }, 0),
        /through a symlink/
      );
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("saveBaseline refuses to write through a dangling symlink", () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "audit-action-outside-"));
    try {
      fs.symlinkSync(path.join(outside, "created.json"), path.join(tmpRepo, "dangling-baseline.json"));

      assert.throws(
        () => saveBaseline("dangling-baseline.json", "https://example.com", { overall: 90 }, 0),
        /through a symlink/
      );
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("loadBaseline rejects an absolute path that escapes cwd", () => {
    assert.throws(
      () => loadBaseline("/etc/passwd"),
      /inside the repository checkout/
    );
  });

  it("loadBaseline rejects a traversal path that escapes cwd", () => {
    assert.throws(
      () => loadBaseline("../../../etc/passwd"),
      /inside the repository checkout/
    );
  });

  it("saveBaseline refuses to write outside cwd via absolute path", () => {
    assert.throws(
      () =>
        saveBaseline(
          "/tmp/vertaaux-poc.json",
          "https://example.com",
          { overall: 90 },
          0
        ),
      /inside the repository checkout/
    );
  });

  it("saveBaseline refuses to write outside cwd via traversal", () => {
    assert.throws(
      () =>
        saveBaseline(
          "../../../tmp/vertaaux-poc.json",
          "https://example.com",
          { overall: 90 },
          0
        ),
      /inside the repository checkout/
    );
  });

  it("createBaseline refuses to write outside cwd via absolute path", () => {
    assert.throws(
      () =>
        createBaseline("/tmp/vertaaux-poc.json", [
          {
            url: "https://example.com",
            scores: { overall: 90 },
            issuesCount: 0,
          },
        ]),
      /inside the repository checkout/
    );
  });

  it("loadBaseline returns null for the default path when no file exists", () => {
    assert.equal(loadBaseline(), null);
  });

  it("saveBaseline + loadBaseline round-trip works for an in-repo path", () => {
    saveBaseline(
      ".vertaaux-baseline.json",
      "https://example.com",
      { overall: 88, accessibility: 92 },
      3
    );
    const loaded = loadBaseline(".vertaaux-baseline.json");
    assert.ok(loaded);
    assert.equal(loaded.version, 1);
    const page = loaded.pages["https://example.com/"];
    assert.equal(page?.overall, 88);
    assert.equal(page?.accessibility, 92);
    assert.equal(page?.issues_count, 3);
  });

  it("baseline mode checks the latest on-disk row before writing", () => {
    const file = ".scores.json";
    const url = "https://example.com/Checkout";
    createBaseline(file, [
      { url, mode: "deep", scores: { overall: 94 }, issuesCount: 0 },
      { url: "https://example.com/other", mode: "standard", scores: { overall: 81 }, issuesCount: 1 },
    ]);
    const before = fs.readFileSync(file, "utf8");
    assert.equal(loadBaseline(file)?.pages[url]?.mode, "deep");
    assert.throws(
      () => saveBaseline(file, url, { overall: 83 }, 0, { mode: "basic" }, "5.0.0"),
      /different scan mode/i,
    );
    assert.equal(fs.readFileSync(file, "utf8"), before);
    saveBaseline(file, url, { overall: 82 }, 1, { mode: "deep" }, "5.0.0");
    const updated = loadBaseline(file);
    assert.equal(updated?.pages[url]?.overall, 82);
    assert.equal(updated?.pages["https://example.com/other"]?.mode, "standard");
  });
});
