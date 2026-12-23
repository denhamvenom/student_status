import { createHash } from "node:crypto";
import { decodeJwt } from "jose";

// An in-memory stand-in for Google Drive v3 and the service-account token endpoint, installed as `fetch` in tests (system edge: the network).
// It is deliberately strict: only GET with the issued bearer token, only files.get with the pinned fields or a ranged alt=media, always
// with supportsAllDrives=true. An item the account cannot read answers 404, as Drive does. All values are fake; nothing talks to a network.

export const FAKE_DRIVE = {
  driveId: "0AFakeSharedDrive_PVA",
  testFolderId: "folderTestMedia0001",
  email: "drive-reader@synthetic.invalid",
  cloudUrl: "https://synthetic-deployment.convex.cloud",
  folderType: "application/vnd.google-apps.folder",
  token: "fake-drive-access-token",
} as const;

const FIELDS = "id,name,mimeType,size,md5Checksum,driveId,parents,trashed";

export type FakeDriveItem = {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  driveId: string | null;
  trashed: boolean;
  /** False: this service account cannot see it. */
  readable: boolean;
  /** Absent for folders, Google Docs and shortcuts, which have no size or checksum. */
  content?: Uint8Array;
};
export type FakeDriveRequest = {
  kind: "token" | "metadata" | "media" | "other";
  method: string;
  id: string;
  query: Record<string, string>;
  authorization: string | null;
  range: string | null;
  redirect: string | undefined;
};
type Injection = { when: (request: FakeDriveRequest) => boolean; respond: () => Response | Promise<Response>; times: number };
type LateInjection = { when: (request: FakeDriveRequest) => boolean; respond: (original: Response) => Response | Promise<Response>; times: number };

export const driveError = (status: number, reason: string) =>
  new Response(JSON.stringify({ error: { code: status, errors: [{ reason, message: "fake" }] } }), { status, headers: { "content-type": "application/json" } });
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

export class FakeDrive {
  readonly items = new Map<string, FakeDriveItem>();
  readonly log: FakeDriveRequest[] = [];
  /** The claims of each token request. */
  readonly tokenRequests: Array<{ iss: unknown; scope: unknown; aud: unknown }> = [];
  private injections: Injection[] = [];
  private lateInjections: LateInjection[] = [];

  addFolder(id: string, parent: string, extra: Partial<FakeDriveItem> = {}) {
    return this.add({ id, name: `folder ${id}`, mimeType: FAKE_DRIVE.folderType, parents: [parent], driveId: FAKE_DRIVE.driveId, trashed: false, readable: true, ...extra });
  }
  addFile(id: string, parent: string, content: Uint8Array | undefined, extra: Partial<FakeDriveItem> = {}) {
    return this.add({ id, name: `file ${id}.jpg`, mimeType: "image/jpeg", parents: [parent], driveId: FAKE_DRIVE.driveId, trashed: false, readable: true, content, ...extra });
  }
  private add(item: FakeDriveItem): FakeDriveItem { this.items.set(item.id, item); return item; }
  update(id: string, change: Partial<FakeDriveItem>) {
    const item = this.items.get(id);
    if (!item) throw new Error("no such fake item");
    Object.assign(item, change);
  }

  /** Makes the next `times` matching requests answer with `respond` (or throw, if `respond` throws). */
  inject(when: (request: FakeDriveRequest) => boolean, respond: () => Response | Promise<Response>, times = 1) { this.injections.push({ when, respond, times }); }
  /** Answers normally, then replaces the answer with `respond(original)`. */
  injectAfter(when: (request: FakeDriveRequest) => boolean, respond: (original: Response) => Response | Promise<Response>, times = 1) { this.lateInjections.push({ when, respond, times }); }
  requests(kind: FakeDriveRequest["kind"]) { return this.log.filter(request => request.kind === kind); }

  fetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    const headers = new Headers(init.headers);
    const method = (init.method ?? "GET").toUpperCase();
    const isToken = url.href === "https://oauth2.googleapis.com/token";
    const file = url.origin === "https://www.googleapis.com" ? /^\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname) : null;
    const request: FakeDriveRequest = {
      kind: isToken ? "token" : !file ? "other" : url.searchParams.get("alt") === "media" ? "media" : "metadata",
      method, id: file ? decodeURIComponent(file[1]) : "", query: Object.fromEntries(url.searchParams),
      authorization: headers.get("authorization"), range: headers.get("range"), redirect: init.redirect,
    };
    this.log.push(request);
    const injected = this.injections.find(item => item.times > 0 && item.when(request));
    if (injected) { injected.times--; return injected.respond(); }
    const response = isToken ? this.issueToken(method, init.body) : this.answer(request);
    const late = this.lateInjections.find(item => item.times > 0 && item.when(request));
    if (!late) return response;
    late.times--;
    return late.respond(response);
  };

  private issueToken(method: string, body: RequestInit["body"]): Response {
    const form = new URLSearchParams(String(body));
    if (method !== "POST" || form.get("grant_type") !== "urn:ietf:params:oauth:grant-type:jwt-bearer") return driveError(400, "invalid_grant");
    const claims = decodeJwt(form.get("assertion") ?? "");
    this.tokenRequests.push({ iss: claims.iss, scope: claims.scope, aud: claims.aud });
    return json({ access_token: FAKE_DRIVE.token });
  }

  private answer(request: FakeDriveRequest): Response {
    if (request.kind === "other") return driveError(404, "notFound");
    if (request.method !== "GET") return driveError(405, "methodNotAllowed");
    if (request.authorization !== `Bearer ${FAKE_DRIVE.token}`) return driveError(401, "authError");
    const expected: Record<string, string> = request.kind === "media" ? { alt: "media", supportsAllDrives: "true" } : { supportsAllDrives: "true", fields: FIELDS };
    const names = Object.keys(request.query);
    if (names.length !== Object.keys(expected).length || names.some(name => request.query[name] !== expected[name])) return driveError(400, "invalidParameter");
    const item = this.items.get(request.id);
    if (!item || !item.readable) return driveError(404, "notFound");
    if (request.kind === "metadata") {
      const { content } = item;
      return json({
        id: item.id, name: item.name, mimeType: item.mimeType, parents: item.parents, trashed: item.trashed,
        ...(item.driveId === null ? {} : { driveId: item.driveId }),
        ...(content ? { size: String(content.length), md5Checksum: createHash("md5").update(content).digest("hex") } : {}),
      });
    }
    const content = item.content;
    const range = /^bytes=(\d+)-(\d+)$/.exec(request.range ?? "");
    if (!content || !range) return driveError(400, "badRange");
    const start = Number(range[1]), end = Math.min(Number(range[2]), content.length - 1);
    if (start > end) return driveError(416, "requestedRangeNotSatisfiable");
    return new Response(content.slice(start, end + 1), { status: 206, headers: { "content-range": `bytes ${start}-${end}/${content.length}` } });
  }
}
