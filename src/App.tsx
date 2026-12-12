import { readingView } from "./lib/reading";
import type { VaultClient } from "./lib/vaultClient";
import { AppearanceControls } from "./components/AppearanceControls";
import { BookShelf } from "./components/BookShelf";
import { bookKey, groupBooks, mergeRestoredSettings } from "./lib/studio";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Images,
  ChevronRight,
  Check,
  CircleAlert,
  Copy,
  Download,
  FileUp,
  HardDrive,
  Hash,
  ImageDown,
  Library,
  Moon,
  RefreshCw,
  ReceiptText,
  Search,
  Sparkles,
  Sun,
  Tags,
  Upload,
} from "lucide-react";
import { CardPreview } from "./components/CardPreview";
import { ScreenshotWorkspace } from "./components/ScreenshotWorkspace";
import {
  compactTitle,
  formatLocation,
  getCardDimensions,
  getRecentCutoff,
  safeFileStem,
  sizePresets,
} from "./lib/cardUtils";
import { formatMemoText } from "./lib/memoFormat.js";
import { mergeMemos, parseKindleClippings } from "./lib/kindleParser.js";
import {
  loadMemos,
  loadSettings,
  normalizeSettings,
  normalizeTags,
  parseStoredMemos,
  saveMemos,
  saveSettings,
  STORAGE_KEY,
} from "./lib/storage";
import type {
  AppSettings,
  AppStatus,
  FilterMode,
  Memo,
  MobileView,
  SizePreset,
  Template,
  Theme,
} from "./types";

const searchCache = new WeakMap<Memo, string>();
function searchText(memo: Memo) {
  let text = searchCache.get(memo);
  if (text === undefined) {
    text = [
      memo.quote,
      memo.comment,
      memo.title,
      memo.author,
      ...memo.tags,
      ...(memo.sourceRecords || []),
    ]
      .join(" ")
      .toLocaleLowerCase("zh-CN");
    searchCache.set(memo, text);
  }
  return text;
}
const EXPORT_PIXEL_RATIO = 3;
const MAX_IMPORT_BYTES = 25 * 1024 * 1024;
const MAX_BATCH_EXPORT = 50;
const AUTO_SYNC_INTERVAL_MS = 5_000;

type KindlePayload = {
  ok?: boolean;
  changed?: boolean;
  message?: string;
  memos?: Memo[];
  importedAt?: string;
  source?: string;
  revision?: string;
  transport?: "mtp" | "volume";
};

async function fetchKindleClippings(signal: AbortSignal, revision = "") {
  const query = revision ? `?revision=${encodeURIComponent(revision)}` : "";
  const response = await fetch(`/api/kindle-clippings${query}`, { signal });
  const payload = (await response.json()) as KindlePayload;
  return { response, payload };
}

