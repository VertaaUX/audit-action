import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { isGitDirName, isInsideGitDir, readFileNoFollow, resolveInsideCheckout, writeFileNoFollow } from "../src/lib/checkout-path.js";
import { loadBaseline, saveBaseline } from "../src/baseline.js";

const JSON_NAME = /^[A-Za-z0-9._-]+\.json$/;
const IS_POSIX = process.platform !== "win32";

describe("checkout path guard", () => {
  let tmpRepo: string;
  let originalCwd: string;

  beforeEach(() => {
    originalCwd = process.cwd();
    tmpRepo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "audit-action-1203-")));
    fs.mkdirSync(path.join(tmpRepo, ".git"));
    fs.writeFileSync(path.join(tmpRepo, ".git", "config"), "[core]\n");
    process.chdir(tmpRepo);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  });

  it("refuses a link into the .git directory", () => {
    fs.symlinkSync(path.join(tmpRepo, ".git", "config"), path.join(tmpRepo, "baseline.json"));
    assert.throws(() => resolveInsideCheckout("baseline.json", "baseline path"), /\.git directory/);
  });

  it("refuses a path inside the .git directory", () => {
    assert.throws(() => resolveInsideCheckout(".git/hooks.json", "baseline path"), /\.git directory/);
  });

  it("does not overwrite git metadata through a baseline link", () => {
    fs.symlinkSync(path.join(tmpRepo, ".git", "config"), path.join(tmpRepo, ".vertaaux-baseline.json"));
    assert.throws(() => saveBaseline(undefined, "https://example.com", { overall: 90 }, 0), /\.git directory/);
  });

  it("refuses an allowed name that links to a file with another name", () => {
    fs.writeFileSync(path.join(tmpRepo, "notes.txt"), "secret");
    fs.symlinkSync(path.join(tmpRepo, "notes.txt"), path.join(tmpRepo, "baseline.json"));
    assert.throws(() => resolveInsideCheckout("baseline.json", "baseline path", JSON_NAME), /named like/);
  });

  it("accepts a regular file with an allowed name", () => {
    fs.writeFileSync(path.join(tmpRepo, "baseline.json"), "{}");
    assert.equal(resolveInsideCheckout("baseline.json", "baseline path", JSON_NAME), path.join(tmpRepo, "baseline.json"));
  });

  it("does not quote file contents when a baseline fails to parse", () => {
    fs.writeFileSync(path.join(tmpRepo, ".vertaaux-baseline.json"), "TOPSECRETVALUE not json");
    const warnings: string[] = [];
    const originalWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      warnings.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    try {
      loadBaseline();
    } finally {
      process.stdout.write = originalWrite;
    }
    assert.equal(warnings.join("").includes("TOPSECRET"), false);
  });

  it("refuses to read a directory as a file", () => {
    fs.mkdirSync(path.join(tmpRepo, "dir.json"));
    assert.throws(() => readFileNoFollow(path.join(tmpRepo, "dir.json")), /regular file/);
  });

  it("refuses to read through a link swapped in after the check", { skip: !IS_POSIX }, () => {
    fs.writeFileSync(path.join(tmpRepo, "target.json"), "{}");
    fs.symlinkSync(path.join(tmpRepo, "target.json"), path.join(tmpRepo, "swapped.json"));
    assert.throws(() => readFileNoFollow(path.join(tmpRepo, "swapped.json")), { code: "ELOOP" });
  });

  it("refuses to write through a link swapped in after the check", { skip: !IS_POSIX }, () => {
    fs.writeFileSync(path.join(tmpRepo, "target.json"), "{}");
    fs.symlinkSync(path.join(tmpRepo, "target.json"), path.join(tmpRepo, "swapped.json"));
    assert.throws(() => writeFileNoFollow(path.join(tmpRepo, "swapped.json"), "{}"), { code: "ELOOP" });
  });
});

describe("git directory names per platform", () => {
  it("treats .GIT as the git directory on macOS", () => {
    assert.equal(isGitDirName(".GIT", "darwin"), true);
  });

  it("treats .Git as the git directory on Windows", () => {
    assert.equal(isGitDirName(".Git", "win32"), true);
  });

  it("treats the GIT~1 short name as the git directory on Windows", () => {
    assert.equal(isGitDirName("GIT~1", "win32"), true);
  });

  it("does not treat .GIT as the git directory on Linux", () => {
    assert.equal(isGitDirName(".GIT", "linux"), false);
  });

  it("does not treat .github as the git directory on macOS", () => {
    assert.equal(isGitDirName(".github", "darwin"), false);
  });
});

describe("paths into the git directory per platform", () => {
  it("refuses .GIT/x.json on macOS", () => {
    assert.equal(isInsideGitDir(".GIT/x.json", "darwin"), true);
  });

  it("refuses a trailing-dot .git on Windows", () => {
    assert.equal(isInsideGitDir(".git.\\x.json", "win32"), true);
  });

  it("refuses a trailing-space .git on Windows", () => {
    assert.equal(isInsideGitDir(".git \\x.json", "win32"), true);
  });

  it("refuses an NTFS stream of .git on Windows", () => {
    assert.equal(isInsideGitDir(".git::$INDEX_ALLOCATION\\x.json", "win32"), true);
  });

  it("allows a .github workflow path on Windows", () => {
    assert.equal(isInsideGitDir(".github\\baseline.json", "win32"), false);
  });

  it("allows .GIT on Linux, where it is a different directory", () => {
    assert.equal(isInsideGitDir(".GIT/x.json", "linux"), false);
  });
});
