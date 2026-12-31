// People, a season and stored rows for the Venom Media tests of posts, events and graphics. All data is synthetic.
import rateLimiter from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { makeFunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import type { Doc, Id, TableNames } from "./convex/_generated/dataModel";
import schema from "./convex/schema";

export type Who = "editor" | "other" | "none" | "reviewer" | "admin" | "coach" | "kid" | "parent";
type Client = Record<"query" | "mutation" | "action", (ref: never, args: never) => Promise<unknown>>;
type Row<Table extends TableNames> = Omit<Doc<Table>, "_id" | "_creationTime">;

/** `transactionLimits` makes a call that reads or writes more than Convex allows fail, as it would when deployed. */
export async function mediaFixture(modules: Record<string, () => Promise<unknown>>, { transactionLimits = false }: { transactionLimits?: boolean } = {}) {
  const t = convexTest({ schema, modules, transactionLimits });
  rateLimiter.register(t);
  const insert = <Table extends TableNames>(table: Table, row: Row<Table>) => t.run(ctx => ctx.db.insert(table, row as never)) as Promise<Id<Table>>;
  const person = async (name: string, role: Doc<"appUsers">["role"], extra: Partial<Doc<"appUsers">> = {}) => {
    const authUserId = await insert("users", { email: `${name}@example.invalid` });
    const userId = await insert("appUsers", { authUserId, email: `${name}@example.invalid`, name, role, travelLead: false, financialEdit: false, active: true, ...extra });
    return { userId, client: t.withIdentity({ subject: `${authUserId}|session` }) as unknown as Client };
  };
  const coach = await person("coach", "coach");
  const season = (status: "active" | "archived", year: number) => insert("seasons", { name: `Season ${year}`, year, status, startsAt: 1, permissionVersion: "v1", createdBy: coach.userId });
  const seasonId = await season("active", 2026), lastSeasonId = await season("archived", 2025);
  const grant = (userId: Id<"appUsers">, role: "editor" | "reviewer" | "admin", extra: Partial<Doc<"mediaAccess">> = {}) => insert("mediaAccess", { userId, role, grantedAtAccessRevision: 0, revision: 1, grantedBy: coach.userId, updatedAt: Date.now(), ...extra });
  const people = {
    coach, editor: await person("editor", "mentor"), other: await person("other", "mentor"), none: await person("none", "mentor"), reviewer: await person("reviewer", "mentor"), admin: await person("admin", "mentor"),
    kid: await person("kid", "student"), parent: await person("parent", "parent", { parentStaffAccess: "mentor" }),
  } satisfies Record<Who, unknown>;
  for (const [who, role] of [["editor", "editor"], ["other", "editor"], ["reviewer", "reviewer"], ["admin", "admin"]] as const) await grant(people[who].userId, role);
  const student = (name: string, subteam: string, userId?: Id<"appUsers">) => insert("students", {
    seasonId, ...(userId ? { userId } : {}), legalName: `Legal ${name}`, preferredName: name, email: `${name}@example.invalid`, subteam, active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "unknown" }, medications: { state: "unknown" },
  });
  const kidRecord = await student("kid", "Programming", people.kid.userId);
  await grant(people.kid.userId, "editor", { studentId: kidRecord, seasonId, grantedAtAccessRevision: undefined });
  // The Parent's own child, on another subteam.
  const childRecord = await student("child", "Electrical");
  await insert("familyLinks", { parentUserId: people.parent.userId, studentId: childRecord, seasonId, active: true, createdBy: coach.userId });
  await grant(people.parent.userId, "editor", { seasonId });
  const ids = Object.fromEntries(Object.entries(people).map(([who, { userId }]) => [who, userId])) as Record<Who, Id<"appUsers">>;

  const call = (kind: keyof Client) => <Result = unknown>(who: Who, name: string, args: Record<string, unknown> = {}) =>
    people[who].client[kind](makeFunctionReference<typeof kind>(name) as never, args as never) as Promise<Result>;
  return {
    t, ids, insert, seasonId, lastSeasonId, query: call("query"), mutation: call("mutation"), action: call("action"),
    row: <Table extends TableNames>(id: Id<Table>) => t.run(ctx => ctx.db.get(id)) as Promise<Doc<Table> | null>,
    rows: <Table extends TableNames>(table: Table) => t.run(ctx => ctx.db.query(table).take(500)) as Promise<Doc<Table>[]>,
    patch: <Table extends TableNames>(id: Id<Table>, fields: Partial<Doc<Table>>) => t.run(ctx => ctx.db.patch(id, fields as never)),
    files: () => t.run(ctx => ctx.db.system.query("_storage").collect()),
    asset: (createdBy: Id<"appUsers">, extra: Partial<Doc<"mediaAssets">> = {}) => insert("mediaAssets", { source: "drive", name: "photo.jpg", mimeType: "image/jpeg", kind: "image", bytes: 10, backend: "convex", state: "ready", createdBy, createdAt: Date.now(), ...extra }),
    variant: (assetId: Id<"mediaAssets">, createdBy: Id<"appUsers">, extra: Partial<Doc<"mediaVariants">> = {}) => insert("mediaVariants", { assetId, target: "ig_feed", origin: "canvas", mimeType: "image/jpeg", width: 1080, height: 1350, bytes: 10, sha256: "s".repeat(64), issues: [], createdBy, createdAt: Date.now(), ...extra }),
    event: (extra: Partial<Doc<"events">> = {}) => insert("events", {
      seasonId, name: "Kickoff", type: "Team", startsAt: Date.now() + 9 * 86_400_000, endsAt: Date.now() + 9 * 86_400_000 + 3_600_000, destination: "Denham Springs High School", travel: "", overnight: false, roomingEnabled: false,
      feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false, archived: false, ...extra,
    }),
    org: (extra: Partial<Doc<"directoryOrgs">> = {}) => insert("directoryOrgs", { category: "sponsors", name: "Synthetic Steel", nameKey: "synthetic steel", searchText: "synthetic steel", archived: false, revision: 1, updatedBy: coach.userId, updatedAt: Date.now(), ...extra }),
    captionTemplate: (extra: Partial<Doc<"captionTemplates">> = {}) => insert("captionTemplates", { name: "Event day", nameKey: "event day", body: "Go Venom", hashtags: [], archived: false, revision: 1, updatedBy: coach.userId, updatedAt: Date.now(), ...extra }),
  };
}
export type MediaFixture = Awaited<ReturnType<typeof mediaFixture>>;

/** What a refused call says: the message, whether it was thrown alone or with a code. */
export async function refusalOf(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(() => null, (thrown: unknown) => thrown);
  if (!(error instanceof ConvexError)) throw new Error(`Expected a refusal, got ${error === null ? "a result" : String(error)}`);
  const data = error.data as string | { message: string };
  return typeof data === "string" ? data : data.message;
}
