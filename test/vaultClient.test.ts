import { expect, test, vi } from "vitest";
import { connectVault, VaultClient } from "../src/lib/vaultClient";
import { STORAGE_KEY } from "../src/lib/storage";
const memo = {
  id: "one",
  title: "Book",
  author: "",
  quote: "text",
  comment: "",
  tags: [],
  page: "",
  locationStart: null,
  locationEnd: null,
  addedAtRaw: "",
};
const state = { revision: "empty", settings: null, memos: [] };
test("legacy migration copies only after confirmation and retains browser data", async () => {
  const raw = JSON.stringify([memo]);
  localStorage.setItem(STORAGE_KEY, raw);
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json(state))
    .mockResolvedValueOnce(Response.json({ revision: "v1" }))
    .mockResolvedValueOnce(
      Response.json({ ...state, revision: "v1", memos: [memo] }),
    );
  vi.stubGlobal("fetch", fetcher);
  vi.stubGlobal("confirm", () => true);
  const vault = await connectVault();
  expect(vault.initial.memos[0].id).toBe("one");
  expect(localStorage.getItem(STORAGE_KEY)).toBe(raw);
  expect(fetcher).toHaveBeenCalledTimes(3);
});
test("declined migration does not write to either store", async () => {
  const raw = JSON.stringify([memo]);
  localStorage.setItem(STORAGE_KEY, raw);
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json(state));
  vi.stubGlobal("fetch", fetcher);
  vi.stubGlobal("confirm", () => false);
  expect((await connectVault()).initial.memos).toHaveLength(0);
  expect(localStorage.getItem(STORAGE_KEY)).toBe(raw);
  expect(fetcher).toHaveBeenCalledTimes(1);
});
test("flush serializes in-flight edits and sends just the changed row", async () => {
  const vault = new VaultClient({
    ...state,
    memos: [memo, { ...memo, id: "two" }],
  });
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ revision: "first" }))
    .mockResolvedValueOnce(Response.json({ revision: "second" }));
  vi.stubGlobal("fetch", fetcher);
  vault.stage([{ ...memo, comment: "one" }]);
  const first = vault.flush();
  vault.stage([{ ...memo, comment: "two" }]);
  await first;
  expect(fetcher).toHaveBeenCalledTimes(2);
  const payload = JSON.parse(fetcher.mock.calls[1][1].body);
  expect(payload.revision).toBe("first");
  expect(payload.memos).toHaveLength(1);
  expect(payload.memos[0].comment).toBe("two");
  expect(vault.revision).toBe("second");
});
test("save conflict never acknowledges an edit or overwrites a newer revision", async () => {
  const vault = new VaultClient(state);
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ message: "conflict" }, { status: 409 }),
    );
  vi.stubGlobal("fetch", fetcher);
  vault.stage([memo]);
  await expect(vault.flush()).rejects.toThrow("conflict");
  expect(vault.stage([{ ...memo, comment: "second" }]).ok).toBe(false);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(vault.revision).toBe("empty");
});
