import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import express from "express";
import { validMemos, validSettings } from "./backupArchive.mjs";

export function openVault(directory) {
  const filename = path.join(directory, "vault.sqlite");
  function access(work, write = false) {
    mkdirSync(directory, { recursive: true });
    const db = new DatabaseSync(filename);
    try {
      db.exec("PRAGMA busy_timeout=4000;PRAGMA synchronous=FULL;");
      const version = db.prepare("PRAGMA user_version").get().user_version;
      if (version > 1) throw Error("资料库版本较新，请升级应用。");
      if (!version)
        db.exec(`BEGIN IMMEDIATE;
 CREATE TABLE IF NOT EXISTS memo(id TEXT UNIQUE NOT NULL, body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS meta(id INTEGER PRIMARY KEY, revision TEXT, settings TEXT, bytes INTEGER NOT NULL, records INTEGER NOT NULL);
 INSERT OR IGNORE INTO meta VALUES(1,'empty',NULL,2,0);
 PRAGMA user_version=1; COMMIT;`);
      db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
      const state = db
        .prepare("SELECT revision,settings,bytes,records FROM meta WHERE id=1")
        .get();
      const result = work(db, state);
      db.exec("COMMIT");
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    } finally {
      db.close();
    }
  }
  function read() {
    return access((db, state) => ({
      revision: state.revision,
      settings: JSON.parse(state.settings),
      memos: db
        .prepare("SELECT body FROM memo ORDER BY rowid")
        .all()
        .map((row) => JSON.parse(row.body)),
    }));
  }
  function save({ revision, memos = [], settings }, merge = false) {
    if (
      !validMemos(memos) ||
      (settings !== undefined && !validSettings(settings))
    )
      throw Error("资料或设置格式无效，请检查重复编号。");
    return access((db, state) => {
      if (revision !== state.revision)
        throw Error("另一窗口已经保存，请导出当前草稿并刷新，避免覆盖。");
      const insert = db.prepare(
        "INSERT INTO memo(id,body) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body",
      );
      const get = db.prepare("SELECT body FROM memo WHERE id=?");
      let conflicts = 0,
        added = 0;
      for (const memo of memos) {
        const body = JSON.stringify(memo),
          old = get.get(memo.id);
        if (!old) added++;
        if (old && merge) {
          if (old.body !== body) conflicts++;
          continue;
        }
        state.bytes +=
          Buffer.byteLength(body) - (old ? Buffer.byteLength(old.body) : -1);
        insert.run(memo.id, body);
      }
      if (state.records + added > 20000)
        throw Error("合并后超过两万条，已取消。");
      if (state.bytes > 128 * 1024 * 1024)
        throw Error("摘录超过备份容量，已取消。");
      const previous = JSON.parse(state.settings);
      const next =
        merge && previous && settings
          ? {
              ...settings,
              ...previous,
              bookCovers: { ...settings.bookCovers, ...previous.bookCovers },
            }
          : (settings ?? previous);
      const key = randomUUID();
      const encoded = JSON.stringify(next);
      if (Buffer.byteLength(encoded) > 1024 * 1024 - 1)
        throw Error("设置过大，无法安全备份。");
      db.prepare(
        "UPDATE meta SET revision=?, settings=?,bytes=?,records=? WHERE id=1",
      ).run(key, encoded, state.bytes, state.records + added);
      return { revision: key, added, conflicts };
    }, true);
  }
  return { read, save, filename };
}
export function vaultRouter(vault) {
  const router = express.Router();
  router.get("/", (_req, res) => res.json(vault.read()));
  router.post("/", express.json({ limit: "128mb" }), (req, res) => {
    if (
      !req.is("application/json") ||
      req.get("sec-fetch-site") === "cross-site" ||
      (req.get("origin") && req.get("origin") !== "http://" + req.get("host"))
    )
      return res.sendStatus(403);
    res.json(vault.save(req.body));
  });
  router.use((error, _req, res, _next) =>
    res.status(409).json({ message: error.message }),
  );
  return router;
}
