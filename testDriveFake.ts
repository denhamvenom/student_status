import { createHash } from "node:crypto";
import { decodeJwt } from "jose";

// An in-memory stand-in for Google Drive v3 and the service-account token endpoint, installed as `fetch` in tests (system edge: the network).
// It is deliberately strict: only GET with the issued bearer token, only the calls and exact pinned `fields` the app is allowed to use, always
// with supportsAllDrives=true. An item the account cannot read answers 404, as Drive does. All values are fake; nothing talks to a network.
//
// `member` is whether the account belongs to the Shared Drive. False (the dev account) answers as the real one did in the S8 test of December 14,
// 2026 (IMPLEMENTATION.md 6.2): every form with `driveId` is 403 teamDriveMembershipRequired, `'<id>' in ancestors` is 400, listing by parent and
// the account's own changes feed work, and a change to something it cannot read leaves no trace in that feed.

export const FAKE_DRIVE = {
  driveId: "0AFakeSharedDrive_PVA",
  testFolderId: "folderTestMedia0001",
  email: "drive-reader@synthetic.invalid",
  cloudUrl: "https://synthetic-deployment.convex.cloud",
  folderType: "application/vnd.google-apps.folder",
  token: "fake-drive-access-token",
} as const;

const FIELDS = "id,name,mimeType,size,md5Checksum,driveId,parents,trashed";
/** IMPLEMENTATION.md 6.5 (A-Md), written out by hand so a change in drive.ts cannot move it. */
const ITEM = "id,driveId,name,mimeType,size,md5Checksum,modifiedTime,trashed,parents,hasThumbnail,thumbnailLink,imageMediaMetadata(width,height),videoMediaMetadata(width,height,durationMillis)";
export const PINNED_FIELDS = {
  item: ITEM, list: `nextPageToken,files(${ITEM})`, changes: `nextPageToken,newStartPageToken,changes(fileId,removed,file(${ITEM}))`, startToken: "startPageToken",
} as const;
const PICTURES = "https://lh3.googleusercontent.com/fake/";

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
  modifiedTime?: string;
  /** What Google's preview of it is. Absent: Drive has no preview (yet). */
  thumb?: Uint8Array;
  width?: number; height?: number; durationMs?: number;
  /** Laid over the answer of a call that names the index fields: values that make no sense, or fields nobody asked for. */
  raw?: Record<string, unknown>;
};
export type FakeDriveRequest = {
  kind: "token" | "metadata" | "media" | "list" | "changes" | "startToken" | "thumbnail" | "other";
  host: string;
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
  /** Whether the account is a member of the Shared Drive (prod) or not (dev). */
  member = false;
  /** Items to a page of a listing or of the changes feed, whatever page size is asked for, so paging can be tested with a few files. */
  pageLimit = 100;
  /** Change numbers below this are too old to go on from: Drive refuses the page token. */
  oldestChange = 0;
  /** Everything that happened, oldest first. An entry is what the feed says, which is only ever a hint. */
  readonly changes: unknown[] = [];
  private injections: Injection[] = [];
  private lateInjections: LateInjection[] = [];

  constructor() {
    // The top of the Shared Drive is a folder whose id is the drive's own. Only a member can look at it.
    this.add({ id: FAKE_DRIVE.driveId, name: "Drive", mimeType: FAKE_DRIVE.folderType, parents: [], driveId: FAKE_DRIVE.driveId, trashed: false, readable: true });
  }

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
  /** Changes an item the way a person in Drive would: the feed says so, unless this account could not read it before or after. */
  edit(id: string, change: Partial<FakeDriveItem>) {
    const before = this.items.get(id)?.readable;
    this.update(id, change);
    if (before || this.items.get(id)?.readable) this.changes.push({ fileId: id, removed: false });
  }
  /** The item and everything in it. */
  tree(id: string): string[] { return [id, ...[...this.items.values()].filter(item => item.parents.includes(id)).flatMap(item => this.tree(item.id))]; }

  /** Makes the next `times` matching requests answer with `respond` (or throw, if `respond` throws). */
  inject(when: (request: FakeDriveRequest) => boolean, respond: () => Response | Promise<Response>, times = 1) { this.injections.push({ when, respond, times }); }
  /** Whatever was planned with `inject` and has not happened yet will not. */
  calm() { this.injections = []; }
  /** Answers normally, then replaces the answer with `respond(original)`. */
  injectAfter(when: (request: FakeDriveRequest) => boolean, respond: (original: Response) => Response | Promise<Response>, times = 1) { this.lateInjections.push({ when, respond, times }); }
  requests(kind: FakeDriveRequest["kind"]) { return this.log.filter(request => request.kind === kind); }

  fetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    const headers = new Headers(init.headers);
    const method = (init.method ?? "GET").toUpperCase();
    const isToken = url.href === "https://oauth2.googleapis.com/token";
    const isApi = url.origin === "https://www.googleapis.com";
    const file = isApi ? /^\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname) : null;
    const collection = isApi ? ({ "/drive/v3/files": "list", "/drive/v3/changes": "changes", "/drive/v3/changes/startPageToken": "startToken" } as const)[url.pathname] : undefined;
    const isPicture = url.href.startsWith(PICTURES);
    const request: FakeDriveRequest = {
      kind: isToken ? "token" : file ? (url.searchParams.get("alt") === "media" ? "media" : "metadata") : collection ?? (isPicture ? "thumbnail" : "other"),
      host: url.host, method, id: file ? decodeURIComponent(file[1]) : isPicture ? url.href.slice(PICTURES.length) : "", query: Object.fromEntries(url.searchParams),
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
    if (request.kind === "thumbnail") return this.picture(request.id);
    const { query } = request;
    if ("driveId" in query && !this.member) return driveError(403, "teamDriveMembershipRequired");
    if (request.kind === "startToken") return this.exactly(query, { fields: PINNED_FIELDS.startToken, ...this.driveForm() }) ? json({ startPageToken: this.tokenAt(this.changes.length) }) : driveError(400, "invalidParameter");
    if (request.kind === "changes") return this.feed(query);
    if (request.kind === "list") return this.list(query);
    const wantsItem = request.kind === "metadata" && query.fields === PINNED_FIELDS.item;
    if (!this.exactly(query, request.kind === "media" ? { alt: "media" } : { fields: wantsItem ? PINNED_FIELDS.item : FIELDS })) return driveError(400, "invalidParameter");
    const item = this.visible(request.id);
    if (!item) return driveError(404, "notFound");
    if (wantsItem) return json(this.describe(item));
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

  /** Exactly these parameters and supportsAllDrives=true, nothing more and nothing less. */
  private exactly(query: Record<string, string>, expected: Record<string, string>): boolean {
    const wanted: Record<string, string> = { supportsAllDrives: "true", ...expected };
    const names = Object.keys(query);
    return names.length === Object.keys(wanted).length && names.every(name => query[name] === wanted[name]);
  }
  /** A member asks for the drive by its id. The dev account may not. */
  private driveForm(): Record<string, string> { return this.member ? { driveId: FAKE_DRIVE.driveId } : {}; }
  private visible(id: string): FakeDriveItem | null {
    const item = this.items.get(id);
    return item?.readable && (this.member || id !== FAKE_DRIVE.driveId) ? item : null;
  }
  private tokenAt(change: number) { return `change-${change}`; }

  private describe(item: FakeDriveItem): Record<string, unknown> {
    const { content, thumb, width, height, durationMs } = item;
    const isVideo = item.mimeType.startsWith("video/");
    return {
      id: item.id, name: item.name, mimeType: item.mimeType, parents: item.parents, trashed: item.trashed, modifiedTime: item.modifiedTime ?? "2026-12-01T12:00:00.000Z",
      ...(item.driveId === null ? {} : { driveId: item.driveId }),
      ...(content ? { size: String(content.length), md5Checksum: createHash("md5").update(content).digest("hex") } : {}),
      hasThumbnail: thumb !== undefined, ...(thumb ? { thumbnailLink: `${PICTURES}${item.id}=s220` } : {}),
      ...(width && height ? { [isVideo ? "videoMediaMetadata" : "imageMediaMetadata"]: { width, height, ...(isVideo && durationMs ? { durationMillis: String(durationMs) } : {}) } } : {}),
      ...item.raw,
    };
  }

  private list({ pageToken, ...query }: Record<string, string>): Response {
    if (query.q?.includes("in ancestors")) return driveError(400, "invalid");
    const parent = /^'([A-Za-z0-9_-]+)' in parents$/.exec(query.q ?? "")?.[1];
    if (!parent || !this.exactly(query, { q: query.q, fields: PINNED_FIELDS.list, pageSize: "100", includeItemsFromAllDrives: "true", ...(this.member ? { corpora: "drive" } : {}), ...this.driveForm() })) return driveError(400, "invalidParameter");
    if (!this.visible(parent)) return driveError(404, "notFound");
    const from = pageToken === undefined ? 0 : /^list-\d+$/.test(pageToken) ? Number(pageToken.slice(5)) : -1;
    if (from < 0) return driveError(400, "invalid");
    const found = [...this.items.values()].filter(item => item.readable && item.parents.includes(parent));
    const to = from + this.pageLimit;
    return json({ files: found.slice(from, to).map(item => this.describe(item)), ...(to < found.length ? { nextPageToken: `list-${to}` } : {}) });
  }

  private feed({ pageToken, ...query }: Record<string, string>): Response {
    if (!this.exactly(query, { fields: PINNED_FIELDS.changes, pageSize: "100", includeItemsFromAllDrives: "true", ...this.driveForm() })) return driveError(400, "invalidParameter");
    const from = /^change-\d+$/.test(pageToken ?? "") ? Number(pageToken.slice(7)) : -1;
    if (from < this.oldestChange) return driveError(400, "invalid");
    const to = Math.min(from + this.pageLimit, this.changes.length);
    return json({ changes: this.changes.slice(from, to), ...(to < this.changes.length ? { nextPageToken: this.tokenAt(to) } : { newStartPageToken: this.tokenAt(to) }) });
  }

  private picture(address: string): Response {
    const [id, size] = address.split("=");
    const thumb = this.visible(id)?.thumb;
    if (!thumb) return driveError(404, "notFound");
    if (size !== "s400") return driveError(400, "invalidParameter");
    return new Response(Uint8Array.from(thumb), { status: 200, headers: { "content-type": "image/jpeg" } });
  }
}
