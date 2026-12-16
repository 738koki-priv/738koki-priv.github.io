/** 保管庫の開閉と保存をまとめる。UI は snapshot を購読し、操作はこのクラスのメソッドで行う。 */
import { VaultError } from "../errors";
import { store, type StoredVault } from "../storage/store";
import { checkMasterPassword, credentialsFromHash, credentialsFromPassword } from "../unlock/master-password";
import { createPasskey, evaluatePrf, forgetPasskey, isPasskeyLikelySupported } from "../unlock/passkey";
import { unwrapCredentials, wrapCredentials, type QuickUnlockData } from "../unlock/quick-unlock";
import type { KdfInfo } from "../vault/engine";
import { Vault, type ItemDetail, type ItemDraft, type ItemSummary } from "../vault/vault";

export interface SessionSnapshot {
  phase: "loading" | "setup" | "locked" | "unlocked";
  items: ItemSummary[];
  saveState: "saved" | "saving" | "error";
  savedAt: number;
  /** この端末でクイック解錠を使える見込みがあるか */
  quickSupported: boolean;
  /** 登録済みなら、その情報。鍵や暗号文は含めない */
  quick: { createdAt: number; masterAt: number } | null;
  /** 続けて失敗した回数が上限に達し、マスターパスワードが必要 */
  quickBlocked: boolean;
}

const EMPTY: ItemSummary[] = [];
const QUICK_MAX_FAILURES = 3;

/** パスキーは作れたが、続けて PRF 出力を得るために、もう一度利用者の操作が要る。 */
export interface PendingQuick {
  credentialId: ArrayBuffer;
  prfSalt: Uint8Array<ArrayBuffer>;
}

export class Session {
  private vault: Vault | null = null;
  private snapshot: SessionSnapshot = {
    phase: "loading",
    items: EMPTY,
    saveState: "saved",
    savedAt: 0,
    quickSupported: false,
    quick: null,
    quickBlocked: false,
  };
  private readonly listeners = new Set<() => void>();
  private saving: Promise<void> | null = null;
  private dirty = false;
  private releaseTab: (() => void) | null = null;
  private closing: Promise<void> | null = null;
  private quickData: QuickUnlockData | null = null;
  private quickFailures = 0;
  /** 最後にマスターパスワードを入力した日時 */
  private masterAt = 0;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getSnapshot = (): SessionSnapshot => this.snapshot;

  async boot(): Promise<void> {
    const [saved, quick, quickSupported] = await Promise.all([
      store.loadVault(),
      store.loadQuick(),
      isPasskeyLikelySupported(),
    ]);
    this.setQuick(quick ?? null);
    this.set({ quickSupported, phase: saved ? "locked" : "setup", savedAt: saved?.savedAt ?? 0 });
  }

  /* ---------- 開く・閉じる ---------- */

  async create(password: string): Promise<void> {
    if (checkMasterPassword(password) === "too-short") throw new VaultError("invalid-input");
    await this.withTab(async () => {
      // 別のタブが先に作っていたら上書きしない
      if (await store.loadVault()) throw new VaultError("busy");
      const vault = Vault.create(await credentialsFromPassword(password));
      this.start(vault, await this.write(vault));
      this.masterAt = Date.now();
    });
  }

  async unlock(password: string): Promise<void> {
    await this.closing; // 直前のロックで保存が続いていれば、終わるのを待つ
    await this.withTab(async () => {
      const saved = await store.loadVault();
      if (!saved) throw new VaultError("no-vault");
      const vault = await Vault.open(saved.bytes, await credentialsFromPassword(password));
      this.open(vault, saved.savedAt);
    });
    this.masterAt = Date.now();
    this.quickFailures = 0;
    this.set({ quickBlocked: false });
    if (this.quickData) await this.storeQuick({ ...this.quickData, masterAt: this.masterAt }).catch(() => {});
  }

  /* ---------- クイック解錠 ---------- */

