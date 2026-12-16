/**
 * パスキー（WebAuthn）の PRF 拡張から鍵素材を得る。（セキュリティレビュー対象）
 * 標準 API を呼ぶだけで、保存や暗号化はしない。
 */
import { VaultError } from "../errors";

const RP_NAME = "保管庫";
const TIMEOUT_MS = 60_000;
/** ES256, RS256。署名は使わないが、Windows Hello との互換のため両方を挙げる */
const ALGORITHMS = [-7, -257];

export interface NewPasskey {
  credentialId: ArrayBuffer;
  /** 作成と同時に PRF 出力が返る環境だけで入る。なければ evaluatePrf を続けて呼ぶ */
  prf: Uint8Array<ArrayBuffer> | null;
}

const random = (length: number) => crypto.getRandomValues(new Uint8Array(length));

/** この端末で使える見込みがあるか。確実な判定は登録時の prf.enabled で行う。 */
export async function isPasskeyLikelySupported(): Promise<boolean> {
  try {
    if (typeof PublicKeyCredential === "undefined") return false;
    if (!(await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable())) return false;
    const { getClientCapabilities } = PublicKeyCredential as unknown as {
      getClientCapabilities?: () => Promise<Record<string, boolean>>;
    };
    if (!getClientCapabilities) return true;
    const capabilities = await getClientCapabilities.call(PublicKeyCredential);
    return capabilities["extension:prf"] !== false;
  } catch {
    return false;
  }
}

export async function createPasskey(
  prfSalt: Uint8Array<ArrayBuffer>,
  displayName: string,
): Promise<NewPasskey> {
  const credential = await ask(() =>
    navigator.credentials.create({
      publicKey: {
        rp: { name: RP_NAME }, // RP ID は既定（配信元のホスト名）
        user: { id: random(32), name: displayName, displayName },
        challenge: random(32),
        pubKeyCredParams: ALGORITHMS.map((alg) => ({ type: "public-key" as const, alg })),
        authenticatorSelection: {
          authenticatorAttachment: "platform",
          residentKey: "required",
          userVerification: "required",
        },
        attestation: "none",
        timeout: TIMEOUT_MS,
        extensions: { prf: { eval: { first: prfSalt } } },
      },
    }),
  );
  const { prf } = credential.getClientExtensionResults();
  const output = toBytes(prf?.results?.first);
  if (!prf?.enabled && !output) {
    forgetPasskey(credential.rawId);
    throw new VaultError("quick-unsupported");
  }
  return { credentialId: credential.rawId, prf: output };
}

/** 本人確認（生体認証または PIN）を求め、PRF 出力（32バイト）を得る。 */
export async function evaluatePrf(
  credentialId: ArrayBuffer,
  prfSalt: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  const credential = await ask(() =>
    navigator.credentials.get({
      publicKey: {
        challenge: random(32),
        // この端末の中のパスキーだけを使う。指定しないと、スマホで読み取る QR コードを出すブラウザがある
        allowCredentials: [{ type: "public-key", id: credentialId, transports: ["internal"] }],
        userVerification: "required",
        timeout: TIMEOUT_MS,
        extensions: { prf: { eval: { first: prfSalt } } },
      },
    }),
  );
  const output = toBytes(credential.getClientExtensionResults().prf?.results?.first);
  if (!output) throw new VaultError("quick-unsupported");
  return output;
}

/** 使わなくなったパスキーを端末側の一覧からも消すよう伝える。対応していない環境では何もしない。 */
export function forgetPasskey(credentialId: ArrayBuffer): void {
  try {
    const api = PublicKeyCredential as unknown as {
      signalUnknownCredential?: (o: { rpId: string; credentialId: string }) => Promise<void>;
    };
    const id = new Uint8Array(credentialId).reduce((s, b) => s + String.fromCharCode(b), "");
    const base64url = btoa(id).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    void api.signalUnknownCredential?.({ rpId: location.hostname, credentialId: base64url }).catch(() => {});
  } catch {
    // 残っても、包んだ資格情報がなければ何も開けない
  }
}

/** 取り消し・時間切れ・該当なしは、WebAuthn の仕様上どれも区別できない。 */
async function ask(call: () => Promise<Credential | null>): Promise<PublicKeyCredential> {
  let credential: Credential | null;
  try {
    credential = await call();
  } catch (e) {
    const name = e instanceof DOMException ? e.name : "";
    throw new VaultError(name === "NotSupportedError" ? "quick-unsupported" : "quick-cancelled");
  }
  if (!(credential instanceof PublicKeyCredential)) throw new VaultError("quick-cancelled");
  return credential;
}

function toBytes(source: BufferSource | undefined): Uint8Array<ArrayBuffer> | null {
  if (!source) return null;
  const view = ArrayBuffer.isView(source)
    ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength)
    : new Uint8Array(source);
  return view.byteLength === 32 ? new Uint8Array(view) : null;
}
