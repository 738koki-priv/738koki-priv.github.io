/** 保管庫の開閉と保存をまとめる。UI は snapshot を購読し、操作はこのクラスのメソッドで行う。 */
import { VaultError } from "../errors";
import { store, type StoredVault } from "../storage/store";
import { checkMasterPassword, credentialsFromPassword } from "../unlock/master-password";
import type { KdfInfo } from "../vault/engine";
import { Vault, type ItemDetail, type ItemDraft, type ItemSummary } from "../vault/vault";

export interface SessionSnapshot {
  phase: "loading" | "setup" | "locked" | "unlocked";
  items: ItemSummary[];
  saveState: "saved" | "saving" | "error";
  savedAt: number;
}

const EMPTY: ItemSummary[] = [];

export class Session {
  private vault: Vault | null = null;
  private snapshot: SessionSnapshot = { phase: "loading", items: EMPTY, saveState: "saved", savedAt: 0 };
  private readonly listeners = new Set<() => void>();
  private saving: Promise<void> | null = null;
  private dirty = false;
  private releaseTab: (() => void) | null = null;
  private closing: Promise<void> | null = null;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getSnapshot = (): SessionSnapshot => this.snapshot;

  async boot(): Promise<void> {
    const saved = await store.loadVault();
    this.set({ phase: saved ? "locked" : "setup", savedAt: saved?.savedAt ?? 0 });
  }

  /* ---------- 開く・閉じる ---------- */

  async create(password: string): Promise<void> {
    if (checkMasterPassword(password) === "too-short") throw new VaultError("invalid-input");
    await this.withTab(async () => {
      // 別のタブが先に作っていたら上書きしない
      if (await store.loadVault()) throw new VaultError("busy");
      const vault = Vault.create(await credentialsFromPassword(password));
      await this.start(vault, await this.write(vault));
    });
  }

  async unlock(password: string): Promise<void> {
    await this.closing; // 直前のロックで保存が続いていれば、終わるのを待つ
    await this.withTab(async () => {
      const saved = await store.loadVault();
      if (!saved) throw new VaultError("no-vault");
      const vault = await Vault.open(saved.bytes, await credentialsFromPassword(password));
      await this.start(vault, saved.savedAt);
    });
  }

  /**
   * .kdbx を読み込み、この端末の保管庫にする（既存の保管庫は置き換わる）。
   * 開けることを確かめ、書き込みが終わるまで、いまの保管庫には触れない。
   */
  async importFile(bytes: ArrayBuffer, password: string): Promise<{ upgraded: boolean; count: number }> {
    const incoming = await Vault.open(bytes, await credentialsFromPassword(password));
    const { upgraded } = incoming.adopt();
    const replace = async () => {
      await this.saving;
      const savedAt = await this.write(incoming);
      const old = this.vault;
      await this.start(incoming, savedAt);
      old?.dispose();
    };
    try {
      if (this.vault) await replace();
      else {
        await this.withTab(async () => {
          if (await store.loadVault()) throw new VaultError("busy");
          await replace();
        });
      }
    } catch (e) {
      incoming.dispose();
      throw e;
    }
    return { upgraded, count: this.snapshot.items.length };
  }

  /** 画面はすぐにロックし、進行中の保存が終わってから鍵とデータを消す。 */
  lock(): Promise<void> {
    this.closing ??= this.close().finally(() => (this.closing = null));
    return this.closing;
  }

  private async close(): Promise<void> {
    const vault = this.vault;
    if (!vault) return;
    const release = this.releaseTab;
    this.releaseTab = null;
    if (this.dirty && !this.saving) this.persist();
    const pending = this.saving;
    this.vault = null;
    this.set({ phase: "locked", items: EMPTY });
    try {
      await pending;
    } finally {
      vault.dispose();
      release?.();
    }
  }

  /** この端末のデータをすべて消す。 */
  async eraseDevice(): Promise<void> {
    this.dirty = false;
    await this.saving;
    this.vault?.dispose();
    this.vault = null;
    await store.clear();
    this.releaseTab?.();
    this.releaseTab = null;
    this.set({ phase: "setup", items: EMPTY, saveState: "saved", savedAt: 0 });
  }

  /* ---------- 項目 ---------- */

  detail = (id: string): ItemDetail | null => this.vault?.detail(id) ?? null;
  draft = (id: string): ItemDraft | null => this.vault?.draft(id) ?? null;
  readField = (id: string, key: string): string => this.vault?.readField(id, key) ?? "";

  saveItem = (id: string | null, draft: ItemDraft): string => this.change((v) => v.save(id, draft));
  setFavorite = (id: string, on: boolean): void => this.change((v) => v.setFavorite(id, on));
  duplicate = (id: string): string => this.change((v) => v.duplicate(id));
  remove = (id: string): void => this.change((v) => v.remove(id));
  restore = (id: string): void => this.change((v) => v.restore(id));

  /* ---------- 保存 ---------- */

  /** 保存済みの暗号化ファイルをそのまま返す。未保存の変更があれば書き終わるのを待つ。 */
  async exportFile(): Promise<StoredVault> {
    await this.saving;
    if (this.dirty) throw new VaultError("storage");
    const saved = await store.loadVault();
    if (!saved) throw new VaultError("no-vault");
    return saved;
  }

  retrySave = (): void => this.persist();

  get info(): { format: string; kdf: KdfInfo } | null {
    return this.vault && { format: this.vault.formatVersion, kdf: this.vault.kdf };
  }

  private change<T>(fn: (v: Vault) => T): T {
    if (!this.vault) throw new VaultError("no-vault");
    const result = fn(this.vault);
    this.dirty = true;
    this.set({ items: this.vault.list() });
    this.persist();
    return result;
  }

  /** 保存は直列に行い、保存中に来た変更は次の1回にまとめる。 */
  private persist(): void {
    const vault = this.vault;
    if (!vault || this.saving) return;
    this.set({ saveState: "saving" });
    this.saving = (async () => {
      try {
        while (this.dirty) {
          this.dirty = false;
          this.set({ savedAt: await this.write(vault) });
        }
        this.set({ saveState: "saved" });
      } catch {
        this.dirty = true; // 変更はメモリに残っている。再試行できる
        this.set({ saveState: "error" });
      } finally {
        this.saving = null;
      }
    })();
  }

  private async write(vault: Vault): Promise<number> {
    const savedAt = Date.now();
    await store.saveVault({ bytes: await vault.toBytes(), savedAt });
    return savedAt;
  }

  private async start(vault: Vault, savedAt: number): Promise<void> {
    this.vault = vault;
    this.dirty = false;
    this.set({ phase: "unlocked", items: vault.list(), saveState: "saved", savedAt });
  }

  /**
   * 同じ端末で保管庫を開けるタブを1つに限る。2つのタブで編集すると、
   * 後から保存した側が、もう一方の変更を消してしまうため。
   */
  private async withTab(fn: () => Promise<void>): Promise<void> {
    const release = await acquireTab();
    try {
      await fn();
      this.releaseTab = release;
    } catch (e) {
      release();
      throw e;
    }
  }

  private set(patch: Partial<SessionSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const fn of this.listeners) fn();
  }
}

function acquireTab(): Promise<() => void> {
  if (!globalThis.navigator?.locks) return Promise.resolve(() => {});
  return new Promise((resolve, reject) => {
    navigator.locks
      .request("vault-open", { ifAvailable: true }, (lock) => {
        if (!lock) {
          reject(new VaultError("busy"));
          return;
        }
        return new Promise<void>((release) => resolve(release));
      })
      .catch(reject);
  });
}
