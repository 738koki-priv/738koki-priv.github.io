/** Drive API の模型。使っている範囲だけを、実物と同じ URL・応答で再現する。 */
interface FakeFile {
  id: string;
  name: string;
  revision: number;
  modified: number;
  trashed: boolean;
  appProperties: Record<string, string>;
  bytes: Uint8Array;
  parents?: string[];
}
interface FakeFolder {
  id: string;
  name: string;
  mimeType: string;
  trashed: boolean;
  appProperties: Record<string, string>;
}
interface Reply {
  status: number;
  body: Uint8Array | string;
}

export class FakeDrive {
  files = new Map<string, FakeFile>();
  /** フォルダ。files とは別に持つ */
  folders = new Map<string, FakeFolder>();
  /** about が返すアカウント。null なら失敗させる。問い合わせは log に残さず、回数だけを数える */
  account: string | null = "me@example.com";
  abouts = 0;
  /** 有効なトークン。ほかは 401 になる */
  tokens = new Set(["token-1"]);
  log: string[] = [];
  /** 次の n 回の応答を失敗させる */
  failures: number[] = [];
  /** 応答の直前に割り込む。別の端末の動きを差し込むために使う */
  before: ((method: string, path: string) => void | Promise<void>) | null = null;
  private clock = 1;

  put(bytes: Uint8Array, id = `file-${this.files.size + 1}`): string {
    const old = this.files.get(id);
    this.files.set(id, {
      id,
      name: "vault.kdbx",
      trashed: false,
      appProperties: { vaultApp: "1" },
      ...old,
      bytes,
      revision: (old?.revision ?? 0) + 1,
      modified: 1_700_000_000_000 + this.clock++ * 1000,
    });
    return id;
  }

  async handle(method: string, href: string, auth: string | null, body: Uint8Array): Promise<Reply> {
    const url = new URL(href);
    const upload = url.pathname.startsWith("/upload/");
    const id = /\/files\/([^/]+)$/.exec(url.pathname)?.[1];
    if (url.pathname === "/drive/v3/about") {
      this.abouts++;
      const ok = this.account && this.tokens.has(auth?.replace("Bearer ", "") ?? "");
      return ok ? json({ user: { emailAddress: this.account } }) : { status: 403, body: "{}" };
    }
    this.log.push(`${method} ${upload ? "upload" : url.searchParams.get("alt") ? "media" : "meta"}`);
    await this.before?.(method, url.pathname);
    const failure = this.failures.shift();
    if (failure === 0) throw new TypeError("network");
    if (failure) return { status: failure, body: "{}" };
    if (!this.tokens.has(auth?.replace("Bearer ", "") ?? "")) return { status: 401, body: "{}" };

    if (!id && method === "GET") {
      const q = url.searchParams.get("q");
      if (q === "appProperties has { key='vaultApp' and value='folder' } and trashed=false") {
        const found = [...this.folders.values()].filter(
          (f) => !f.trashed && f.appProperties["vaultApp"] === "folder",
        );
        return json({ files: found.map((f) => ({ id: f.id })) });
      }
      if (q !== "appProperties has { key='vaultApp' and value='1' } and trashed=false")
        return { status: 400, body: q ?? "" };
      const list = [...this.files.values()].filter((f) => !f.trashed && f.appProperties["vaultApp"] === "1");
      return json({ files: list.sort((a, b) => b.modified - a.modified).map(meta) });
    }
    if (!id && method === "POST" && upload) {
      const { metadata, media } = parseMultipart(body);
      const parents = (metadata as { parents?: string[] }).parents ?? [];
      if (!parents.every((p) => this.folders.get(p)?.trashed === false)) return { status: 404, body: "{}" };
      const created = this.put(media);
      Object.assign(this.files.get(created)!, metadata);
      return json(meta(this.files.get(created)!));
    }
    if (!id && method === "POST") {
      const given = JSON.parse(Buffer.from(body).toString("utf8")) as Omit<FakeFolder, "id" | "trashed">;
      const created = { ...given, id: `folder-${this.folders.size + 1}`, trashed: false };
      this.folders.set(created.id, created);
      return json({ id: created.id });
    }
    const file = id && this.files.get(id);
    if (!file) return { status: 404, body: "{}" };
    if (method === "PATCH" && upload) {
      this.put(body, file.id);
      return json(meta(this.files.get(file.id)!));
    }
    return url.searchParams.get("alt") === "media" ? { status: 200, body: file.bytes } : json(meta(file));
  }

  /** fetch の代わりに使う。 */
  fetch = async (url: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const body = init.body ? new Uint8Array(await new Response(init.body).arrayBuffer()) : new Uint8Array();
    const auth = new Headers(init.headers).get("Authorization");
    const reply = await this.handle(init.method ?? "GET", String(url), auth, body);
    return new Response(reply.body as BodyInit, { status: reply.status });
  };
}

const json = (value: unknown): Reply => ({ status: 200, body: JSON.stringify(value) });
const meta = (f: FakeFile) => ({
  id: f.id,
  name: f.name,
  headRevisionId: `rev-${f.revision}`,
  modifiedTime: new Date(f.modified).toISOString(),
  size: String(f.bytes.length),
  trashed: f.trashed,
});

function parseMultipart(body: Uint8Array): { metadata: object; media: Uint8Array } {
  const raw = Buffer.from(body).toString("latin1");
  const boundary = raw.slice(0, raw.indexOf("\r\n"));
  const [, first, second] = raw.split(boundary);
  const content = (part: string) => part.slice(part.indexOf("\r\n\r\n") + 4, -2);
  return {
    metadata: JSON.parse(Buffer.from(content(first!), "latin1").toString("utf8")) as object,
    media: new Uint8Array(Buffer.from(content(second!), "latin1")),
  };
}
