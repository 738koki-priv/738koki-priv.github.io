import { VaultError } from "../errors";
import { argon2Hash, type Argon2Request } from "./argon2-hash";

/**
 * 鍵導出は 0.3〜1 秒かかるため、ブラウザではワーカーで動かして画面を止めない。
 * 1回ごとにワーカーを終了し、鍵素材と作業メモリ（64 MiB 以上）を残さない。
 */
export async function runArgon2(req: Argon2Request): Promise<Uint8Array> {
  if (typeof Worker === "undefined") return argon2Hash(req);
  const worker = new Worker(new URL("./argon2.worker.ts", import.meta.url), { type: "module" });
  try {
    return await new Promise<Uint8Array>((resolve, reject) => {
      worker.onmessage = (e: MessageEvent<{ ok: boolean; hash?: Uint8Array }>) =>
        e.data.ok && e.data.hash
          ? resolve(e.data.hash)
          : reject(new VaultError("unsupported", "argon2 failed"));
      worker.onerror = () => reject(new VaultError("unsupported", "argon2 worker failed"));
      worker.postMessage(req);
    });
  } finally {
    worker.terminate();
  }
}