function nextPaint() {
  return new Promise<void>((resolve) => {
    window.requestAnimationFrame(() =>
      window.requestAnimationFrame(() => resolve()),
    );
  });
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.download = filename;
  link.href = url;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export function App({ vault }: { vault?: VaultClient } = {}) {
  const [saveStatus, setSaveStatus] = useState("");
  const [screenPending, setScreenPending] = useState(false);
  const restoring = useRef(false);
  useEffect(() => vault?.listen(setSaveStatus), [vault]);
  const [limit, setLimit] = useState(100);

  const [workspaceView, setWorkspaceView] = useState<
    "shelf" | "memos" | "screenshots"
  >("shelf");
  const [shelfQuery, setShelfQuery] = useState("");
  const [recentBookKeys, setRecentBookKeys] = useState<string[]>([]);
  const dataMenuRef = useRef<HTMLDetailsElement>(null);
  const [screenshotCount, setScreenshotCount] = useState(0);
  const initialData = useMemo(() => vault?.initial ?? loadMemos(), [vault]);
  const [rawMemos, setMemos] = useState<Memo[]>(initialData.memos);
  const [showRaw, setShowRaw] = useState(false);
  const grouped = useMemo(() => readingView(rawMemos) as Memo[], [rawMemos]);
  const memos = showRaw ? rawMemos : grouped;
  const [selectedId, setSelectedId] = useState(
    () => initialData.memos[0]?.id || "",
  );
  const [query, setQuery] = useState("");
  const [activeTag, setActiveTag] = useState("");
  const [activeBook, setActiveBook] = useState("");
  const [filterMode, setFilterMode] = useState<FilterMode>("all");
  const [settings, setSettings] = useState<AppSettings>(
    () => vault?.settings ?? loadSettings(),
  );
  const [status, setStatus] = useState<AppStatus>(() =>
    initialData.warning
      ? { tone: "error", text: initialData.warning }
      : { tone: "neutral", text: "阅读数据只保存在这台电脑。" },
  );
  const [pasteText, setPasteText] = useState("");
  const [mobileView, setMobileView] = useState<MobileView>("library");
  const [isSyncing, setIsSyncing] = useState(false);
  const cancelBatch = useRef(false);
  const [batchProgress, setBatchProgress] = useState("");
  const [isExporting, setIsExporting] = useState(false);
  const [isManagingData, setIsManagingData] = useState(false);
  const [didCopy, setDidCopy] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const backupFileRef = useRef<HTMLInputElement>(null);
  const pasteDetailsRef = useRef<HTMLDetailsElement>(null);
  const copyTimerRef = useRef<number | null>(null);
  const memosRef = useRef<Memo[]>(initialData.memos);
  const storageRevisionRef = useRef(initialData.revision);
  const syncInFlightRef = useRef(false);
  const lastKindleRevisionRef = useRef("");
  const kindleWasConnectedRef = useRef<boolean | null>(null);

  const { template, theme, size } = settings;

  useEffect(() => {
    const result = vault ? vault.stage([], settings) : saveSettings(settings);
    if (!result.ok) setStatus({ tone: "error", text: result.message });
  }, [settings, vault]);

  useEffect(
    () => () => {
      if (copyTimerRef.current != null)
        window.clearTimeout(copyTimerRef.current);
    },
    [],
  );

  useEffect(() => {
    if (vault) return;
    function receiveExternalMemos(event: StorageEvent) {
      if (event.key !== STORAGE_KEY || event.newValue == null) return;
      const next = parseStoredMemos(event.newValue);
      if (next.warning || next.revision === storageRevisionRef.current) return;
      storageRevisionRef.current = next.revision;
      memosRef.current = next.memos;
      setMemos(next.memos);
      setSelectedId((current) =>
        next.memos.some((memo) => memo.id === current)
          ? current
          : next.memos[0]?.id || "",
      );
      setStatus({
        tone: "success",
        text: "已载入另一窗口刚保存的摘录修改。",
      });
    }
    window.addEventListener("storage", receiveExternalMemos);
    return () => window.removeEventListener("storage", receiveExternalMemos);
  }, [vault]);

  useEffect(() => {
    let disposed = false;
    let activeController: AbortController | null = null;

    let nextCheck = 0;
    let delay = 5000;
    async function pollKindle() {
      if (
        disposed ||
        restoring.current ||
        Date.now() < nextCheck ||
        document.hidden ||
        syncInFlightRef.current ||
        initialData.warning
      )
        return;
      syncInFlightRef.current = true;
      activeController = new AbortController();
      const timeout = window.setTimeout(
        () => activeController?.abort(),
        20_000,
      );

      try {
        const { response, payload } = await fetchKindleClippings(
          activeController.signal,
          lastKindleRevisionRef.current,
        );
        if (disposed || restoring.current) return;

        if (response.status === 404) {
          nextCheck = Date.now() + delay;
          delay = Math.min(30000, delay * 2);
          if (kindleWasConnectedRef.current !== false) {
            kindleWasConnectedRef.current = false;
            setStatus({
              tone: "neutral",
              text: "等待 Kindle 连接",
            });
          }
          return;
        }
        if (!response.ok || !payload.ok) {
          throw new Error(payload.message || "自动检测 Kindle 失败。");
        }

        delay = 5000;
        nextCheck = 0;
        const connectionChanged = kindleWasConnectedRef.current !== true;
        kindleWasConnectedRef.current = true;

        if (payload.changed === false) {
          if (connectionChanged) {
            setStatus({
              tone: "success",
              text: "Kindle 已连接，正在自动监测新摘录。",
            });
          }
          return;
        }
        if (!Array.isArray(payload.memos) || payload.memos.length === 0) {
          setStatus({
            tone: "neutral",
            text: "Kindle 已连接，但 My Clippings.txt 中还没有可同步的摘录。",
          });
          return;
        }

        const importedAt = payload.importedAt || new Date().toISOString();
        const result = mergeMemos(
          memosRef.current,
          payload.memos,
          importedAt,
        ) as { memos: Memo[]; added: number; updated: number };
        if (result.memos.length > 20000) {
          setStatus({
            tone: "error",
            text: "合并后超过两万条，已取消自动导入。",
          });
          return;
        }
        memosRef.current = result.memos;
        setMemos(result.memos);
        setSelectedId((current) => current || result.memos[0]?.id || "");
        const saveResult = vault
          ? vault.stage(result.memos)
          : saveMemos(result.memos, storageRevisionRef.current);
        if (saveResult.ok) {
          storageRevisionRef.current = saveResult.revision;
          if (payload.revision)
            lastKindleRevisionRef.current = payload.revision;
        }
        setStatus(
          saveResult.ok
            ? {
                tone: "success",
                text: `${payload.source || "Kindle"} 已自动同步：新增 ${result.added} 条，更新 ${result.updated} 条，共 ${readingView(result.memos).length} 条阅读内容。`,
              }
            : { tone: "error", text: saveResult.message },
        );
      } catch (error) {
        if (!disposed && kindleWasConnectedRef.current !== false) {
          kindleWasConnectedRef.current = false;
          setStatus({
            tone: "error",
            text:
              error instanceof DOMException && error.name === "AbortError"
                ? "Kindle 自动检测超时，将继续重试；原有摘录已保留。"
                : "Kindle 自动检测暂时失败，将继续重试。",
          });
        }
      } finally {
        window.clearTimeout(timeout);
        activeController = null;
        syncInFlightRef.current = false;
      }
    }

    function pollWhenVisible() {
      if (!document.hidden) {
        nextCheck = 0;
        void pollKindle();
      }
    }

    void pollKindle();
    const interval = window.setInterval(pollKindle, AUTO_SYNC_INTERVAL_MS);
    document.addEventListener("visibilitychange", pollWhenVisible);
    return () => {
      disposed = true;
      activeController?.abort();
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", pollWhenVisible);
    };
  }, [vault]);

  const selectedMemo = useMemo(
    () => memos.find((memo) => memo.id === selectedId) || memos[0],
    [memos, selectedId],
  );

  const tags = useMemo(() => {
    const counts = new Map<string, number>();
    memos.forEach((memo) =>
      memo.tags.forEach((tag) => counts.set(tag, (counts.get(tag) || 0) + 1)),
    );
    return Array.from(counts.entries()).sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh-CN"),
    );
  }, [memos]);

  const books = useMemo(() => groupBooks(memos).length, [memos]);
  const recentCutoff = useMemo(() => getRecentCutoff(memos), [memos]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase("zh-CN");
    return memos.filter((memo) => {
      if (activeBook && bookKey(memo) !== activeBook) return false;
      const haystack = needle ? searchText(memo) : "";
      if (needle && !haystack.includes(needle)) return false;
      if (activeTag && !memo.tags.includes(activeTag)) return false;
      if (filterMode === "untagged" && memo.tags.length > 0) return false;
      if (filterMode === "recent")
        return (Date.parse(memo.importedAt || "") || 0) === recentCutoff;
      return true;
    });
  }, [activeBook, activeTag, filterMode, memos, query, recentCutoff]);

  function persist(nextMemos: Memo[], changed?: Memo) {
    memosRef.current = nextMemos;
    setMemos(nextMemos);
    if (!selectedId && nextMemos[0]) setSelectedId(nextMemos[0].id);
    const result = vault
      ? vault.stage(changed ? [changed] : nextMemos)
      : saveMemos(nextMemos, storageRevisionRef.current);
    if (result.ok) storageRevisionRef.current = result.revision;
    return result;
  }

  async function exportFullBackup() {
    if (isManagingData) return;
    setIsManagingData(true);
    setStatus({ tone: "working", text: "正在整理完整备份..." });
    try {
      if (vault && !saveStatus.startsWith("未保存")) await vault.flush();
      const response = await fetch("/api/backup/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          vault && !saveStatus.startsWith("未保存")
            ? { revision: vault.revision }
            : { memos: memosRef.current, settings },
        ),
      });
      if (!response.ok) {
        const payload = await response.json();
        throw new Error(payload.message || "完整备份生成失败。");
      }
      const disposition = response.headers.get("content-disposition") || "";
      const filename =
        /filename="?([^";]+)"?/iu.exec(disposition)?.[1] ||
        `kindle-cards-backup-${new Date().toISOString().slice(0, 10)}.zip`;
      downloadBlob(await response.blob(), filename);
      setStatus({
        tone: "success",
        text: `完整备份已导出：${memosRef.current.length} 条摘录、${screenshotCount} 张截图。`,
      });
    } catch (error) {
      setStatus({
        tone: "error",
        text: error instanceof Error ? error.message : "完整备份生成失败。",
      });
    } finally {
      restoring.current = false;
      setIsManagingData(false);
    }
  }

  async function restoreFullBackup(file: File) {
    if (isManagingData) return;
    setIsManagingData(true);
    setStatus({ tone: "working", text: `正在校验 ${file.name}...` });
    try {
      if (vault) {
        restoring.current = true;
        await vault.flush();
        const revision = vault.revision;
        async function request(preview: boolean) {
          const response = await fetch(
            "/api/backup/restore" + (preview ? "?preview=1" : ""),
            {
              method: "POST",
              headers: {
                "Content-Type": "application/octet-stream",
                "X-Vault-Revision": revision,
              },
              body: file,
            },
          );
          const payload = await response.json();
          if (!response.ok || !payload.ok)
            throw Error(payload.message || "恢复失败");
          return payload;
        }
        const plan = await request(true);
        if (
          !window.confirm(
            "将新增 " +
              plan.added +
              " 条摘录，保留 " +
              plan.existing +
              " 条同编号本地记录。包内有 " +
              plan.screenshots +
              " 张截图，已有截图不覆盖。恢复前自动保存快照。继续？",
          )
        ) {
          setStatus({ tone: "neutral", text: "已取消恢复，资料未改变。" });
          return;
        }
        const result = await request(false);
        window.alert(
          "已新增 " +
            result.added +
            " 条摘录、" +
            result.screenshotsAdded +
            " 张截图。保留本地差异 " +
            result.conflicts +
            " 条。",
        );
        window.location.reload();
        return;
      }
      const response = await fetch("/api/backup/restore", {
        method: "POST",
        headers: { "Content-Type": file.type || "application/octet-stream" },
        body: file,
      });
      const payload = await response.json();
      if (!response.ok || !payload.ok)
        throw new Error(payload.message || "备份恢复失败。");
      const restored = parseStoredMemos(JSON.stringify(payload.memos));
      if (restored.warning) throw new Error(restored.warning);
      const currentById = new Map(
        memosRef.current.map((memo) => [memo.id, memo]),
      );
      let memoConflicts = 0;
      let memosAdded = 0;
      for (const memo of restored.memos) {
        const current = currentById.get(memo.id);
        if (!current) {
          currentById.set(memo.id, memo);
          memosAdded += 1;
        } else if (JSON.stringify(current) !== JSON.stringify(memo)) {
          memoConflicts += 1;
        }
      }
      const nextMemos = [...currentById.values()];
      const saveResult = persist(nextMemos);
      if (!saveResult.ok) throw new Error(saveResult.message);
      setSettings((current) =>
        mergeRestoredSettings(current, normalizeSettings(payload.settings)),
      );
      setStatus({
        tone: memoConflicts ? "neutral" : "success",
        text: `恢复完成：新增 ${memosAdded} 条摘录、${payload.screenshotsAdded || 0} 张截图；已有资料保持不变${memoConflicts ? `，${memoConflicts} 条同编号差异保留当前版本` : ""}。`,
      });
    } catch (error) {
      setStatus({
        tone: "error",
        text: error instanceof Error ? error.message : "备份恢复失败。",
      });
    } finally {
      restoring.current = false;
      setIsManagingData(false);
    }
  }

  function changeSetting<Key extends keyof AppSettings>(
    key: Key,
    value: AppSettings[Key],
  ) {
    setSettings((current) => ({ ...current, [key]: value }));
  }

  function importParsed(
    parsed: Memo[],
    importedAt = new Date().toISOString(),
    source = "文件",
  ) {
    if (initialData.warning) {
      setStatus({ tone: "error", text: initialData.warning });
      return false;
    }
    if (parsed.length === 0) {
      setStatus({
        tone: "error",
        text: `${source} 中没有识别到 Kindle 摘录，请确认文件内容。`,
      });
      return;
    }

    const result = mergeMemos(memosRef.current, parsed, importedAt) as {
      memos: Memo[];
      added: number;
      updated: number;
    };
    if (result.memos.length > 20000) {
      setStatus({ tone: "error", text: "合并后超过两万条，已取消导入。" });
      return false;
    }
    const saveResult = persist(result.memos);
    setActiveBook("");
    setQuery("");
    setFilterMode("recent");
    setActiveTag("");
    const affected = result.memos.find(
      (memo) => memo.importedAt === importedAt,
    );
    setSelectedId(affected?.id || result.memos[0]?.id || "");
    setStatus(
      saveResult.ok
        ? {
            tone: "success",
            text: `${source} 已完成：新增 ${result.added} 条，更新 ${result.updated} 条，共 ${readingView(result.memos).length} 条阅读内容。`,
          }
        : { tone: "error", text: saveResult.message },
    );
    return saveResult.ok;
  }

  async function syncKindle() {
    if (syncInFlightRef.current) {
      setStatus({ tone: "working", text: "正在检测 Kindle，请稍候..." });
      return;
    }
    syncInFlightRef.current = true;
    setIsSyncing(true);
    setStatus({ tone: "working", text: "正在查找通过 USB 连接的 Kindle..." });
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 20_000);

    try {
      const { response, payload } = await fetchKindleClippings(
        controller.signal,
      );
      if (!response.ok || !payload.ok || !Array.isArray(payload.memos)) {
        throw new Error(payload.message || "同步失败。");
      }
      kindleWasConnectedRef.current = true;
      const saved = importParsed(
        payload.memos,
        payload.importedAt,
        payload.source || "Kindle",
      );
      if (saved && payload.revision)
        lastKindleRevisionRef.current = payload.revision;
    } catch (error) {
      const message =
        error instanceof DOMException && error.name === "AbortError"
          ? "查找 Kindle 超时，请重新连接设备或改用导入文件。"
          : error instanceof Error
            ? error.message
            : "没有找到 Kindle，请改用导入文件。";
      setStatus({ tone: "error", text: message });
    } finally {
      window.clearTimeout(timeout);
      syncInFlightRef.current = false;
      setIsSyncing(false);
    }
  }

  async function importFile(file: File) {
    const isTextFile =
      file.name.toLocaleLowerCase().endsWith(".txt") ||
      file.type === "text/plain" ||
      !file.type;
    if (!isTextFile) {
      setStatus({
        tone: "error",
        text: "请选择 Kindle 的 My Clippings.txt 文本文件。",
      });
      return;
    }
    if (file.size > MAX_IMPORT_BYTES) {
      setStatus({
        tone: "error",
        text: "文件超过 25 MB。请确认选择的是 Kindle 摘录文本。",
      });
      return;
    }

    try {
      setStatus({ tone: "working", text: `正在解析 ${file.name}...` });
      const text = await file.text();
      importParsed(
        parseKindleClippings(text) as Memo[],
        new Date().toISOString(),
        file.name,
      );
    } catch (error) {
      setStatus({
        tone: "error",
        text: error instanceof Error ? error.message : "文件读取失败。",
      });
    }
  }

  function updateMemo(id: string, changes: Partial<Memo>) {
    const nextMemos = rawMemos.map((memo) =>
      memo.id === id
        ? {
            ...memo,
            ...changes,
            editedFields: [
              ...new Set([
                ...(memo.editedFields || []),
                ...Object.keys(changes).filter((key) =>
                  ["quote", "comment", "tags"].includes(key),
                ),
              ]),
            ],
          }
        : memo,
    );
    const result = persist(
      nextMemos,
      nextMemos.find((memo) => memo.id === id),
    );
    if (!result.ok) setStatus({ tone: "error", text: result.message });
  }

  async function waitForCard(memoId: string) {
    for (let attempt = 0; attempt < 12; attempt += 1) {
      await nextPaint();
      if (cardRef.current?.dataset.memoId === memoId) return;
    }
    throw new Error("卡片预览未及时更新，请重试。");
  }

  async function captureCard(memo: Memo) {
    const card = cardRef.current;
    if (!card) throw new Error("卡片预览尚未准备好。");
    if (card.dataset.overflow === "true")
      throw new Error(
        "这段内容超出当前卡片可读容量，请选择更长的尺寸或分段制作。",
      );

    const dimensions = getCardDimensions(
      size,
      template,
      memo.quote || memo.comment || "",
      memo.comment || "",
    );
    const previousTransform = card.style.transform;
    card.style.transform = "none";

    try {
      await document.fonts.ready;
      await Promise.all(
        [...card.querySelectorAll("img")].map((image) => image.decode()),
      );
      const { toBlob } = await import("html-to-image");
      const blob = await toBlob(card, {
        cacheBust: true,
        pixelRatio: size === "phone" ? 1 : EXPORT_PIXEL_RATIO,
        width: dimensions.width,
        height: dimensions.height,
        style: {
          width: `${dimensions.width}px`,
          height: `${dimensions.height}px`,
        },
      });
      if (!blob) throw new Error("浏览器没有生成可下载的图片。");
      return blob;
    } finally {
      card.style.transform = previousTransform;
    }
  }

  async function exportCard() {
    if (!selectedMemo || isExporting) return;
    setIsExporting(true);
    try {
      await waitForCard(selectedMemo.id);
      const blob = await captureCard(selectedMemo);
      downloadBlob(
        blob,
        `${safeFileStem(selectedMemo.title)}-${Date.now()}.png`,
      );
      setStatus({ tone: "success", text: "卡片 PNG 已导出。" });
    } catch (error) {
      setStatus({
        tone: "error",
        text: error instanceof Error ? error.message : "卡片导出失败。",
      });
    } finally {
      setIsExporting(false);
    }
  }

  async function exportBatch() {
    if (filtered.length === 0 || isExporting) return;
    const originalId = selectedMemo?.id || "";
    const originalMobileView = mobileView;
    const batch = filtered.slice();
    if (
      batch.length > MAX_BATCH_EXPORT &&
      !window.confirm(
        "将导出 " +
          batch.length +
          " 张卡片，每 50 张生成一个压缩包。请允许浏览器下载多个文件。继续？",
      )
    )
      return;
    cancelBatch.current = false;
    setIsExporting(true);
    setMobileView("studio");
    let saved = 0;
    let failed = 0;
    try {
      const { default: JSZip } = await import("jszip");
      for (
        let start = 0;
        start < batch.length && !cancelBatch.current;
        start += MAX_BATCH_EXPORT
      ) {
        const zip = new JSZip();
        const errors: string[] = [];
        let count = 0;
        for (const [offset, memo] of batch
          .slice(start, start + MAX_BATCH_EXPORT)
          .entries()) {
          if (cancelBatch.current) break;
          const index = start + offset + 1;
          setBatchProgress(index + " / " + batch.length);
          setSelectedId(memo.id);
          try {
            await waitForCard(memo.id);
            const blob = await captureCard(memo);
            zip.file(
              String(index).padStart(4, "0") +
                "-" +
                safeFileStem(memo.title) +
                ".png",
              blob,
            );
            count++;
          } catch (error) {
            failed++;
            errors.push(index + " " + memo.title + " " + String(error));
          }
        }
        if (errors.length) zip.file("未导出清单.txt", errors.join("\n"));
        if (count || errors.length) {
          const archive = await zip.generateAsync({
            type: "blob",
            compression: "STORE",
          });
          downloadBlob(
            archive,
            "kindle-cards-" +
              Date.now() +
              "-part" +
              (start / MAX_BATCH_EXPORT + 1) +
              ".zip",
          );
          saved += count;
        }
      }
      setStatus({
        tone: failed || cancelBatch.current ? "neutral" : "success",
        text:
          (cancelBatch.current ? "已停止" : "处理完成") +
          "，已打包 " +
          saved +
          " 张，失败 " +
          failed +
          " 张。" +
          (failed ? "详见压缩包内清单。" : ""),
      });
    } catch (error) {
      setStatus({
        tone: "error",
        text: error instanceof Error ? error.message : "批量导出中断，请重试。",
      });
    } finally {
      setBatchProgress("");
      setSelectedId(originalId);
      setMobileView(originalMobileView);
      setIsExporting(false);
    }
  }

  async function copyMemoText() {
    if (!selectedMemo) return;
    const text = formatMemoText(selectedMemo);

    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const textarea = document.createElement("textarea");
        textarea.value = text;
        textarea.style.position = "fixed";
        textarea.style.opacity = "0";
        document.body.appendChild(textarea);
        textarea.select();
        const copied =
          typeof document.execCommand === "function" &&
          document.execCommand("copy");
        textarea.remove();
        if (!copied)
          throw new Error("浏览器未允许复制，请手动复制编辑区内容。");
      }

      setDidCopy(true);
      setStatus({
        tone: "success",
        text: "笔记文本已复制，可以直接粘贴。",
      });
      if (copyTimerRef.current != null)
        window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setDidCopy(false), 1_800);
    } catch (error) {
      setStatus({
        tone: "error",
        text: error instanceof Error ? error.message : "复制失败，请重试。",
      });
    }
  }

  const statusRole = status.tone === "error" ? "alert" : "status";
  const StatusIcon =
    status.tone === "success"
      ? Check
      : status.tone === "error"
        ? CircleAlert
        : status.tone === "working"
          ? RefreshCw
          : HardDrive;

  const shelfContent = (
    <BookShelf
      expanded={workspaceView === "shelf"}
      search={shelfQuery}
      recentKeys={recentBookKeys}
      memos={memos}
      selected={activeBook}
      covers={settings.bookCovers || {}}
      onAutoCovers={(incoming) => {
        if (!Object.keys(incoming).length) return;
        setSettings((current) => ({
          ...current,
          bookCovers: { ...incoming, ...current.bookCovers },
        }));
      }}
      onSelect={(key) => {
        setActiveBook(key);
        setWorkspaceView("memos");
        setMobileView("library");
        if (key)
          setRecentBookKeys((keys) =>
            [key, ...keys.filter((value) => value !== key)].slice(0, 3),
          );
        const first = memos.find((memo) => !key || bookKey(memo) === key);
        if (first) setSelectedId(first.id);
      }}
      onCover={(key, url) =>
        setSettings((current) => ({
          ...current,
          bookCovers: { ...current.bookCovers, [key]: url },
        }))
      }
    />
  );

  return (
    <main
      inert={isManagingData}
      className={`appShell view-${workspaceView} mobile-${mobileView}`}
      aria-busy={isSyncing || isExporting || isManagingData}
    >
      <aside className="appSidebar" aria-label="主导航">
        <div className="sidebarBrand">
          <span className="brandIcon">
            <BookOpen size={22} aria-hidden="true" />
          </span>
          <div>
            <strong>Kindle Cards</strong>
            <small>本机资料库 · v{import.meta.env.KC_VERSION}</small>
          </div>
        </div>
        <nav aria-label="资料导航">
          <button
            aria-current={workspaceView === "shelf" ? "page" : undefined}
            onClick={() => setWorkspaceView("shelf")}
          >
            <BookOpen size={20} aria-hidden="true" />
            我的书架
          </button>
          <button
            aria-current={workspaceView === "memos" ? "page" : undefined}
            onClick={() => {
              setWorkspaceView("memos");
              setActiveBook("");
              setMobileView("library");
            }}
          >
            <Library size={20} aria-hidden="true" />
            全部摘录
          </button>
          <button
            aria-current={workspaceView === "screenshots" ? "page" : undefined}
            onClick={() => setWorkspaceView("screenshots")}
          >
            <Images size={20} aria-hidden="true" />
            截图
          </button>
        </nav>
        <div className="sidebarTools">
          <button
            disabled={isSyncing || isExporting}
            onClick={() => void syncKindle()}
          >
            <RefreshCw size={18} aria-hidden="true" />
            连接与同步
            <ChevronRight size={16} aria-hidden="true" />
          </button>
          <button
            onClick={() => {
              if (dataMenuRef.current) {
                dataMenuRef.current.open = !dataMenuRef.current.open;
                if (dataMenuRef.current.open)
                  dataMenuRef.current.querySelector("summary")?.focus();
              }
            }}
          >
            <HardDrive size={18} aria-hidden="true" />
            备份与恢复
            <ChevronRight size={16} aria-hidden="true" />
          </button>
          <small>已导入资料可离线查看</small>
        </div>
      </aside>
      <header className="appHeader">
        <div className="brandLockup">
          <span className="brandIcon" aria-hidden="true">
            <BookOpen size={21} />
          </span>
          <div>
            <h1>Kindle Cards</h1>
            <p>本机资料库 · v{import.meta.env.KC_VERSION}</p>
          </div>
        </div>

        <div className="headerActions">
          <button
            className="actionButton secondary"
            onClick={syncKindle}
            disabled={isSyncing || isExporting}
          >
            <RefreshCw
              className={isSyncing ? "spin" : ""}
              size={17}
              aria-hidden="true"
            />
            {isSyncing ? "正在同步" : "立即同步"}
          </button>
          <button
            className="actionButton primary"
            onClick={() => fileRef.current?.click()}
            disabled={isExporting}
          >
            <FileUp size={17} aria-hidden="true" />
            导入文件
          </button>
          <input
            ref={fileRef}
            hidden
            type="file"
            accept=".txt,text/plain"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void importFile(file);
              event.currentTarget.value = "";
            }}
          />
          <details ref={pasteDetailsRef} className="importMore">
            <summary>粘贴导入</summary>
            <div className="importPopover">
              <label htmlFor="paste-clippings">My Clippings.txt 内容</label>
              <textarea
                id="paste-clippings"
                value={pasteText}
                onChange={(event) => setPasteText(event.target.value)}
                placeholder="粘贴 Kindle 摘录文本"
              />
              <button
                className="actionButton primary"
                disabled={!pasteText.trim()}
                onClick={() => {
                  importParsed(
                    parseKindleClippings(pasteText) as Memo[],
                    new Date().toISOString(),
                    "粘贴内容",
                  );
                  setPasteText("");
                  if (pasteDetailsRef.current)
                    pasteDetailsRef.current.open = false;
                }}
              >
                <Upload size={16} aria-hidden="true" />
                解析内容
              </button>
            </div>
          </details>
          <details ref={dataMenuRef} className="importMore dataMore">
            <summary>备份与恢复</summary>
            <div className="importPopover dataPopover">
              <strong>完整备份与恢复</strong>
              <p>备份包含摘录、本地修改、设置、截图原图和编辑历史。</p>
              <button
                className="actionButton secondary"
                disabled={isManagingData || screenPending || isSyncing}
                onClick={() => void exportFullBackup()}
              >
                <Download size={16} aria-hidden="true" /> 导出完整备份
              </button>
              <button
                className="actionButton secondary"
                disabled={isManagingData || screenPending || isSyncing}
                onClick={() => backupFileRef.current?.click()}
              >
                <Upload size={16} aria-hidden="true" /> 从备份恢复
              </button>
              <input
                ref={backupFileRef}
                hidden
                type="file"
                accept=".zip,application/zip,application/octet-stream"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) void restoreFullBackup(file);
                  event.currentTarget.value = "";
                }}
              />
            </div>
          </details>
        </div>
      </header>

      <section
        className={`statusStrip ${status.tone}`}
        role={statusRole}
        aria-live="polite"
        aria-atomic="true"
      >
        <div className="statusMessage">
          <StatusIcon
            className={status.tone === "working" ? "spin" : ""}
            size={16}
            aria-hidden="true"
          />
          <span>{status.text}</span>
          {vault && <strong role="status">{saveStatus}</strong>}
        </div>
        <div className="libraryStats" aria-label="摘录统计">
          <span>
            <strong>{memos.length}</strong> 条摘录
          </span>
          <span>
            <strong>{books}</strong> 本书
          </span>
          <span>
            <strong>{tags.length}</strong> 个标签
          </span>
        </div>
      </section>

      <nav className="workspaceTabs" aria-label="阅读资料类型">
        <button
          aria-pressed={workspaceView === "shelf"}
          onClick={() => setWorkspaceView("shelf")}
        >
          书架
        </button>
        <button
          aria-pressed={workspaceView === "memos"}
          onClick={() => setWorkspaceView("memos")}
        >
          摘录 <span>{memos.length}</span>
        </button>
        <button
          aria-pressed={workspaceView === "screenshots"}
          onClick={() => setWorkspaceView("screenshots")}
        >
          截图 <span>{screenshotCount}</span>
        </button>
      </nav>
      <section
        className="shelfPage"
        hidden={workspaceView !== "shelf"}
        aria-label="我的书架"
      >
        <div className="shelfPageHeading">
          <h2>我的书架</h2>
        </div>
        <div className="searchField">
          <Search size={20} aria-hidden="true" />
          <input
            aria-label="搜索书架"
            placeholder="搜索书名、作者或摘录"
            value={shelfQuery}
            onChange={(event) => setShelfQuery(event.target.value)}
          />
        </div>
        {workspaceView === "shelf" && shelfContent}
        {!memos.length && (
          <div className="emptyState">
            <BookOpen size={36} aria-hidden="true" />
            <h3>从第一本书的摘录开始</h3>
            <p>
              连接 Kindle 自动同步，或使用上方导入文件。已有资料始终保存在本机。
            </p>
          </div>
        )}
      </section>
      <ScreenshotWorkspace
        active={workspaceView === "screenshots"}
        books={[...new Set(memos.map((memo) => memo.title))]}
        onPendingChange={setScreenPending}
        onCount={setScreenshotCount}
      />
      <div className="workspace" hidden={workspaceView !== "memos"}>
        <section className="libraryPane" aria-label="摘录库">
          <div className="paneHeading">
            {rawMemos.length > grouped.length && (
              <button
                className="quietButton rawToggle"
                aria-pressed={showRaw}
                onClick={() => {
                  setShowRaw(!showRaw);
                  setFilterMode("all");
                }}
              >
                {showRaw ? "折叠输入历史" : "原始记录 · " + rawMemos.length}
              </button>
            )}
            <div>
              <h2>
                {filtered.length === memos.length
                  ? `${memos.length} 条内容`
                  : `${filtered.length} 条结果`}
              </h2>
            </div>
            <button
              className="quietButton"
              onClick={() =>
                batchProgress
                  ? (cancelBatch.current = true)
                  : void exportBatch()
              }
              disabled={
                filtered.length === 0 || (isExporting && !batchProgress)
              }
            >
              <Download size={16} aria-hidden="true" />
              {batchProgress
                ? "停止 " + batchProgress
                : isExporting
                  ? "正在导出"
                  : "批量导出"}
            </button>
          </div>

          {workspaceView === "memos" && (
            <details className="bookPicker">
              <summary>
                {activeBook
                  ? compactTitle(JSON.parse(activeBook)[0])
                  : "按书籍筛选"}
              </summary>
              {shelfContent}
            </details>
          )}
          <div className="searchField">
            <Search size={18} aria-hidden="true" />
            <input
              aria-label="搜索摘录"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索摘录、评论、书名或标签"
            />
          </div>

          <div className="filterRow" role="group" aria-label="摘录筛选">
            {(
              [
                ["all", "全部"],
                ["recent", "最近导入"],
                ["untagged", "未加标签"],
              ] as [FilterMode, string][]
            ).map(([value, label]) => (
              <button
                key={value}
                aria-pressed={filterMode === value}
                className={filterMode === value ? "active" : ""}
                onClick={() => setFilterMode(value)}
              >
                {label}
              </button>
            ))}
          </div>

          {tags.length > 0 && (
            <div className="tagScroller" role="group" aria-label="按标签筛选">
              <button
                className={!activeTag ? "active" : ""}
                aria-pressed={!activeTag}
                onClick={() => setActiveTag("")}
              >
                <Tags size={14} aria-hidden="true" /> 全部标签
              </button>
              {tags.map(([tag, count]) => (
                <button
                  key={tag}
                  className={activeTag === tag ? "active" : ""}
                  aria-pressed={activeTag === tag}
                  onClick={() => setActiveTag(tag)}
                >
                  #{tag} <span>{count}</span>
                </button>
              ))}
            </div>
          )}

          <div className="memoList">
            {filtered.slice(0, limit).map((memo) => (
              <article
                key={memo.id}
                className={
                  selectedMemo?.id === memo.id
                    ? "memoItem selected"
                    : "memoItem"
                }
              >
                <button
                  className="memoSelect"
                  onClick={() => setSelectedId(memo.id)}
                >
                  <span className="memoMeta">
                    <strong title={memo.title}>
                      {compactTitle(memo.title)}
                    </strong>
                    <small>{formatLocation(memo)}</small>
                  </span>
                  <span className="memoQuote">
                    {memo.quote || memo.comment}
                  </span>
                  {memo.comment && memo.quote && (
                    <span className="memoComment">{memo.comment}</span>
                  )}
                  <span className="memoTags">
                    {memo.tags.length
                      ? memo.tags.map((tag) => <span key={tag}>#{tag}</span>)
                      : null}
                  </span>
                </button>
                <button
                  className="buildButton"
                  onClick={() => {
                    setSelectedId(memo.id);
                    setMobileView("studio");
                  }}
                >
                  制作卡片
                </button>
              </article>
            ))}
            {filtered.length > limit && (
              <button
                className="actionButton secondary"
                onClick={() => setLimit((n) => n + 100)}
              >
                继续显示（剩余 {filtered.length - limit} 条）
              </button>
            )}
            {filtered.length === 0 && (
              <div className="emptyState">
                <span aria-hidden="true">
                  <Library size={24} />
                </span>
                <h3>
                  {memos.length ? "没有匹配的摘录" : "从 Kindle 带回第一条摘录"}
                </h3>
                <p>
                  {memos.length
                    ? "试试清除搜索词或切换筛选。"
                    : "连接 Kindle 同步，或导入 My Clippings.txt。"}
                </p>
                {!memos.length && (
                  <button
                    className="actionButton primary"
                    onClick={() => fileRef.current?.click()}
                  >
                    <FileUp size={16} aria-hidden="true" /> 导入文件
                  </button>
                )}
              </div>
            )}
          </div>
        </section>

        <aside className="studioPane" aria-label="卡片创作">
          <div className="studioHeading">
            <div>
              <h2>
                {selectedMemo ? compactTitle(selectedMemo.title) : "等待摘录"}
              </h2>
            </div>
          </div>

          <div className="controlDeck">
            <fieldset>
              <legend>内容</legend>
              <div className="segmented">
                {(["quote", "comment", "memo", "editorial"] as Template[]).map(
                  (item) => (
                    <button
                      key={item}
                      type="button"
                      aria-pressed={template === item}
                      className={template === item ? "active" : ""}
                      onClick={() => changeSetting("template", item)}
                    >
                      {item === "quote"
                        ? "金句"
                        : item === "comment"
                          ? "评论"
                          : item === "editorial"
                            ? "书页"
                            : "Memo"}
                    </button>
                  ),
                )}
              </div>
            </fieldset>
            <fieldset>
              <legend>主题</legend>
              <div className="segmented iconSegmented">
                {(["paper", "light", "dark", "receipt"] as Theme[]).map(
                  (item) => (
                    <button
                      key={item}
                      type="button"
                      aria-label={
                        item === "paper"
                          ? "纸张主题"
                          : item === "light"
                            ? "浅色主题"
                            : item === "receipt"
                              ? "小票主题"
                              : "深色主题"
                      }
                      aria-pressed={theme === item}
                      className={theme === item ? "active" : ""}
                      onClick={() => changeSetting("theme", item)}
                    >
                      {item === "receipt" ? (
                        <ReceiptText size={15} aria-hidden="true" />
                      ) : item === "dark" ? (
                        <Moon size={15} aria-hidden="true" />
                      ) : item === "light" ? (
                        <Sun size={15} aria-hidden="true" />
                      ) : (
                        <Sparkles size={15} aria-hidden="true" />
                      )}
                    </button>
                  ),
                )}
              </div>
            </fieldset>
            <label className="sizeField">
              <span>尺寸</span>
              <select
                value={size}
                onChange={(event) =>
                  changeSetting("size", event.target.value as SizePreset)
                }
              >
                {Object.entries(sizePresets).map(([key, item]) => (
                  <option key={key} value={key}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <AppearanceControls
            value={settings}
            onChange={(appearance) =>
              setSettings((current) => ({ ...current, ...appearance }))
            }
          />
          {selectedMemo ? (
            <>
              <CardPreview
                ref={cardRef}
                memo={selectedMemo}
                template={template}
                theme={theme}
                size={size}
                memoCount={memos.length}
                bookCount={books}
                memos={memos}
                appearance={settings}
                cover={settings.bookCovers?.[bookKey(selectedMemo)]}
              />
              <section className="editorPanel">
                <div className="editorHeading">
                  <h3>整理内容</h3>
                  <span>{saveStatus || "自动保存在本机"}</span>
                </div>
                {selectedMemo.sourceRecords?.length ? (
                  <details>
                    <summary>
                      查看 Kindle 原始记录（{selectedMemo.sourceRecords.length}
                      ）
                    </summary>
                    {selectedMemo.sourceRecords.map((record, i) => (
                      <pre
                        style={{
                          whiteSpace: "pre-wrap",
                          overflowWrap: "anywhere",
                        }}
                        key={i}
                      >
                        {record}
                      </pre>
                    ))}
                  </details>
                ) : null}
                <label>
                  <span>摘录</span>
                  <textarea
                    value={selectedMemo.quote}
                    onChange={(event) =>
                      updateMemo(selectedMemo.id, { quote: event.target.value })
                    }
                  />
                </label>
                <label>
                  <span>评论</span>
                  <textarea
                    value={selectedMemo.comment}
                    placeholder="写下这句话为什么值得保留"
                    onChange={(event) =>
                      updateMemo(selectedMemo.id, {
                        comment: event.target.value,
                      })
                    }
                  />
                </label>
                <label>
                  <span>标签</span>
                  <input
                    value={selectedMemo.tags.map((tag) => `#${tag}`).join(" ")}
                    placeholder="#写作 #心理学"
                    onChange={(event) => {
                      const nextTags = Array.from(
                        event.target.value.matchAll(
                          /#([\p{L}\p{N}_\-\u4e00-\u9fa5]+)/gu,
                        ),
                      ).map((match) => match[1]);
                      updateMemo(selectedMemo.id, {
                        tags: normalizeTags(nextTags),
                      });
                    }}
                  />
                </label>
                <div className="studioActions">
                  <button
                    className="actionButton secondary"
                    onClick={copyMemoText}
                    disabled={isExporting}
                  >
                    {didCopy ? (
                      <Check size={17} aria-hidden="true" />
                    ) : (
                      <Copy size={17} aria-hidden="true" />
                    )}
                    {didCopy ? "已复制" : "复制笔记文本"}
                  </button>
                  <button
                    className="actionButton primary"
                    onClick={exportCard}
                    disabled={isExporting}
                  >
                    <ImageDown size={17} aria-hidden="true" />
                    {isExporting ? "正在导出" : "导出 PNG"}
                  </button>
                </div>
              </section>
            </>
          ) : (
            <div className="emptyState previewEmpty">
              <span aria-hidden="true">
                <Hash size={24} />
              </span>
              <h3>还没有可预览的内容</h3>
              <p>导入摘录后，可以在这里编辑并导出分享卡片。</p>
            </div>
          )}
        </aside>
      </div>

      <nav
        className="mobileSwitcher"
        aria-label="移动端工作区切换"
        hidden={workspaceView !== "memos"}
      >
        <button
          className={mobileView === "library" ? "active" : ""}
          onClick={() => setMobileView("library")}
        >
          <Library size={17} aria-hidden="true" /> 摘录
        </button>
        <button
          className={mobileView === "studio" ? "active" : ""}
          onClick={() => setMobileView("studio")}
          disabled={!selectedMemo}
        >
          <Sparkles size={17} aria-hidden="true" /> 卡片
        </button>
      </nav>
    </main>
  );
}
