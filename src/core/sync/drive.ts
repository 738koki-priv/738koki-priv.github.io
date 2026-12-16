/** Drive API v3 の薄い包み。扱うのは暗号化済みのバイト列だけ。 */
import { config } from "../../config";
import type { AccessToken } from "./oauth";

const FILES = "https://www.googleapis.com/drive/v3/files";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
const FIELDS = "id,name,headRevisionId,modifiedTime,size,trashed";
const MIME = "application/octet-stream";
const TIMEOUT_MS = 60_000;

/**
 * auth: 再接続が必要 / missing: ファイルがないか見えない / retry: 待てば直る見込み / refused: 待っても直らない
 */
export type DriveErrorCode = "auth" | "missing" | "retry" | "refused";
export class DriveError extends Error {
  constructor(readonly code: DriveErrorCode) {
    super(code);
    this.name = "DriveError";
  }
}

export interface DriveFile {
  id: string;
  name: string;
  /** 内容の版。内容が変わるたびに変わる */
  revision: string;
  modified: number;
  size: number;
}

interface RawFile {
  id: string;
  name: string;
  headRevisionId?: string;
  modifiedTime: string;
  size?: string;
  trashed?: boolean;
}

const toFile = (f: RawFile): DriveFile => ({
  id: f.id,
  name: f.name,
  revision: f.headRevisionId ?? f.modifiedTime,
  modified: Date.parse(f.modifiedTime),
  size: Number(f.size ?? 0),
});

export class DriveClient {
  constructor(private readonly token: () => AccessToken | null) {}

  /** このアプリが作った保管庫を探す。新しい順。 */
  async find(): Promise<DriveFile[]> {
    const q = "appProperties has { key='vaultApp' and value='1' } and trashed=false";
    const params = new URLSearchParams({
      q,
      fields: `files(${FIELDS})`,
      orderBy: "modifiedTime desc",
      pageSize: "50",
    });
    const res = await this.request(`${FILES}?${params}`);
    const { files } = (await res.json()) as { files: RawFile[] };
    return files.map(toFile);
  }

  async stat(id: string): Promise<DriveFile> {
    const res = await this.request(`${FILES}/${encodeURIComponent(id)}?fields=${FIELDS}`);
    const file = (await res.json()) as RawFile;
    if (file.trashed) throw new DriveError("missing");
    return toFile(file);
  }

  async download(id: string): Promise<ArrayBuffer> {
    const res = await this.request(`${FILES}/${encodeURIComponent(id)}?alt=media`);
    try {
      return await res.arrayBuffer();
    } catch {
      throw new DriveError("retry");
    }
  }

  async create(bytes: ArrayBuffer): Promise<DriveFile> {
    const boundary = `vault-${crypto.randomUUID()}`;
    const metadata = JSON.stringify({
      name: config.vaultFileName,
      mimeType: MIME,
      appProperties: { vaultApp: "1" },
    });
    const body = new Blob([
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n`,
      `--${boundary}\r\nContent-Type: ${MIME}\r\n\r\n`,
      bytes,
      `\r\n--${boundary}--`,
    ]);
    const res = await this.request(`${UPLOAD}?uploadType=multipart&fields=${FIELDS}`, {
      method: "POST",
      headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
      body,
    });
    return toFile((await res.json()) as RawFile);
  }

  async update(id: string, bytes: ArrayBuffer): Promise<DriveFile> {
    const res = await this.request(`${UPLOAD}/${encodeURIComponent(id)}?uploadType=media&fields=${FIELDS}`, {
      method: "PATCH",
      headers: { "Content-Type": MIME },
      body: bytes,
    });
    return toFile((await res.json()) as RawFile);
  }

  private async request(url: string, init: RequestInit = {}): Promise<Response> {
    const token = this.token();
    if (!token) throw new DriveError("auth");
    let res: Response;
    try {
      res = await fetch(url, {
        ...init,
        headers: { ...init.headers, Authorization: `Bearer ${token.value}` },
        cache: "no-store",
        credentials: "omit",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new DriveError("retry"); // オフライン、時間切れ
    }
    if (res.ok) return res;
    if (res.status === 401) throw new DriveError("auth");
    if (res.status === 404) throw new DriveError("missing");
    if (res.status === 429 || res.status >= 500) throw new DriveError("retry");
    if (
      res.status === 403 &&
      /rateLimitExceeded|userRateLimitExceeded/i.test(await res.text().catch(() => ""))
    ) {
      throw new DriveError("retry");
    }
    throw new DriveError("refused");
  }
}
