import assert from "node:assert/strict";
import test from "node:test";
import { readingView } from "../src/lib/reading.js";
import { parseKindleClippings, mergeMemos } from "../src/lib/kindleParser.js";
import { validateAppearance } from "../src/lib/screenshotStore.mjs";
const note = (text, t) =>
  "书 (甲)\n- Your Note on Location 111 | Added on 2026年6月9日星期二 下午11:56:" +
  t +
  "\n\n" +
  text +
  "\n==========\n";
const quote =
  "书 (甲)\n- 您在第 12 页（位置 #108-110）的标注 | 添加于 2026年6月9日星期二 下午11:56:40\n\n原文\n==========\n";
test("pre-highlight IME revisions and Chinese # locations; raw records remain intact", () => {
  const raw = parseKindleClippings(
    note("yuan", 30) + note("愿", 32) + note("愿我", 34) + quote,
  );
  const saved = JSON.stringify(raw);
  const result = readingView(raw);
  assert.equal(result.length, 1);
  assert.equal(result[0].locationStart, 108);
  assert.equal(result[0].comment, "愿我");
  assert.equal(result[0].sourceRecords.length, 4);
  assert.equal(JSON.stringify(raw), saved);
  const edited = raw.map((m) =>
    m.type === "highlight"
      ? { ...m, editedFields: ["comment"], comment: "我的校订" }
      : m,
  );
  assert.equal(readingView(edited)[0].comment, "我的校订");
});
test("old # identity is reconciled without changing edited quote", () => {
  const parsed = parseKindleClippings(quote);
  const parts = JSON.parse(parsed[0].id.slice(4));
  parts[3] = parts[4] = null;
  const old = {
    ...parsed[0],
    id: "kc2:" + JSON.stringify(parts),
    locationStart: null,
    locationEnd: null,
    quote: "校订",
    editedFields: ["quote"],
  };
  const merged = mergeMemos([old], parsed);
  assert.equal(merged.added, 0);
  assert.equal(merged.memos[0].quote, "校订");
  assert.equal(mergeMemos(merged.memos, parsed).updated, 0);
});
test("two independent same-position notes and separate sessions remain visible", () => {
  const raw = parseKindleClippings(
    note("甲说", 12) + note("乙说", 14) + quote + note("另论", 58),
  );
  assert.equal(readingView(raw).length, 3);
  assert.ok(readingView(raw).some((m) => m.comment === "甲说"));
  assert.ok(readingView(raw).some((m) => m.comment === "乙说"));
});
test("all curated font keys survive appearance validation", () => {
  for (const font of [
    "kinghwa",
    "wenkai",
    "zhuque",
    "source",
    "huiwen",
    "jinkai",
    "xingkai",
    "dongguan",
    "iansui",
  ])
    assert.equal(validateAppearance({ font }).font, font);
});
