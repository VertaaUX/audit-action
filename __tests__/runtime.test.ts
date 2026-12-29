import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";

const read = (file: string) => readFileSync(new URL("../" + file, import.meta.url), "utf8");

test("the Action and its package target the same Node 24 runtime", () => {
  const { runs } = parse(read("action.yml"));
  const manifest = JSON.parse(read("package.json"));
  const lock = JSON.parse(read("package-lock.json"));
  assert.equal(runs.using, "node24");
  assert.equal(manifest.engines.node, "^24.24.0");
  assert.deepEqual(lock.packages[""].engines, manifest.engines);
});
