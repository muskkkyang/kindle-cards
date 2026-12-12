import type { Memo, AppSettings } from "../types";
import {
  loadMemos,
  normalizeSettings,
  parseStoredMemos,
  SETTINGS_KEY,
} from "./storage";
type State = { revision: string; settings: AppSettings | null; memos: Memo[] };
async function api(body?: unknown): Promise<State> {
  const response = await fetch(
    "/api/vault",
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : { cache: "no-store" },
  );
  const result = await response.json();
  if (!response.ok || !result.revision)
    throw Error(result.message || "无法读取资料库");
  return result;
}
export async function connectVault() {
  let state = await api();
  if (state.revision === "empty") {
    const legacy = loadMemos();
    if (legacy.warning)
      throw Error(
        legacy.warning + " 请在旧版本修复或换一个空白浏览器配置导入备份。",
      );
    if (
      legacy.memos.length &&
      window.confirm(
        "在当前浏览器发现 " +
          legacy.memos.length +
          " 条旧版摘录。复制到此资料库？旧数据保持不变。若迁移自其他文件夹，请取消并使用完整 ZIP 恢复，以保留图片。",
      )
    ) {
      const settings = normalizeSettings(
        JSON.parse(localStorage.getItem(SETTINGS_KEY) || "null"),
      );
      const available = async (url: string) => {
        try {
          return (await fetch(url, { method: "HEAD" })).ok;
        } catch {
          return false;
        }
      };
      for (const [key, url] of Object.entries(settings.bookCovers || {})) {
        if (!(await available(url))) delete settings.bookCovers![key];
      }
      if (settings.background && !(await available(settings.background)))
        settings.background = "";
      await api({ revision: state.revision, memos: legacy.memos, settings });
      state = await api();
    }
  }
  return new VaultClient(state);
}
export class VaultClient {
  revision: string;
  initial;
  settings;
  private rows: Map<string, Memo>;
  private dirty = new Map<string, Memo>();
  private preferences?: AppSettings;
  private timer?: number;
  private saving?: Promise<void>;
  private failure = "";
  private notice = (message: string) => {
    void message;
  };
  constructor(state: State) {
    this.revision = state.revision;
    this.initial = parseStoredMemos(JSON.stringify(state.memos));
    if (this.initial.warning) throw Error(this.initial.warning);
    this.settings = normalizeSettings(state.settings);
    this.rows = new Map(this.initial.memos.map((m) => [m.id, m]));
  }
  listen(fn: (message: string) => void) {
    this.notice = fn;
    fn(this.failure || "资料库已连接");
    const guard = (event: BeforeUnloadEvent) => {
      if (this.failure || this.dirty.size || this.preferences || this.saving) {
        event.preventDefault();
        event.returnValue = true;
      }
    };
    const hide = () => {
      if (document.hidden) void this.flush().catch(() => {});
    };
    window.addEventListener("beforeunload", guard);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("beforeunload", guard);
      document.removeEventListener("visibilitychange", hide);
    };
  }
  stage(memos: Memo[], settings?: AppSettings) {
    if (
      settings &&
      JSON.stringify(this.settings) !== JSON.stringify(settings)
    ) {
      this.settings = settings;
      this.preferences = settings;
    }
    for (const m of memos)
      if (this.rows.get(m.id) !== m) {
        this.dirty.set(m.id, m);
        this.rows.set(m.id, m);
      }
    if (this.failure) return { ok: false as const, message: this.failure };
    if (this.dirty.size || this.preferences) {
      this.notice("正在保存…");
      window.clearTimeout(this.timer);
      this.timer = window.setTimeout(
        () => void this.flush().catch(() => {}),
        180,
      );
    }
    return { ok: true as const, revision: this.revision };
  }
  async flush(): Promise<void> {
    window.clearTimeout(this.timer);
    if (this.failure) throw Error(this.failure);
    if (this.saving) {
      await this.saving;
      return this.flush();
    }
    if (!this.dirty.size && !this.preferences) return;
    const memos = [...this.dirty.values()],
      settings = this.preferences;
    this.dirty.clear();
    this.preferences = undefined;
    this.saving = api({ revision: this.revision, memos, settings })
      .then((result) => {
        this.revision = result.revision;
      })
      .catch((error) => {
        this.failure = "未保存 · " + error.message;
        this.notice(this.failure);
        throw error;
      })
      .finally(() => {
        this.saving = undefined;
      });
    await this.saving;
    if (this.dirty.size || this.preferences) return this.flush();
    this.notice("已保存至本机");
  }
}
