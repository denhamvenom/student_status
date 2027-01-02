/// <reference types="vite/client" />
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import rateLimiter from "@convex-dev/rate-limiter/test";
import { makeFunctionReference, mutationGeneric } from "convex/server";
import { ConvexError, v } from "convex/values";
import { exportPKCS8, generateKeyPair } from "jose";
import type { Id, TableNames } from "./_generated/dataModel";
import schema from "./schema";
import * as mediaAccessModule from "./mediaAccess";
import { api } from "./_generated/api";
import { FAKE_R2_ENV, FakeR2 } from "../testR2Fake";
import { FAKE_DRIVE, FakeDrive } from "../testDriveFake";
import { cameraJpeg, canvasJpeg } from "../testImageBytes";

// IMPLEMENTATION.md 3.5: every public function in convex/mediaAccess.ts and convex/media/**/*.ts must be in MATRIX. Each one is
// called as every role below its minimum and must be refused with an access refusal, and called as its minimum role and must
// work. Later milestones add one line to MATRIX per new function.

const DRIVE_FILE = "fileMatrixPhoto001";

const modules = import.meta.glob("./**/*.ts");
const mediaModules = import.meta.glob(["./media/**/*.ts", "!./media/**/*.test.ts"], { eager: true }) as Record<string, Record<string, unknown>>;

/** Rank of each persona. "signedOut" has no session, "none" is signed in with no grant, "studentEditor" is a Student holding Editor, "admin" is a non-Coach holding Admin. */
const RANK = { signedOut: 0, none: 1, editor: 2, studentEditor: 2, reviewer: 3, admin: 4, coach: 5 } as const;
type Persona = keyof typeof RANK;
type MinPersona = Exclude<Persona, "studentEditor">;
const PERSONAS = Object.keys(RANK) as Persona[];
type Ids = { review: Id<"postReviews">; notice: Id<"mediaNotifications">; target: Id<"appUsers">; student: Id<"students">; session: Id<"uploadSessions">; org: Id<"directoryOrgs">; template: Id<"captionTemplates">; archivedOrg: Id<"directoryOrgs">; archivedTemplate: Id<"captionTemplates">; photo: Id<"mediaAssets">; limited: Id<"appUsers">; video: Id<"mediaAssets">; draft: Id<"posts">; sent: Id<"posts">; reviewers: Id<"posts">; graphic: Id<"graphicTemplates">; archivedGraphic: Id<"graphicTemplates"> };
/** `notBuilt`: the function has its access checks and then refuses everyone in these words (media/schedule.ts). Whoever builds it takes the field out. */
type Entry = { min: MinPersona; args: (ids: Ids) => Record<string, unknown>; notBuilt?: string };
const NOT_BUILT = "Venom Media can’t publish posts yet. For now, post it in Instagram or Facebook yourself, or ask a Coach.";

/** The access refusals a caller can get: viewer() sign-in checks, requireRole and requireMediaRole. Anything else (such as a bad-arguments error) is not a refusal. */
const REFUSALS = [
  "You are not signed in. Sign in to continue.",
  "Your account is waiting for approval or is inactive. Ask a Coach if you need access.",
  "You do not have permission for this action. Ask a Coach if you need access.",
  "You do not have access to this. Ask a Coach.",
];

