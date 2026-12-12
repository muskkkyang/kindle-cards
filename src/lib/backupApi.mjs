import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import express from "express";
import {
  createBackupArchive,
  MAX_BACKUP_BYTES,
  restoreBackupArchive,
} from "./backupArchive.mjs";

function allowLocalWrite(request, response, next) {
  const origin = request.get("origin");
  if (
    request.get("sec-fetch-site") === "cross-site" ||
    (origin && origin !== `http://${request.get("host")}`)
  )
    return response
      .status(403)
      .json({ ok: false, message: "仅允许本地应用管理备份。" });
  next();
}

export function backupRouter({ screenshotDirectory, appVersion, vault }) {
  const router = express.Router();
  router.use(allowLocalWrite);
  router.post(
    "/export",
    express.json({ limit: "128mb" }),
    async (request, response, next) => {
      try {
        const data =
          request.body?.revision && vault ? vault.read() : request.body;
        if (request.body?.revision && data.revision !== request.body.revision)
          throw Error("资料已变更，请刷新后重新备份。");
        const archive = await createBackupArchive({
          memos: data?.memos,
          settings: data?.settings ?? {
            theme: "dark",
            size: "landscape",
            template: "quote",
          },
          screenshotDirectory,
          appVersion,
        });
        response.attachment(
          `kindle-cards-backup-${new Date().toISOString().slice(0, 10)}.zip`,
        );
        response.type("application/zip").send(archive);
      } catch (error) {
        next(error);
      }
    },
  );
  router.post(
    "/restore",
    express.raw({
      type: [
        "application/zip",
        "application/x-zip-compressed",
        "application/octet-stream",
      ],
      limit: MAX_BACKUP_BYTES,
    }),
    async (request, response, next) => {
      try {
        const revision = request.get("x-vault-revision");
        if (vault && revision) {
          const current = vault.read();
          if (current.revision !== revision)
            throw Error("资料已变更，请刷新后重新恢复。");
          if (request.query.preview === "1") {
            const incoming = await restoreBackupArchive({
              bytes: request.body,
              screenshotDirectory,
              preview: true,
            });
            const ids = new Set(current.memos.map((m) => m.id));
            const added = incoming.memos.filter((m) => !ids.has(m.id)).length;
            return response.json({
              ok: true,
              added,
              existing: incoming.memos.length - added,
              screenshots: incoming.screenshotCount,
            });
          }
          const snapshot = await createBackupArchive({
            ...current,
            settings: current.settings ?? {
              theme: "dark",
              size: "landscape",
              template: "quote",
            },
            screenshotDirectory,
            appVersion,
          });
          const folder = path.join(screenshotDirectory, "snapshots");
          await fs.mkdir(folder, { recursive: true });
          await fs.writeFile(
            path.join(folder, Date.now() + "-" + randomUUID() + ".zip"),
            snapshot,
            { flag: "wx" },
          );
        }
        const result = await restoreBackupArchive({
          commit:
            vault && revision
              ? (data) => vault.save({ ...data, revision }, true)
              : undefined,
          bytes: request.body,
          screenshotDirectory,
        });
        response.json({
          ok: true,
          ...result.result,
          memos: result.memos,
          settings: result.settings,
          screenshotsAdded: result.screenshotsAdded,
          screenshotsExisting: result.screenshotsExisting,
        });
      } catch (error) {
        next(error);
      }
    },
  );
  router.use((error, _request, response, _next) => {
    response.status(error.type === "entity.too.large" ? 413 : 400).json({
      ok: false,
      message:
        error.type === "entity.too.large"
          ? "备份包须小于 256 MB。"
          : error.message || "备份操作失败。",
    });
  });
  return router;
}
