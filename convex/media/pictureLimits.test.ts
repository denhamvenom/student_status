/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import rateLimiter from "@convex-dev/rate-limiter/test";
import { ConvexError } from "convex/values";
import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import schema from "../schema";
import { DAILY_PICTURE_BYTES, libraryError, MEGABYTES_PER_DAY_RANGE, PICTURE_LIMIT_PER_HOUR, type LibraryErrorCode } from "../lib/mediaLibrary";
import { CANVAS_JPEG_MAX_BYTES } from "../lib/mediaSpec";

// Each person's saved-picture limits, set by a Media Admin. The charge is made by `variantGate`, which `uploadVariant` asks first, so these tests
// ask it directly and move no bytes. Synthetic data only.

const modules = import.meta.glob("/convex/**/*.ts");
const MB = 1_000_000;

beforeEach(() => { vi.useFakeTimers(); }); // the clock stands still, so no hour or day passes on its own
afterEach(() => { vi.useRealTimers(); });

type Who = "coach" | "admin" | "editor" | "other" | "reviewer" | "kid" | "parentEditor" | "parentReviewer" | "none" | "revoked" | "expired" | "inactive";
type Numbers = { picturesPerHour: number | null; megabytesPerDay: number | null };
const STANDARD: Numbers = { picturesPerHour: null, megabytesPerDay: null };

async function fixture() {
  const t = convexTest(schema, modules);
  rateLimiter.register(t);
  const person = async (name: string, role: "coach" | "mentor" | "student" | "parent", extra: Partial<Doc<"appUsers">> = {}) => {
    const authUserId = await t.run(ctx => ctx.db.insert("users", { email: `${name}@example.invalid` }));
    const userId = await t.run(ctx => ctx.db.insert("appUsers", { authUserId, email: `${name}@example.invalid`, name, role, travelLead: false, financialEdit: false, active: true, ...extra }));
    return { userId, client: t.withIdentity({ subject: `${authUserId}|session` }) };
  };
  const coach = await person("coach", "coach");
  const season = await t.run(ctx => ctx.db.insert("seasons", { name: "2026-27", year: 2026, status: "active", startsAt: 1, permissionVersion: "v1", createdBy: coach.userId }));
  const grant = (userId: Id<"appUsers">, role: Doc<"mediaAccess">["role"], extra: Partial<Doc<"mediaAccess">> = {}) =>
    t.run(ctx => ctx.db.insert("mediaAccess", { userId, role, grantedAtAccessRevision: 0, revision: 1, grantedBy: coach.userId, updatedAt: Date.now(), ...extra }));
  const granted = async (name: string, role: Doc<"mediaAccess">["role"], account: Partial<Doc<"appUsers">> = {}) => {
    const made = await person(name, "mentor", account);
    await grant(made.userId, role);
    return made;
  };
  const admin = await granted("admin", "admin");
  const editor = await granted("editor", "editor");
  const other = await granted("other", "editor");
  const reviewer = await granted("reviewer", "reviewer");
  const kid = await person("kid", "student");
  const record = await t.run(ctx => ctx.db.insert("students", { seasonId: season, userId: kid.userId, legalName: "Student kid", preferredName: "kid", email: "kid@example.invalid", subteam: "Programming", active: true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "unknown" }, medications: { state: "unknown" } }));
  await grant(kid.userId, "editor", { studentId: record, seasonId: season, grantedAtAccessRevision: undefined });
  const parent = async (name: string, role: "editor" | "reviewer") => {
    const made = await person(name, "parent", { parentStaffAccess: "mentor" });
    await grant(made.userId, role, { seasonId: season });
    return made;
  };
  const parentEditor = await parent("parentEditor", "editor");
  const parentReviewer = await parent("parentReviewer", "reviewer");
  const none = await person("none", "mentor");
  const revoked = await granted("revoked", "none");
  const expired = await granted("expired", "editor", { accessRevision: 3 }); // the account changed after the grant
  const inactive = await granted("inactive", "editor", { active: false });
  const people = { coach, admin, editor, other, reviewer, kid, parentEditor, parentReviewer, none, revoked, expired, inactive };
  // A team Drive photo: every Editor may save a version of it.
  const photo = await t.run(ctx => ctx.db.insert("mediaAssets", { source: "drive", name: "team.jpg", mimeType: "image/jpeg", kind: "image", bytes: 10, backend: "convex", state: "ready", createdBy: coach.userId, createdAt: Date.now() }));
  return { t, people, photo };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