const page = { paginationOpts: { numItems: 5, cursor: null } };
const layer = { id: 1, name: "Team logo", opacity: 100, hidden: false, locked: false, kind: "logo" as const, version: "white" as const, size: 120, x: 50, y: 90 };
/** Content that may be saved and, with a video, sent. */
const reel = (video: Id<"mediaAssets">, caption: string) => ({ type: "reel", caption, facebookCaption: null, items: [{ assetId: video, variantIds: [] }], tags: [], platforms: ["instagram"], eventId: null, sponsorOrgId: null, plannedAt: null, captionTemplateId: null });
/** Keys are "<module path>:<export name>". Add every new public Media function here with the lowest role allowed to call it. */
const MATRIX: Record<string, Entry> = {
  "mediaAccess:setMediaRoleForAdult": { min: "coach", args: ids => ({ userId: ids.target, role: "editor", expectedRevision: 0, reason: "Matrix check" }) },
  "mediaAccess:setMediaRoleForStudent": { min: "coach", args: ids => ({ studentId: ids.student, role: "editor", expectedRevision: 0, reason: "Matrix check" }) },
  "mediaAccess:listForCoach": { min: "coach", args: () => page },
  "mediaAccess:statusForPeople": { min: "coach", args: ids => ({ userIds: [ids.target], studentIds: [ids.student] }) },
  "media/access:me": { min: "none", args: () => ({}) },
  // Video upload (M4a). The sessions belong to the Editor persona; "own session only" for every persona above it is checked in the describe below.
  "media/uploads:start": { min: "editor", args: () => ({ name: "clip.mp4", mimeType: "video/mp4", bytes: 1000 }) },
  "media/uploads:partUrls": { min: "editor", args: ids => ({ sessionId: ids.session, partNumbers: [1] }) },
  "media/uploads:recordPart": { min: "editor", args: ids => ({ sessionId: ids.session, partNumber: 1, etag: '"abc123"' }) },
  "media/uploads:complete": { min: "editor", args: ids => ({ sessionId: ids.session }) },
  "media/uploads:abort": { min: "editor", args: ids => ({ sessionId: ids.session }) },
  // The team Drive library (M5). The Drive file and the photo's row are seeded below; ownership is checked in convex/media/library.test.ts.
  "media/library:snapshot": { min: "editor", args: () => ({ driveFileId: DRIVE_FILE }) },
  "media/library:uploadVariant": { min: "editor", args: ids => ({ assetId: ids.photo, target: "ig_feed", image: Uint8Array.from(canvasJpeg(1080, 1350)).buffer }) },
  "media/library:myAssets": { min: "editor", args: () => page },
  // Each person's saved-picture limits. `limited` has working access; who is listed and refused as a target is in convex/media/pictureLimits.test.ts.
  "media/library:pictureLimits": { min: "admin", args: () => page },
  "media/library:setPictureLimits": { min: "admin", args: ids => ({ userId: ids.limited, picturesPerHour: 5, megabytesPerDay: null, expectedRevision: 0 }) },
  // The index of the Drive folder (M5a). What they return and refuse beyond the role is in convex/media/driveLibrary.test.ts.
  "media/library:browseIndex": { min: "editor", args: () => page },
  "media/library:searchIndex": { min: "editor", args: () => ({ ...page, text: "matrix" }) },
  "media/library:folders": { min: "editor", args: () => ({}) },
  "media/library:indexStatus": { min: "editor", args: () => ({}) },
  "media/library:refreshIndex": { min: "admin", args: () => ({}) },
  "media/directory:list": { min: "editor", args: () => page },
  "media/directory:favorites": { min: "editor", args: () => ({}) },
  "media/directory:search": { min: "editor", args: () => ({ text: "matrix" }) },
  "media/directory:upsert": { min: "reviewer", args: () => ({ category: "sponsors", name: "Matrix check sponsor" }) },
  "media/directory:archive": { min: "reviewer", args: ids => ({ orgId: ids.org, expectedRevision: 1 }) },
  "media/directory:restore": { min: "reviewer", args: ids => ({ orgId: ids.archivedOrg, expectedRevision: 2 }) },
  "media/directory:verify": { min: "reviewer", args: ids => ({ orgId: ids.org, expectedRevision: 1, verified: true }) },
  "media/directory:toggleFavorite": { min: "editor", args: ids => ({ orgId: ids.org }) },
  "media/templates:list": { min: "editor", args: () => ({}) },
  "media/templates:get": { min: "editor", args: ids => ({ templateId: ids.template }) },
  "media/templates:save": { min: "reviewer", args: () => ({ name: "Matrix check", body: "Go Venom", hashtags: [] }) },
  "media/templates:archive": { min: "reviewer", args: ids => ({ templateId: ids.template, expectedRevision: 1 }) },
  "media/templates:restore": { min: "reviewer", args: ids => ({ templateId: ids.archivedTemplate, expectedRevision: 2 }) },
  // Posts, events and graphics (M6). The posts are the Editor persona's; "own post only" for every persona above it is in the describe below.
  "media/library:asset": { min: "editor", args: ids => ({ assetId: ids.photo }) },
  "media/library:videoPreview": { min: "editor", args: ids => ({ assetId: ids.video }) },
  "media/library:uploadGraphic": { min: "editor", args: ids => ({ versionId: null, name: "Matrix graphic", target: "ig_feed", madeFrom: [ids.photo], countsFrom: null, image: Uint8Array.from(canvasJpeg(1080, 1350)).buffer }) },
  // Add from phone (M6a). Who the phone-upload setting allows is in convex/mediaUploadPhoto.test.ts; "own uploads only" is in convex/mediaUploadsMine.test.ts.
  "media/library:uploadPhoto": { min: "editor", args: () => ({ name: "photo.jpg", uploadedVia: "picker", image: Uint8Array.from(canvasJpeg(1080, 1350)).buffer }) },
  "media/uploads:mine": { min: "editor", args: () => ({}) },
  "media/uploads:allowed": { min: "editor", args: () => ({}) },
  "media/events:forMedia": { min: "editor", args: () => ({ now: 0 }) },
  "media/posts:create": { min: "editor", args: ids => ({ content: reel(ids.video, "Matrix check") }) },
  "media/posts:updateDraft": { min: "editor", args: ids => ({ postId: ids.draft, expectedRevision: 1, content: reel(ids.video, "Matrix check") }) },
  "media/posts:submit": { min: "editor", args: ids => ({ postId: ids.draft, expectedRevision: 1 }) },
  "media/posts:resubmit": { min: "editor", args: ids => ({ postId: ids.sent, expectedRevision: 2, content: reel(ids.video, "Matrix check") }) },
  "media/posts:deleteDraft": { min: "editor", args: ids => ({ postId: ids.draft, expectedRevision: 1 }) },
  "media/posts:listMine": { min: "editor", args: () => page },
  "media/posts:get": { min: "editor", args: ids => ({ postId: ids.draft }) },
  // Review, calendar and bell (M7). `sent` waits for review with its kept copy; what is refused beyond the role is in convex/media/{review,calendar,notifications}.test.ts.
  "media/posts:videoPreview": { min: "editor", args: ids => ({ postId: ids.draft, assetId: ids.video }) },
  "media/review:queue": { min: "reviewer", args: () => ({ ...page, now: 0 }) },
  "media/review:get": { min: "reviewer", args: ids => ({ postId: ids.sent, now: 0 }) },
  "media/review:approve": { min: "reviewer", args: ids => ({ posts: [{ postId: ids.sent, expectedRevision: 2 }] }) },
  "media/review:requestChanges": { min: "reviewer", args: ids => ({ postId: ids.sent, expectedRevision: 2, note: "Matrix check" }) },
  "media/review:reject": { min: "reviewer", args: ids => ({ postId: ids.sent, expectedRevision: 2 }) },
  "media/review:undo": { min: "reviewer", args: ids => ({ reviewIds: [ids.review] }) },
  "media/calendar:range": { min: "editor", args: () => ({ from: 0, to: 1000 }) },
  "media/notifications:mine": { min: "editor", args: () => page },
  "media/notifications:unreadCount": { min: "editor", args: () => ({}) },
  "media/notifications:markRead": { min: "editor", args: ids => ({ ids: [ids.notice] }) },
  "media/notifications:preferences": { min: "editor", args: () => ({}) },
  "media/notifications:setPreference": { min: "editor", args: () => ({ preference: "review", on: false }) },
  "media/graphicTemplates:list": { min: "editor", args: () => ({}) },
  "media/graphicTemplates:get": { min: "editor", args: ids => ({ templateId: ids.graphic }) },
  "media/graphicTemplates:save": { min: "reviewer", args: () => ({ name: "Matrix check", aspect: "1:1", layers: [layer] }) },
  "media/graphicTemplates:archive": { min: "reviewer", args: ids => ({ templateId: ids.graphic, expectedRevision: 1 }) },
  "media/graphicTemplates:restore": { min: "reviewer", args: ids => ({ templateId: ids.archivedGraphic, expectedRevision: 2 }) },
  // Meta accounts (M8). Meta is not set up in this file, so neither calls out; the rest is in convex/media/metaAccounts.test.ts.
  "media/metaAccounts:status": { min: "editor", args: () => ({}) },
  "media/metaAccounts:recheck": { min: "admin", args: () => ({}) },
  // Publishing (M9). `reviewers` is the Reviewer persona's own draft. More about the access checks is in convex/media/scheduleAccess.test.ts.
  "media/settings:get": { min: "admin", args: () => ({}) },
  "media/settings:update": { min: "admin", args: () => ({ change: { setting: "publishingPaused", on: false }, expectedUpdatedAt: null }) },
  "media/schedule:set": { min: "reviewer", notBuilt: NOT_BUILT, args: ids => ({ postId: ids.sent, expectedRevision: 2, expectedScheduledAt: null, at: 1000 }) },
  "media/schedule:clear": { min: "reviewer", notBuilt: NOT_BUILT, args: ids => ({ postId: ids.sent, expectedScheduledAt: 1000 }) },
  "media/schedule:publishNow": { min: "reviewer", notBuilt: NOT_BUILT, args: ids => ({ postId: ids.sent, expectedRevision: 2 }) },
  "media/schedule:sendOwn": { min: "reviewer", notBuilt: NOT_BUILT, args: ids => ({ postId: ids.reviewers, expectedRevision: 1, content: null, when: "now" }) },
  "media/schedule:takeBack": { min: "reviewer", notBuilt: NOT_BUILT, args: ids => ({ postId: ids.sent, expectedRevision: 2 }) },
  "media/schedule:retry": { min: "reviewer", notBuilt: NOT_BUILT, args: ids => ({ postId: ids.sent }) },
  "media/schedule:requestRetry": { min: "editor", notBuilt: NOT_BUILT, args: ids => ({ postId: ids.sent }) },
  "media/schedule:settle": { min: "reviewer", notBuilt: NOT_BUILT, args: ids => ({ postId: ids.sent, platform: "facebook", posted: true }) },
  "media/schedule:ready": { min: "reviewer", notBuilt: NOT_BUILT, args: () => page },
  "media/schedule:attention": { min: "editor", notBuilt: NOT_BUILT, args: () => ({}) },
  "media/schedule:detail": { min: "editor", notBuilt: NOT_BUILT, args: ids => ({ postId: ids.sent }) },
  "media/schedule:options": { min: "editor", notBuilt: NOT_BUILT, args: () => ({}) },
};