  /**
   * 生体認証または PIN で開く。3回続けて失敗したら、マスターパスワードの入力に切り替える。
   * Safari は利用者の操作の直後でないと認証を始められないため、最初に認証を呼ぶこと。
   */
  async unlockQuick(): Promise<void> {
    const data = this.quickData;
    if (!data || this.snapshot.quickBlocked) throw new VaultError("quick-broken");
    let prf: Uint8Array<ArrayBuffer>;
    try {
      prf = await evaluatePrf(data.credentialId, data.prfSalt);
    } catch (e) {
      this.quickFailures += 1;
      this.set({ quickBlocked: this.quickFailures >= QUICK_MAX_FAILURES });
      throw e;
    }
    try {
      await this.closing;
      await this.withTab(async () => {
        const [saved, current] = await Promise.all([store.loadVault(), store.loadQuick()]);
        if (!saved) throw new VaultError("no-vault");
        // 別のタブで解除や再登録をしていたら、手元に残った古いデータでは開かない
        if (!current || !sameBytes(current.credentialId, data.credentialId)) {
          this.setQuick(current ?? null);
          throw new VaultError("quick-broken");
        }
        const hash = await unwrapCredentials(current, prf);
        const vault = await Vault.open(saved.bytes, await credentialsFromHash(hash));
        this.open(vault, saved.savedAt);
        this.masterAt = current.masterAt;
      });
      this.quickFailures = 0;
    } catch (e) {
      // 復号できない、またはマスターパスワードが変わっている。データを捨ててマスターパスワードに切り替える
      if (e instanceof VaultError && (e.code === "quick-broken" || e.code === "wrong-password")) {
        await this.dropQuick();
        throw new VaultError("quick-broken");
      }
      throw e;
    } finally {
      prf.fill(0);
    }
  }

  /** 登録を始める。戻り値があれば、利用者の操作を挟んで finishQuick を呼ぶ。 */
  async registerQuick(deviceName: string): Promise<PendingQuick | null> {
    if (!this.vault) throw new VaultError("no-vault");
    const prfSalt = crypto.getRandomValues(new Uint8Array(32));
    const { credentialId, prf } = await createPasskey(prfSalt, `保管庫（${deviceName}）`);
    const pending = { credentialId, prfSalt };
    if (prf) {
      await this.saveQuick(pending, prf);
      return null;
    }
    try {
      await this.finishQuick(pending);
      return null;
    } catch (e) {
      if (e instanceof VaultError && e.code === "quick-cancelled") return pending;
      throw e;
    }
  }

  async finishQuick(pending: PendingQuick): Promise<void> {
    try {
      await this.saveQuick(pending, await evaluatePrf(pending.credentialId, pending.prfSalt));
    } catch (e) {
      if (!(e instanceof VaultError && e.code === "quick-cancelled")) forgetPasskey(pending.credentialId);
      throw e;
    }
  }

  /** 作りかけのパスキーを片付ける。すでに登録が済んだものは消さない。 */
  cancelQuick(pending: PendingQuick): void {
    if (this.quickData && sameBytes(this.quickData.credentialId, pending.credentialId)) return;
    forgetPasskey(pending.credentialId);
  }

  /** クイック解錠を解除する。保管庫とマスターパスワードには影響しない。 */
  async dropQuick(): Promise<void> {
    const old = this.quickData;
    this.setQuick(null);
    await store.deleteQuick();
    if (old) forgetPasskey(old.credentialId);
  }

  private async saveQuick(passkey: PendingQuick, prf: Uint8Array<ArrayBuffer>): Promise<void> {
    if (!this.vault) {
      prf.fill(0);
      forgetPasskey(passkey.credentialId);
      throw new VaultError("no-vault"); // 認証の間に自動ロックした
    }
    const old = this.quickData;
    const data = await wrapCredentials(this.vault.copyPasswordHash(), prf, passkey);
    // 登録し直しても、マスターパスワードを入力した日時は進めない
    await this.storeQuick({ ...data, masterAt: this.masterAt });
    if (old) forgetPasskey(old.credentialId);
  }

  private async storeQuick(data: QuickUnlockData): Promise<void> {
    await store.saveQuick(data);
    this.setQuick(data);
  }

  private setQuick(data: QuickUnlockData | null): void {
    this.quickData = data;
    this.set({ quick: data && { createdAt: data.createdAt, masterAt: data.masterAt } });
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
      this.start(incoming, savedAt);
      old?.dispose();
      this.masterAt = Date.now();
      // 包んであるのは前の保管庫の資格情報なので、登録し直してもらう
      if (this.quickData) await this.dropQuick();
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
    const quick = this.quickData;
    await store.clear();
    this.setQuick(null);
    if (quick) forgetPasskey(quick.credentialId);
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

  /** 保存済みの保管庫を開く。鍵導出が標準より弱ければ、引き上げて保存し直す。 */
  private open(vault: Vault, savedAt: number): void {
    const { upgraded } = vault.adopt();
    this.start(vault, savedAt);
    if (upgraded) {
      this.dirty = true;
      this.persist();
    }
  }

  private start(vault: Vault, savedAt: number): void {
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

function sameBytes(a: ArrayBuffer, b: ArrayBuffer): boolean {
  const [x, y] = [new Uint8Array(a), new Uint8Array(b)];
  return x.length === y.length && x.every((v, i) => v === y[i]);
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