const failure = (promise: Promise<unknown>) => promise.then(() => null, (thrown: unknown) => {
  expect(thrown).toBeInstanceOf(ConvexError);
  return (thrown as ConvexError<string | { code: string; message: string }>).data;
});
const refusal = (code: LibraryErrorCode) => libraryError(code).data;

const id = (f: Fixture, who: Who) => f.people[who].userId;
const save = (f: Fixture, who: Who, bytes = 1000) => f.people[who].client.mutation(internal.media.library.variantGate, { assetId: f.photo, target: "ig_feed", bytes });
async function saveTimes(f: Fixture, who: Who, times: number, bytes = 1000) {
  for (let i = 0; i < times; i++) await save(f, who, bytes);
}
/** Exactly this many pictures more are taken, then the named limit refuses. */
async function takesExactly(f: Fixture, who: Who, times: number) {
  await saveTimes(f, who, times);
  expect(await failure(save(f, who))).toEqual(refusal("too_many_pictures"));
}
/** Exactly this many bytes more are taken (in the biggest pictures that fit), then the daily size refuses one more byte. */
async function takesBytes(f: Fixture, who: Who, total: number) {
  for (let left = total; left > 0; left -= CANVAS_JPEG_MAX_BYTES) await save(f, who, Math.min(left, CANVAS_JPEG_MAX_BYTES));
  expect(await failure(save(f, who, 1))).toEqual(refusal("daily_picture_limit"));
}

const list = (f: Fixture, by: Who = "admin", numItems = 50, cursor: string | null = null) => f.people[by].client.query(api.media.library.pictureLimits, { paginationOpts: { numItems, cursor } });
const set = (f: Fixture, who: Who, numbers: Partial<Numbers>, expectedRevision = 0, by: Who = "admin") =>
  f.people[by].client.mutation(api.media.library.setPictureLimits, { userId: id(f, who), ...STANDARD, ...numbers, expectedRevision });
const limitRows = (f: Fixture) => f.t.run(ctx => ctx.db.query("mediaPictureLimits").take(20));
const audits = (f: Fixture) => f.t.run(ctx => ctx.db.query("audit").take(50));

describe("the limits in force", () => {
  it("are the standard ones without a row", async () => {
    const f = await fixture();
    await takesExactly(f, "editor", PICTURE_LIMIT_PER_HOUR);
    await takesBytes(f, "reviewer", DAILY_PICTURE_BYTES);
  });

  it.each<[string, number]>([["tighter", 2], ["looser", 150]])("are one person's own hourly count when %s, and nobody else's", async (_name, picturesPerHour) => {
    const f = await fixture();
    await set(f, "editor", { picturesPerHour });
    await takesExactly(f, "editor", picturesPerHour);
    await takesExactly(f, "other", PICTURE_LIMIT_PER_HOUR);
  });

  it.each<[string, number]>([["tighter", 20], ["looser", 300]])("are one person's own daily size when %s, and nobody else's", async (_name, megabytesPerDay) => {
    const f = await fixture();
    await set(f, "editor", { megabytesPerDay });
    await takesBytes(f, "editor", megabytesPerDay * MB);
    await takesBytes(f, "other", DAILY_PICTURE_BYTES);
  });

  it("keep the standard daily size when only the count is set", async () => {
    const f = await fixture();
    await set(f, "editor", { picturesPerHour: 500 });
    await takesBytes(f, "editor", DAILY_PICTURE_BYTES);
  });

  it("keep the standard hourly count when only the daily size is set", async () => {
    const f = await fixture();
    await set(f, "editor", { megabytesPerDay: 900 });
    await takesExactly(f, "editor", PICTURE_LIMIT_PER_HOUR);
  });

  it("take one picture of the biggest size at the smallest daily size, and refuse the next one properly", async () => {
    expect(MEGABYTES_PER_DAY_RANGE.min * MB).toBeGreaterThanOrEqual(CANVAS_JPEG_MAX_BYTES);
    const f = await fixture();
    await set(f, "editor", { megabytesPerDay: MEGABYTES_PER_DAY_RANGE.min });
    await save(f, "editor", CANVAS_JPEG_MAX_BYTES);
    expect(await failure(save(f, "editor", CANVAS_JPEG_MAX_BYTES))).toEqual(refusal("daily_picture_limit"));
  });

  it("stay standard for a Coach, even with limits left from before they became one", async () => {
    const f = await fixture();
    await set(f, "editor", { picturesPerHour: 1 });
    await f.t.run(ctx => ctx.db.patch(id(f, "editor"), { role: "coach" }));
    await saveTimes(f, "editor", PICTURE_LIMIT_PER_HOUR);
    expect(await failure(save(f, "editor"))).toMatchObject({ code: "too_many_pictures" });
    expect((await list(f)).page.map(person => person.name)).not.toContain("editor");
  });
});