// The upload and library functions call R2 and Google once the role check passes, so the whole file runs against the in-memory fakes and with
// fake settings. Fake timers keep what `complete` and `snapshot` schedule from running on its own.
let driveKey = "";
beforeAll(async () => { driveKey = await exportPKCS8((await generateKeyPair("RS256", { extractable: true })).privateKey); });
let fakeR2: FakeR2;
beforeEach(() => {
  vi.useFakeTimers();
  fakeR2 = new FakeR2();
  const fakeDrive = new FakeDrive();
  fakeDrive.addFolder(FAKE_DRIVE.testFolderId, FAKE_DRIVE.driveId);
  fakeDrive.addFile(DRIVE_FILE, FAKE_DRIVE.testFolderId, cameraJpeg());
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) => (/\.googleapis\.com\//.test(input) ? fakeDrive.fetch(input, init) : fakeR2.fetch(input, init)));
  const driveEnv = { MEDIA_DRIVE_ID: FAKE_DRIVE.driveId, MEDIA_DRIVE_SA_EMAIL: FAKE_DRIVE.email, MEDIA_DRIVE_SA_KEY: driveKey, MEDIA_DRIVE_TEST_FOLDER_ID: FAKE_DRIVE.testFolderId, MEDIA_DRIVE_SCOPE: "test" };
  for (const [name, value] of Object.entries({ ...FAKE_R2_ENV, ...driveEnv })) vi.stubEnv(name, value);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

type Registered = { isQuery?: boolean; isMutation?: boolean; isAction?: boolean; isPublic?: boolean; isInternal?: boolean; exportArgs?: () => string };
function registeredExports(path: string, moduleExports: Record<string, unknown>) {
  return Object.entries(moduleExports).flatMap(([name, value]) => {
    const fn = value as Registered | undefined;
    const kind: "query" | "mutation" | "action" | null = fn?.isQuery ? "query" : fn?.isMutation ? "mutation" : fn?.isAction ? "action" : null;
    return kind ? [{ key: `${path}:${name}`, kind, isPublic: fn?.isPublic === true, isInternal: fn?.isInternal === true, args: fn!.exportArgs!() }] : [];
  });
}
const loaded = [
  ...registeredExports("mediaAccess", mediaAccessModule as Record<string, unknown>),
  ...Object.entries(mediaModules).flatMap(([file, exports]) => registeredExports(file.replace(/^\.\//, "").replace(/\.ts$/, ""), exports)),
];
const publicFunctions = loaded.filter(fn => fn.isPublic);
const MATRIX_KIND: Record<string, "query" | "mutation" | "action"> = Object.fromEntries(publicFunctions.map(fn => [fn.key, fn.kind]));

/** True when an argument validator, in its JSON form, takes an id of the `_storage` table at any depth. */
function takesStorageId(node: unknown): boolean {
  if (typeof node !== "object" || node === null) return false;
  const validator = node as { type?: unknown; tableName?: unknown };
  return (validator.type === "id" && validator.tableName === "_storage") || Object.values(node).some(takesStorageId);
}

async function seed() {
  const t = convexTest(schema, modules);
  rateLimiter.register(t);
  const make = async (key: string, role: "coach" | "mentor" | "student") => {
    const authUserId = await t.run(ctx => ctx.db.insert("users", { email: `${key}@example.invalid` }));
    const userId = await t.run(ctx => ctx.db.insert("appUsers", { authUserId, email: `${key}@example.invalid`, name: key, role, travelLead: false, financialEdit: false, active: true }));
    return { userId, client: t.withIdentity({ subject: `${authUserId}|session` }) };
  };
  const coach = await make("coach", "coach");
  const season = await t.run(ctx => ctx.db.insert("seasons", { name: "2026-27", year: 2026, status: "active", startsAt: 1, permissionVersion: "v1", createdBy: coach.userId }));
  const rosterRecord = (key: string, userId: Id<"appUsers">) => t.run(ctx => ctx.db.insert("students", { seasonId: season, userId, legalName: `Student ${key}`, preferredName: key, email: `${key}@example.invalid`, subteam: "Programming", active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "unknown" }, medications: { state: "unknown" } }));
  const pupil = await make("pupil", "student"); // the student the grant functions act on
  const pupilRecord = await rosterRecord("pupil", pupil.userId);
  const target = await make("target", "mentor");
  const grantMentor = async (userId: Id<"appUsers">, role: "editor" | "reviewer" | "admin") => { await t.run(ctx => ctx.db.insert("mediaAccess", { userId, role, grantedAtAccessRevision: 0, revision: 1, grantedBy: coach.userId, updatedAt: Date.now() })); };
  const none = await make("none", "mentor");
  const editor = await make("editor", "mentor"); await grantMentor(editor.userId, "editor");
  const reviewer = await make("reviewer", "mentor"); await grantMentor(reviewer.userId, "reviewer");
  const admin = await make("admin", "mentor"); await grantMentor(admin.userId, "admin");
  const kid = await make("kid", "student");
  const kidRecord = await rosterRecord("kid", kid.userId);
  await t.run(ctx => ctx.db.insert("mediaAccess", { userId: kid.userId, role: "editor", studentId: kidRecord, seasonId: season, revision: 1, grantedBy: coach.userId, updatedAt: Date.now() }));
  const org = await t.run(ctx => ctx.db.insert("directoryOrgs", { category: "teams", name: "Matrix check team", nameKey: "matrix check team", instagramHandle: "matrixteam", searchText: "matrix check team matrixteam", archived: false, revision: 1, updatedBy: coach.userId, updatedAt: Date.now() }));
  const template = await t.run(ctx => ctx.db.insert("captionTemplates", { name: "Matrix check template", nameKey: "matrix check template", body: "Go Venom", hashtags: [], archived: false, revision: 1, updatedBy: coach.userId, updatedAt: Date.now() }));
  const archivedOrg = await t.run(ctx => ctx.db.insert("directoryOrgs", { category: "media", name: "Matrix archived entry", nameKey: "matrix archived entry", searchText: "matrix archived entry", archived: true, revision: 2, updatedBy: coach.userId, updatedAt: Date.now() }));
  const archivedTemplate = await t.run(ctx => ctx.db.insert("captionTemplates", { name: "Matrix archived template", nameKey: "matrix archived template", body: "Go Venom", hashtags: [], archived: true, revision: 2, updatedBy: coach.userId, updatedAt: Date.now() }));
  const clients: Record<Persona, ReturnType<typeof t.withIdentity> | typeof t> = { signedOut: t, none: none.client, editor: editor.client, studentEditor: kid.client, reviewer: reviewer.client, admin: admin.client, coach: coach.client };
  // An open upload for the Editor persona, with one part stored, for the functions that act on a session.
  const started = await editor.client.action(api.media.uploads.start, { name: "seed.mp4", mimeType: "video/mp4", bytes: 1000 });
  const { urls } = await editor.client.action(api.media.uploads.partUrls, { sessionId: started.sessionId, partNumbers: [1] });
  await fakeR2.putPart(urls[0].url, new Uint8Array(1000));
  // A ready team Drive photo, to save a version of.
  const photo = await t.run(ctx => ctx.db.insert("mediaAssets", { source: "drive", name: "matrix.jpg", mimeType: "image/jpeg", kind: "image", bytes: 10, backend: "convex", state: "ready", createdBy: coach.userId, createdAt: Date.now() }));
  const video = await t.run(ctx => ctx.db.insert("mediaAssets", { source: "drive", name: "matrix.mp4", mimeType: "video/mp4", kind: "video", bytes: 10, backend: "r2", r2Key: "v/matrix", state: "ready", createdBy: coach.userId, createdAt: Date.now() }));
  const post = (status: "draft" | "pending", revision: number, authorId = editor.userId) => t.run(ctx => ctx.db.insert("posts", {
    authorId, type: "reel", title: "Matrix post", status, caption: "Go Venom", items: [{ assetId: video, variantIds: [] }], tags: [], platforms: ["instagram"], revision, createdAt: Date.now(), updatedAt: Date.now(),
  }));
  const draft = await post("draft", 1), sent = await post("pending", 2), reviewers = await post("draft", 1, reviewer.userId);
  const snapshot = { type: "reel" as const, event: null, instagramText: "Go Venom", facebookText: null, items: [{ assetId: video, variantIds: [] }], tags: [], platforms: ["instagram" as const], plannedAt: null };
  const review = await t.run(ctx => ctx.db.insert("postReviews", { postId: sent, revision: 2, decision: "submitted", snapshot, by: editor.userId, at: Date.now() }));
  const notice = await t.run(ctx => ctx.db.insert("mediaNotifications", { userId: editor.userId, kind: "approved", postId: sent, revision: 2, createdAt: Date.now() }));
  const graphicTemplate = (name: string, archived: boolean, revision: number) => t.run(async ctx => {
    const templateId = await ctx.db.insert("graphicTemplates", { name, nameKey: name.toLowerCase(), aspect: "4:5", archived, revision, updatedBy: coach.userId, updatedAt: Date.now() });
    const currentVersionId = await ctx.db.insert("graphicTemplateVersions", { templateId, version: 1, layers: [layer], createdBy: coach.userId, createdAt: Date.now() });
    await ctx.db.patch(templateId, { currentVersionId });
    return templateId;
  });
  const graphic = await graphicTemplate("Matrix graphic", false, 1), archivedGraphic = await graphicTemplate("Matrix archived graphic", true, 2);
  return { t, clients, ids: { review, notice, video, draft, sent, reviewers, graphic, archivedGraphic, target: target.userId, student: pupilRecord, session: started.sessionId, org, template, archivedOrg, archivedTemplate, photo, limited: editor.userId } };
}
type Client = Record<"query" | "mutation" | "action", (ref: never, args: never) => Promise<unknown>>;
const asClient = (client: unknown) => client as Client;

describe("Media authorization matrix", () => {
  it("lists every public function in convex/mediaAccess.ts and convex/media/**/*.ts, and nothing that is not there", () => {
    expect(publicFunctions.map(fn => fn.key).sort()).toEqual(Object.keys(MATRIX).sort());
  });

  it("keeps internal functions out of the matrix, because they are never in api", () => {
    const internal = new Set(loaded.filter(fn => fn.isInternal).map(fn => fn.key));
    expect(Object.keys(MATRIX).filter(key => internal.has(key))).toEqual([]);
    expect(loaded.filter(fn => fn.isInternal && fn.isPublic)).toEqual([]);
  });

  // A function that takes a storage id from a client can be handed another feature's file, to read, keep or delete. No Media function may.
  it("has no public function whose arguments take a storage id", () => {
    expect(publicFunctions.filter(fn => takesStorageId(JSON.parse(fn.args))).map(fn => fn.key)).toEqual([]);
  });

  it("would see a storage id however deep it sits", () => {
    const probe = mutationGeneric({ args: { a: v.array(v.object({ b: v.optional(v.union(v.null(), v.id("_storage"))) })) }, handler: async () => null });
    expect(takesStorageId(JSON.parse((probe as unknown as Required<Registered>).exportArgs()))).toBe(true);
    const other = mutationGeneric({ args: { a: v.record(v.string(), v.id("mediaAssets")), b: v.bytes() }, handler: async () => null });
    expect(takesStorageId(JSON.parse((other as unknown as Required<Registered>).exportArgs()))).toBe(false);
  });

  const refused = publicFunctions.flatMap(fn => {
    const entry = MATRIX[fn.key];
    return entry ? PERSONAS.filter(persona => RANK[persona] < RANK[entry.min]).map(persona => ({ key: fn.key, kind: fn.kind, persona, entry })) : [];
  });

  it.each(refused)("$key refuses $persona", async ({ key, kind, persona, entry }) => {
    const { t, clients, ids } = await seed();
    const stored = () => t.run(async ctx => ({ grants: await ctx.db.query("mediaAccess").take(50), limits: await ctx.db.query("mediaPictureLimits").take(50), posts: await ctx.db.query("posts").take(50), reviews: await ctx.db.query("postReviews").take(50), decisions: await ctx.db.query("postDecisions").take(50), notices: await ctx.db.query("mediaNotifications").take(50), prefs: await ctx.db.query("mediaNotificationPrefs").take(50), graphics: await ctx.db.query("graphicTemplates").take(50), settings: await ctx.db.query("mediaSettings").take(50), targets: await ctx.db.query("postTargets").take(50), audits: await ctx.db.query("audit").take(50) }));
    const before = await stored();
    const call = () => asClient(clients[persona])[kind](makeFunctionReference<typeof kind>(key) as never, entry.args(ids) as never);
    // It must be an access refusal. A bad-arguments failure or any other error is not one.
    const error = await call().then(() => null, (thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(ConvexError);
    expect(REFUSALS).toContain((error as ConvexError<string>).data);
    expect(await stored()).toEqual(before);
  });

  // A session belongs to the person who started it. Someone with a higher role, or another Editor, is refused it like a session that does not exist.
  const ownSessionOnly = ["media/uploads:partUrls", "media/uploads:recordPart", "media/uploads:complete", "media/uploads:abort"];
  const others = ["studentEditor", "reviewer", "admin", "coach"] as const;
  it.each(ownSessionOnly.flatMap(key => others.map(persona => ({ key, persona }))))("$key refuses $persona on the Editor's session", async ({ key, persona }) => {
    const { t, clients, ids } = await seed();
    const kind = MATRIX_KIND[key];
    const before = await t.run(ctx => ctx.db.get(ids.session));
    const logged = fakeR2.log.length;
    const error = await asClient(clients[persona])[kind](makeFunctionReference<typeof kind>(key) as never, MATRIX[key].args(ids) as never).then(() => null, (thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(ConvexError);
    expect((error as ConvexError<{ code: string }>).data).toMatchObject({ code: "session_not_found" });
    expect(await t.run(ctx => ctx.db.get(ids.session))).toEqual(before); // untouched
    expect(fakeR2.log).toHaveLength(logged); // and R2 was not asked anything
  });

  // A post belongs to its author. A higher role reads it, but gets the answer for a post that does not exist when it tries to change it.
  const ownPostOnly = ["media/posts:updateDraft", "media/posts:submit", "media/posts:resubmit", "media/posts:deleteDraft"];
  it.each(ownPostOnly.flatMap(key => others.map(persona => ({ key, persona }))))("$key refuses $persona on the Editor's post", async ({ key, persona }) => {
    const { t, clients, ids } = await seed();
    const before = await t.run(ctx => ctx.db.query("posts").take(50));
    const error = await asClient(clients[persona]).mutation(makeFunctionReference<"mutation">(key) as never, MATRIX[key].args(ids) as never).then(() => null, (thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(ConvexError);
    expect((error as ConvexError<string>).data).toBe("We can’t find that post. Go back to My posts and open it again.");
    expect(await t.run(ctx => ctx.db.query("posts").take(50))).toEqual(before);
  });

  // Every function also works at its lowest allowed role (each against a fresh seed, because mutations change it).
  it.each(publicFunctions.filter(fn => !MATRIX[fn.key]?.notBuilt).map(fn => ({ key: fn.key, kind: fn.kind, min: MATRIX[fn.key]?.min })))("$key works for $min", async ({ key, kind, min }) => {
    const { clients, ids } = await seed();
    // A refusal or any other error rejects here and fails the test.
    await asClient(clients[min])[kind](makeFunctionReference<typeof kind>(key) as never, MATRIX[key].args(ids) as never);
  });

  // A function that is not built yet gets its lowest role past the access checks, says so and leaves everything as it was: no row, no scheduled job.
  it.each(publicFunctions.filter(fn => MATRIX[fn.key]?.notBuilt).map(fn => ({ key: fn.key, kind: fn.kind, min: MATRIX[fn.key].min })))("$key tells $min that it is not built yet", async ({ key, kind, min }) => {
    const { t, clients, ids } = await seed();
    const everything = () => t.run(async ctx => [await Promise.all((Object.keys(schema.tables) as TableNames[]).map(table => ctx.db.query(table).take(100))), await ctx.db.system.query("_scheduled_functions").take(100)]);
    const before = await everything();
    const error = await asClient(clients[min])[kind](makeFunctionReference<typeof kind>(key) as never, MATRIX[key].args(ids) as never).then(() => null, (thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(ConvexError);
    expect((error as ConvexError<string>).data).toBe(MATRIX[key].notBuilt);
    expect(await everything()).toEqual(before);
  });
});
