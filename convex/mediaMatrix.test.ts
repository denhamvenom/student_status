/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import { convexTest } from "convex-test";
import { makeFunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import * as mediaAccessModule from "./mediaAccess";

// IMPLEMENTATION.md 3.5: every public function in convex/mediaAccess.ts and convex/media/**/*.ts must be in MATRIX. Each one is
// called as every role below its minimum and must be refused with an access refusal, and called as its minimum role and must
// work. Later milestones add one line to MATRIX per new function.

const modules = import.meta.glob("./**/*.ts");
const mediaModules = import.meta.glob(["./media/**/*.ts", "!./media/**/*.test.ts"], { eager: true }) as Record<string, Record<string, unknown>>;

/** Rank of each persona. "signedOut" has no session, "none" is signed in with no grant, "studentEditor" is a Student holding Editor, "admin" is a non-Coach holding Admin. */
const RANK = { signedOut: 0, none: 1, editor: 2, studentEditor: 2, reviewer: 3, admin: 4, coach: 5 } as const;
type Persona = keyof typeof RANK;
type MinPersona = Exclude<Persona, "studentEditor">;
const PERSONAS = Object.keys(RANK) as Persona[];
type Ids = { target: Id<"appUsers">; student: Id<"students">; org: Id<"directoryOrgs">; template: Id<"captionTemplates">; archivedOrg: Id<"directoryOrgs">; archivedTemplate: Id<"captionTemplates"> };
type Entry = { min: MinPersona; args: (ids: Ids) => Record<string, unknown> };

/** The access refusals a caller can get: viewer() sign-in checks, requireRole and requireMediaRole. Anything else (such as a bad-arguments error) is not a refusal. */
const REFUSALS = [
  "You are not signed in. Sign in to continue.",
  "Your account is waiting for approval or is inactive. Ask a Coach if you need access.",
  "You do not have permission for this action. Ask a Coach if you need access.",
  "You do not have access to this. Ask a Coach.",
];

const page = { paginationOpts: { numItems: 5, cursor: null } };
/** Keys are "<module path>:<export name>". Add every new public Media function here with the lowest role allowed to call it. */
const MATRIX: Record<string, Entry> = {
  "mediaAccess:setMediaRoleForAdult": { min: "coach", args: ids => ({ userId: ids.target, role: "editor", expectedRevision: 0, reason: "Matrix check" }) },
  "mediaAccess:setMediaRoleForStudent": { min: "coach", args: ids => ({ studentId: ids.student, role: "editor", expectedRevision: 0, reason: "Matrix check" }) },
  "mediaAccess:listForCoach": { min: "coach", args: () => page },
  "mediaAccess:statusForPeople": { min: "coach", args: ids => ({ userIds: [ids.target], studentIds: [ids.student] }) },
  "media/access:me": { min: "none", args: () => ({}) },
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
};

type Registered = { isQuery?: boolean; isMutation?: boolean; isAction?: boolean; isPublic?: boolean; isInternal?: boolean };
function registeredExports(path: string, moduleExports: Record<string, unknown>) {
  return Object.entries(moduleExports).flatMap(([name, value]) => {
    const fn = value as Registered | undefined;
    const kind: "query" | "mutation" | "action" | null = fn?.isQuery ? "query" : fn?.isMutation ? "mutation" : fn?.isAction ? "action" : null;
    return kind ? [{ key: `${path}:${name}`, kind, isPublic: fn?.isPublic === true, isInternal: fn?.isInternal === true }] : [];
  });
}
const loaded = [
  ...registeredExports("mediaAccess", mediaAccessModule as Record<string, unknown>),
  ...Object.entries(mediaModules).flatMap(([file, exports]) => registeredExports(file.replace(/^\.\//, "").replace(/\.ts$/, ""), exports)),
];
const publicFunctions = loaded.filter(fn => fn.isPublic);

async function seed() {
  const t = convexTest(schema, modules);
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
  return { t, clients, ids: { target: target.userId, student: pupilRecord, org, template, archivedOrg, archivedTemplate } };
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

  const refused = publicFunctions.flatMap(fn => {
    const entry = MATRIX[fn.key];
    return entry ? PERSONAS.filter(persona => RANK[persona] < RANK[entry.min]).map(persona => ({ key: fn.key, kind: fn.kind, persona, entry })) : [];
  });

  it.each(refused)("$key refuses $persona", async ({ key, kind, persona, entry }) => {
    const { t, clients, ids } = await seed();
    const before = await t.run(async ctx => ({ grants: await ctx.db.query("mediaAccess").take(50), audits: await ctx.db.query("audit").take(50) }));
    const call = () => asClient(clients[persona])[kind](makeFunctionReference<typeof kind>(key) as never, entry.args(ids) as never);
    // It must be an access refusal. A bad-arguments failure or any other error is not one.
    const error = await call().then(() => null, (thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(ConvexError);
    expect(REFUSALS).toContain((error as ConvexError<string>).data);
    expect(await t.run(async ctx => ({ grants: await ctx.db.query("mediaAccess").take(50), audits: await ctx.db.query("audit").take(50) }))).toEqual(before);
  });

  // Every function also works at its lowest allowed role (each against a fresh seed, because mutations change it).
  it.each(publicFunctions.map(fn => ({ key: fn.key, kind: fn.kind, min: MATRIX[fn.key]?.min })))("$key works for $min", async ({ key, kind, min }) => {
    const { clients, ids } = await seed();
    // A refusal or any other error rejects here and fails the test.
    await asClient(clients[min])[kind](makeFunctionReference<typeof kind>(key) as never, MATRIX[key].args(ids) as never);
  });
});