describe("what reaching a limit says", () => {
  it.each<[string, LibraryErrorCode, number, number, string]>([
    ["hourly count", "too_many_pictures", PICTURE_LIMIT_PER_HOUR, 1000, "You’ve reached your hourly limit for saving pictures. Try again in an hour."],
    ["daily size", "daily_picture_limit", DAILY_PICTURE_BYTES / CANVAS_JPEG_MAX_BYTES, CANVAS_JPEG_MAX_BYTES, "You’ve reached your daily limit for saving pictures. Try again in 24 hours."],
  ])("does not tell a Coach to ask a Coach at the %s", async (_name, code, pictures, bytes, message) => {
    const f = await fixture();
    await saveTimes(f, "coach", Math.floor(pictures), bytes);
    expect(await failure(save(f, "coach", bytes))).toEqual({ code, message });
  });
});

describe("a saved change", () => {
  it("lets a person who hit the hourly count save again at once", async () => {
    const f = await fixture();
    await set(f, "editor", { picturesPerHour: 1 });
    await takesExactly(f, "editor", 1);
    await set(f, "editor", { picturesPerHour: 3 }, 1);
    await takesExactly(f, "editor", 3);
  });

  it("lets a person who hit the daily size save again at once", async () => {
    const f = await fixture();
    await set(f, "editor", { megabytesPerDay: 10 });
    await save(f, "editor", CANVAS_JPEG_MAX_BYTES);
    expect(await failure(save(f, "editor", CANVAS_JPEG_MAX_BYTES))).toEqual(refusal("daily_picture_limit"));
    await set(f, "editor", { megabytesPerDay: 20 }, 1);
    await takesBytes(f, "editor", 20 * MB);
  });

  it("lowers a limit at once, part way through the hour", async () => {
    const f = await fixture();
    await saveTimes(f, "editor", 5);
    await set(f, "editor", { picturesPerHour: 2 });
    await takesExactly(f, "editor", 2);
  });

  it("goes back to the standard limits with null, keeping the row and counting the revision on", async () => {
    const f = await fixture();
    await set(f, "editor", { picturesPerHour: 1, megabytesPerDay: 10 });
    await takesExactly(f, "editor", 1);
    expect(await set(f, "editor", STANDARD, 1)).toEqual({ revision: 2 });
    const [kept] = await limitRows(f);
    expect(kept).toMatchObject({ userId: id(f, "editor"), revision: 2, updatedBy: id(f, "admin") });
    expect(kept).not.toHaveProperty("picturesPerHour");
    expect(kept).not.toHaveProperty("megabytesPerDay");
    await takesExactly(f, "editor", PICTURE_LIMIT_PER_HOUR);
    expect(await set(f, "editor", { picturesPerHour: 4 }, 2)).toEqual({ revision: 3 });
  });

  it("restarts only that person's counts", async () => {
    const f = await fixture();
    await takesExactly(f, "editor", PICTURE_LIMIT_PER_HOUR);
    await takesExactly(f, "other", PICTURE_LIMIT_PER_HOUR);
    await set(f, "editor", { picturesPerHour: 200 });
    expect(await failure(save(f, "other"))).toEqual(refusal("too_many_pictures"));
    await save(f, "editor");
  });

  it("is audited with the numbers before and after", async () => {
    const f = await fixture();
    await set(f, "editor", { picturesPerHour: 5 });
    await set(f, "editor", { megabytesPerDay: 40 }, 1);
    const rows = await audits(f);
    expect(rows.map(row => [row.actorId, row.entity, row.entityId, row.action])).toEqual(Array.from({ length: 2 }, () => [id(f, "admin"), "mediaPictureLimits", id(f, "editor"), "setPictureLimits"]));
    expect(rows.map(row => [JSON.parse(row.beforeJson!), JSON.parse(row.afterJson!)])).toEqual([
      [{ ...STANDARD, revision: 0 }, { picturesPerHour: 5, megabytesPerDay: null, revision: 1 }],
      [{ picturesPerHour: 5, megabytesPerDay: null, revision: 1 }, { picturesPerHour: null, megabytesPerDay: 40, revision: 2 }],
    ]);
  });

  it("writes nothing and restarts no count when the numbers are the same", async () => {
    const f = await fixture();
    expect(await set(f, "other", STANDARD)).toEqual({ revision: 0 });
    expect(await limitRows(f)).toEqual([]);
    expect(await audits(f)).toEqual([]);

    await set(f, "editor", { picturesPerHour: 2 });
    await saveTimes(f, "editor", 2);
    const before = { rows: await limitRows(f), audits: await audits(f) };
    vi.setSystemTime(Date.now() + 1000);
    expect(await set(f, "editor", { picturesPerHour: 2 }, 1)).toEqual({ revision: 1 });
    expect({ rows: await limitRows(f), audits: await audits(f) }).toEqual(before);
    expect(await failure(save(f, "editor"))).toEqual(refusal("too_many_pictures"));
  });
});

