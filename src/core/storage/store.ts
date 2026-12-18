/**
 * IndexedDB への保存。ここに置いてよいのは、暗号化済みの保管庫、クイック解錠用データ、機密でない設定だけ（仕様8節）。
 */
import { VaultError } from "../errors";
import { DEFAULT_GENERATOR, type GeneratorOptions } from "../generator/generator";
import type { QuickUnlockData } from "../unlock/quick-unlock";

export interface StoredVault {
  bytes: ArrayBuffer;
  savedAt: number;
  /** 保存するたびに増える番号。どこまで同期したかを見分ける */
  rev: number;
}

/** Drive の正本とのつながり。機密の値は含まない。 */
export interface SyncLink {
  fileId: string;
  /** 最後に取り込んだか送った、正本の版 */
  revision: string;
  /** 正本と同じ内容になった時点の StoredVault.rev */
  syncedRev: number;
  syncedAt: number;
  /** 同期できた Google アカウントのメールアドレス。自動の再接続で、どのアカウントかを伝えるために使う */
  account?: string;
}

/**
 * 正本を取り込んだときに、利用者に知らせること。閉じるまで残すので、種類だけを保存する。
 *  recovered: 正本に、この端末の同期済みの内容が欠けていた（古い版に戻された、ほかの端末に上書きされた）。統合して送り直す
 *  old-password: 正本が、やめたマスターパスワードのものに戻されていた。取り込まずに、この端末の内容で送り直す
 *  replaced: 正本が、ほかの端末の「この端末の保管庫を使う」で置き換えられた。写しを取って、その内容にした
 */
export type AbsorbNote = "recovered" | "old-password" | "replaced";

/** 統合の前などに取っておく、暗号化済みの写し */
export interface VaultSnapshot {
  bytes: ArrayBuffer;
  savedAt: number;
  takenAt: number;
}
const SNAPSHOTS_MAX = 5;

export interface Settings {
  /** 無操作ロックまでの分数 */
  idleMinutes: 1 | 5 | 15;
  /** 背面に回ってからロックするまでの分数。0 はすぐ */
  backgroundMinutes: 0 | 1 | 5;
  /** クリップボード消去までの秒数。0 は消去しない */
  clipboardSeconds: 10 | 30 | 60 | 0;
  /** この日数ごとに、クイック解錠の代わりにマスターパスワードの入力を求める */
  masterEveryDays: 7 | 30 | 90;
  /** クイック解錠の案内を「あとで」で閉じた */
  quickPromptClosed: boolean;
  /** ロック中に、Drive へ自動でつなぎ直す */
  autoReconnect: boolean;
  /** パスワード生成で前回選んだ条件 */
  generator: GeneratorOptions;
  theme: "system" | "light" | "dark";
  sort: "name" | "modified";
}

export const DEFAULT_SETTINGS: Settings = {
  idleMinutes: 5,
  backgroundMinutes: 1,
  clipboardSeconds: 30,
  masterEveryDays: 30,
  quickPromptClosed: false,
  autoReconnect: true,
  generator: DEFAULT_GENERATOR,
  theme: "system",
  sort: "name",
};

const STORE = "kv";
let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("vault", 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => {
      const db = req.result;
      const reset = () => (opening = null);
      db.onclose = reset;
      db.onversionchange = () => {
        db.close();
        reset();
      };
      resolve(db);
    };
    req.onerror = req.onblocked = () => {
      opening = null;
      reject(new VaultError("storage"));
    };
  });
  return opening;
}

async function run<T>(mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    // strict: ディスクに書き終わってから完了とみなす
    const tx = db.transaction(STORE, mode, { durability: "strict" });
    const req = op(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = tx.onabort = () => reject(new VaultError("storage"));
  });
}

export const store = {
  async loadVault(): Promise<StoredVault | undefined> {
    const saved = await run<StoredVault | undefined>("readonly", (s) => s.get("vault"));
    return saved && { ...saved, rev: saved.rev ?? 0 };
  },
  /** 保管庫、つながり、同期の知らせを、どれかだけ書かれることのないように1回で書き込む。null は消し、省くと触れない。 */
  saveVault: (v: StoredVault, link?: SyncLink | null, note?: AbsorbNote | null) =>
    run("readwrite", (s) => {
      if (note) s.put(note, "notice");
      else if (note === null) s.delete("notice");
      if (link) s.put(link, "sync");
      else if (link === null) s.delete("sync");
      return s.put(v, "vault");
    }),
  loadLink: () => run<SyncLink | undefined>("readonly", (s) => s.get("sync")),
  async saveLink(v: SyncLink | null): Promise<void> {
    if (v) await run("readwrite", (s) => s.put(v, "sync"));
    else await run("readwrite", (s) => s.delete("sync"));
  },
  /** いまの保管庫を写しておく。古いものから消し、直近の5つを残す。 */
  async takeSnapshot(): Promise<void> {
    const [vault, list] = await Promise.all([this.loadVault(), this.loadSnapshots()]);
    // 取り込みに続けて失敗したときに、同じ写しで、前の写しを押し出さない
    if (!vault || list[0]?.savedAt === vault.savedAt) return;
    const next = [{ bytes: vault.bytes, savedAt: vault.savedAt, takenAt: Date.now() }, ...list];
    await run("readwrite", (s) => s.put(next.slice(0, SNAPSHOTS_MAX), "snapshots"));
  },
  loadSnapshots: async () =>
    (await run<VaultSnapshot[] | undefined>("readonly", (s) => s.get("snapshots"))) ?? [],
  loadNotice: () => run<AbsorbNote | undefined>("readonly", (s) => s.get("notice")),
  async saveNotice(v: AbsorbNote | null): Promise<void> {
    if (v) await run("readwrite", (s) => s.put(v, "notice"));
    else await run("readwrite", (s) => s.delete("notice"));
  },
  /** 自動の再接続を止めているか。トークンを受け取れたら外す */
  loadReconnectHalted: async () =>
    (await run<boolean | undefined>("readonly", (s) => s.get("reconnect-halted"))) ?? false,
  saveReconnectHalted: (v: boolean) => run("readwrite", (s) => s.put(v, "reconnect-halted")),
  loadQuick: () => run<QuickUnlockData | undefined>("readonly", (s) => s.get("quick-unlock")),
  saveQuick: (v: QuickUnlockData) => run("readwrite", (s) => s.put(v, "quick-unlock")),
  deleteQuick: () => run("readwrite", (s) => s.delete("quick-unlock")),
  async loadSettings(): Promise<Settings> {
    const saved = await run<Partial<Settings> | undefined>("readonly", (s) => s.get("settings"));
    return { ...DEFAULT_SETTINGS, ...saved };
  },
  saveSettings: (v: Settings) => run("readwrite", (s) => s.put(v, "settings")),
  clear: () => run("readwrite", (s) => s.clear()),
};
