import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { openVault } from "../src/lib/vault.mjs";
import {
  createBackupArchive,
  restoreBackupArchive,
} from "../src/lib/backupArchive.mjs";
import { createScreenshotStore } from "../src/lib/screenshotStore.mjs";
import {
  parseKindleClippings as parse,
  mergeMemos,
} from "../src/lib/kindleParser.js";
import { createApiApp } from "../server.mjs";
import { listenForTest } from "./helpers/loopback.js";
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "kc-vault-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}
const settings = { template: "quote", theme: "paper", size: "portrait" };
const entry = (kind, page, body) =>
  "Book (A)\n- Your " +
  kind +
  " on page " +
  page +
  " | Added on Sunday\n\n" +
  body +
  "\n==========\n";
test("page identities, multiple notes, repeated lines and inline separators survive resync", () => {
  const parsed = parse(
    entry("Highlight", 2, "Yes") +
      entry("Highlight", 5, "Yes") +
      entry("Note", 7, "a") +
      entry("Note", 7, "b") +
      entry("Highlight", 8, "abc========xyz"),
  );
  const first = mergeMemos([], parsed);
  assert.equal(first.added, 5);
  assert.equal(first.memos[2].quote, "abc========xyz");
  assert.equal(mergeMemos(first.memos, parsed).added, 0);
  const linked = parse(
    entry("Highlight", 2, "Yes") +
      entry("Note", 2, "long thought") +
      entry("Note", 2, "new"),
  );
  assert.equal(linked[0].sourceRecords.length, 3);
  assert.match(linked[0].sourceRecords[2], /new/);
});
test("legacy edits and aliases survive repeated re-import", () => {
  const incoming = parse(entry("Highlight", 3, "word"));
  const legacy = {
    ...incoming[0],
    id: "Book|A|||word",
    quote: "my edit",
    editedFields: ["quote"],
  };
  const merged = mergeMemos([legacy], incoming);
  assert.equal(merged.added, 0);
  assert.equal(merged.memos[0].quote, "my edit");
  assert.equal(mergeMemos(merged.memos, incoming).updated, 0);
});
test("database persists across re-open, blocks stale clients, retains unaffected rows and rolls back", async (t) => {
  const dir = await fixture(t);
  const db = openVault(dir);
  const first = db.save({
    revision: "empty",
    memos: [{ id: "one" }, { id: "two" }],
    settings,
  });
  const other = openVault(dir);
  const next = other.save({
    revision: first.revision,
    memos: [{ id: "one", comment: "edited" }],
  });
  assert.throws(
    () => db.save({ revision: first.revision, memos: [{ id: "one" }] }),
    /窗口/,
  );
  assert.throws(
    () =>
      db.save({
        revision: next.revision,
        memos: [{ id: "three" }],
        settings: { ...settings, extra: "x".repeat(1100000) },
      }),
    /设置过大/,
  );
  assert.deepEqual(db.read().memos, [
    { id: "one", comment: "edited" },
    { id: "two" },
  ]);
  assert.equal(db.read().revision, next.revision);
});
test("restore preview and rejected database commit leave media untouched", async (t) => {
  const root = await fixture(t);
  const src = path.join(root, "src"),
    dest = path.join(root, "dest");
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
    "base64",
  );
  await createScreenshotStore(src).add(png, "anon.png", "", true);
  const bytes = await createBackupArchive({
    memos: [],
    settings,
    screenshotDirectory: src,
    appVersion: "1.4.0",
  });
  const options = { bytes, screenshotDirectory: dest };
  assert.equal(
    (await restoreBackupArchive({ ...options, preview: true })).screenshotCount,
    1,
  );
  await assert.rejects(fs.access(dest));
  await assert.rejects(
    restoreBackupArchive({
      ...options,
      commit() {
        throw Error("simulated failure");
      },
    }),
    /simulated/,
  );
  assert.deepEqual(await fs.readdir(dest), []);
});
test("20,000 records exceeding old pretty JSON boundary round trip", async (t) => {
  const screenshotDirectory = await fixture(t);
  const memos = Array.from({ length: 20000 }, (_, i) => ({
    id: String(i),
    title: "book",
    author: "A",
    quote: "a".repeat(1480),
    tags: [],
    comment: "",
  }));
  const bytes = await createBackupArchive({
    memos,
    settings,
    screenshotDirectory,
    appVersion: "1.5.0",
  });
  const restored = await restoreBackupArchive({ bytes, screenshotDirectory });
  assert.equal(restored.memos.length, 20000);
  assert.deepEqual(restored.memos.at(-1), memos.at(-1));
});
test("two ports share SQLite, backup preview is read-only, restore writes snapshot", async (t) => {
  const dir = await fixture(t);
  async function launch() {
    const { baseUrl, server } = await listenForTest(
      createApiApp({ screenshotDirectory: dir }),
    );
    t.after(() => server.close());
    return baseUrl;
  }
  const a = await launch(),
    b = await launch();
  const state = async (base) => (await fetch(base + "/api/vault")).json();
  const post = (url, data) =>
    fetch(url, {
      method: "POST",
      body: JSON.stringify(data),
      headers: { "Content-Type": "application/json" },
    });
  const empty = await post(a + "/api/backup/export", { revision: "empty" });
  assert.equal(empty.status, 200);
  const version = await (
    await post(a + "/api/vault", { revision: "empty", memos: [{ id: "x" }] })
  ).json();
  assert.equal((await state(b)).memos[0].id, "x");
  const bytes = await createBackupArchive({
    screenshotDirectory: dir,
    memos: [{ id: "x", comment: "different" }, { id: "y" }],
    settings,
    appVersion: "1.4.0",
  });
  const restore = async (suffix) =>
    (
      await fetch(b + "/api/backup/restore" + suffix, {
        method: "POST",
        body: bytes,
        headers: {
          "Content-Type": "application/zip",
          "x-vault-revision": version.revision,
        },
      })
    ).json();
  assert.equal((await restore("?preview=1")).added, 1);
  assert.equal((await state(a)).memos.length, 1);
  assert.equal((await restore("")).conflicts, 1);
  assert.equal((await state(a)).memos.length, 2);
  assert.equal((await fs.readdir(path.join(dir, "snapshots"))).length, 1);
});