describe("what setPictureLimits refuses", () => {
  const nothingWritten = async (f: Fixture) => {
    expect(await limitRows(f)).toEqual([]);
    expect(await audits(f)).toEqual([]);
  };
  const HOURLY = "For pictures an hour, enter a whole number from 1 to 1,000, or use the standard limit.";
  const DAILY = "For MB a day, enter a whole number from 10 to 5,000, or use the standard limit.";

  it.each<[keyof Numbers, number, string]>([
    ...[0, 1001, 1.5, -1, Number.NaN, Number.POSITIVE_INFINITY].map((value): [keyof Numbers, number, string] => ["picturesPerHour", value, HOURLY]),
    ...[9, 5001, 10.5, -10, Number.NaN, Number.POSITIVE_INFINITY].map((value): [keyof Numbers, number, string] => ["megabytesPerDay", value, DAILY]),
  ])("%s of %d", async (field, value, message) => {
    const f = await fixture();
    expect(await failure(set(f, "editor", { [field]: value }))).toBe(message);
    await nothingWritten(f);
  });

  it.each<[Numbers]>([[{ picturesPerHour: 1, megabytesPerDay: 10 }], [{ picturesPerHour: 1000, megabytesPerDay: 5000 }]])("nothing at the ends of the ranges: %o", async numbers => {
    const f = await fixture();
    expect(await set(f, "editor", numbers)).toEqual({ revision: 1 });
  });

  it.each<Who>(["none", "revoked", "expired", "inactive"])("a person without working access: %s", async who => {
    const f = await fixture();
    expect(await failure(set(f, who, { picturesPerHour: 5 }))).toBe("This person doesn’t have access to Venom Media right now. Ask a Coach to give them access, then try again.");
    await nothingWritten(f);
  });

  it("a Coach", async () => {
    const f = await fixture();
    expect(await failure(set(f, "coach", { picturesPerHour: 5 }))).toBe("Coaches always have the standard picture limits. Choose someone else.");
    await nothingWritten(f);
  });

  it("an account that is gone", async () => {
    const f = await fixture();
    await f.t.run(ctx => ctx.db.delete(id(f, "editor")));
    expect(await failure(set(f, "editor", { picturesPerHour: 5 }))).toBe("We can’t find this person. Reload the page, then try again.");
    await nothingWritten(f);
  });

  it.each([0, 2])("a change made from an older or unknown view (revision %d when it is 1)", async expectedRevision => {
    const f = await fixture();
    await set(f, "editor", { picturesPerHour: 5 });
    const before = { rows: await limitRows(f), audits: await audits(f) };
    expect(await failure(set(f, "editor", { picturesPerHour: 9 }, expectedRevision))).toBe("These limits changed since you opened them. Close this and open it again, then redo your change.");
    expect({ rows: await limitRows(f), audits: await audits(f) }).toEqual(before);
  });
});

