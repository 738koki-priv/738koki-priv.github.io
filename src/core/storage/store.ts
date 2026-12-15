/**
 * IndexedDB への保存。ここに置いてよいのは、暗号化済みの保管庫、クイック解錠用データ、機密でない設定だけ（仕様8節）。
 */
import { VaultError } from "../errors";
import type { QuickUnlockData } from "../unlock/quick-unlock";

export interface StoredVault {
  bytes: ArrayBuffer;
  savedAt: number;
}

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
  theme: "system" | "light" | "dark";
  sort: "name" | "modified";
}

export const DEFAULT_SETTINGS: Settings = {
  idleMinutes: 5,
  backgroundMinutes: 1,
  clipboardSeconds: 30,
  masterEveryDays: 30,
  quickPromptClosed: false,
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
  loadVault: () => run<StoredVault | undefined>("readonly", (s) => s.get("vault")),
  saveVault: (v: StoredVault) => run("readwrite", (s) => s.put(v, "vault")),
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
