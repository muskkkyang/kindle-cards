import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { choose, compareVersions } from "../scripts/desktop.mjs";
test("sorts stable and prerelease versions numerically", () => {
  const versions = [
    "1.5.0-rc.10",
    "1.5.0-rc.2",
    "1.10.0",
    "1.5.0",
    "1.6.0-beta",
  ];
  assert.deepEqual(versions.sort(compareVersions), [
    "1.5.0-rc.2",
    "1.5.0-rc.10",
    "1.5.0",
    "1.6.0-beta",
    "1.10.0",
  ]);
});
test("desktop skips staged folders, falls back and shares one data root", async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "kc desktop "));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  for (const v of [".install-123", "1.5.0-rc.2", "1.5.0-rc.10", "1.5.0", "bad"])
    await fs.mkdir(path.join(home, "versions", v), { recursive: true });
  const seen = [];
  const result = await choose(home, async (root, v, data) => {
    assert.equal(root, path.join(home, "versions", v));
    assert.equal(data, path.join(home, "library", "screenshots"));
    seen.push(v);
    if (v === "1.5.0") throw Error("incomplete");
    return 4311;
  });
  assert.deepEqual(seen, ["1.5.0", "1.5.0-rc.10"]);
  assert.equal(result.port, 4311);
  assert.equal(result.failures.length, 1);
});