describe("who may see and change limits", () => {
  const NO_ACCESS = "You do not have access to this. Ask a Coach.";

  // The other roles and signed-out callers are in convex/mediaMatrix.test.ts; a Parent is not one of its personas.
  it.each<Who>(["parentEditor", "parentReviewer", "editor", "reviewer", "kid"])("refuses %s both functions", async who => {
    const f = await fixture();
    expect(await failure(list(f, who))).toBe(NO_ACCESS);
    expect(await failure(set(f, "other", { picturesPerHour: 5 }, 0, who))).toBe(NO_ACCESS);
    expect(await limitRows(f)).toEqual([]);
  });

  it.each<Who>(["admin", "coach"])("lets %s list and change them", async who => {
    const f = await fixture();
    expect(await set(f, "other", { picturesPerHour: 5 }, 0, who)).toEqual({ revision: 1 });
    expect((await list(f, who)).page).toContainEqual({ userId: id(f, "other"), name: "other", role: "editor", picturesPerHour: 5, megabytesPerDay: null, revision: 1 });
  });

  it("lets a Media Admin change their own, audited like any other change", async () => {
    const f = await fixture();
    expect(await set(f, "admin", { megabytesPerDay: 1000 })).toEqual({ revision: 1 });
    expect((await audits(f)).map(row => [row.actorId, row.entityId])).toEqual([[id(f, "admin"), id(f, "admin")]]);
  });

  const everyone = (f: Fixture) => ([
    ["admin", "admin"], ["editor", "editor"], ["other", "editor"], ["reviewer", "reviewer"], ["kid", "editor"], ["parentEditor", "editor"], ["parentReviewer", "reviewer"],
  ] as const).map(([name, role]) => ({ userId: id(f, name), name, role, ...STANDARD, revision: 0 }));

  it("lists the people whose access works today, with no email or other personal field", async () => {
    const f = await fixture();
    const result = await list(f);
    expect(result.isDone).toBe(true);
    expect(result.page).toEqual(everyone(f));
  });

  it.each<[string, string, string]>([
    ["their email in other capitals", "Editor@Example.INVALID", "No name saved"],
    ["some other address", "someone@example.invalid", "No name saved"],
    ["empty", "", "No name saved"],
    ["a real name", "Sam Sample", "Sam Sample"],
  ])("never lists an address as a name: a stored name that is %s", async (_name, stored, shown) => {
    const f = await fixture();
    await f.t.run(ctx => ctx.db.patch(id(f, "editor"), { name: stored }));
    expect((await list(f)).page.find(person => person.userId === id(f, "editor"))?.name).toBe(shown);
  });

  it("pages through the same people", async () => {
    const f = await fixture();
    const found: unknown[] = [];
    let cursor: string | null = null;
    for (let pages = 0; pages < 20; pages++) {
      const result: Awaited<ReturnType<typeof list>> = await list(f, "admin", 2, cursor);
      expect(result.page.length).toBeLessThanOrEqual(2);
      found.push(...result.page);
      if (result.isDone) break;
      cursor = result.continueCursor;
    }
    expect(found).toEqual(everyone(f));
  });

  it.each([0, 1.5, 51])("refuses a page of %d", async numItems => {
    const f = await fixture();
    expect(await failure(list(f, "admin", numItems))).toBe("Picture limits could not load. Reload the page and try again.");
  });
});
