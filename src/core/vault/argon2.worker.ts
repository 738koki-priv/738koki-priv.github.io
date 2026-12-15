import { argon2Hash, type Argon2Request } from "./argon2-hash";

const scope = globalThis as unknown as {
  onmessage: ((e: MessageEvent<Argon2Request>) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};

scope.onmessage = async (e) => {
  try {
    const hash = await argon2Hash(e.data);
    scope.postMessage({ ok: true, hash }, [hash.buffer]);
  } catch {
    scope.postMessage({ ok: false });
  } finally {
    e.data.password.fill(0);
  }
};
