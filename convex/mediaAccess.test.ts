/// <reference types="vite/client" />
import { describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { authorTeamLabel, canPhoneUpload, mediaRoleOf, type PhoneUploadSetting } from "./lib/mediaAccess";
import type { MediaRole } from "./lib/mediaValidators";
import { adultMediaView, studentMediaView, type AdultFacts, type MediaLevel, type StudentFacts } from "../src/lib/media-access";
import { ASSISTANT_OPERATIONS } from "../shared/assistant-keys";

const modules = import.meta.glob("./**/*.ts");
const NOT_COACH = "You do not have permission for this action. Ask a Coach if you need access.";
const STALE = "This account changed since you opened it. Reload to see the latest, then try again.";
const REASON = "Helps with the team photos";

type UserSpec = Partial<Pick<Doc<"appUsers">, "role" | "parentStaffAccess" | "accessRevision" | "archivedAt" | "active" | "travelLead">> & { name?: string };

/** Synthetic data only. Every user gets a sign-in row and an appUsers row. */
async function fixture() {
  const t = convexTest(schema, modules);
  async function addUser(key: string, spec: UserSpec = {}) {
    const authUserId = await t.run(ctx => ctx.db.insert("users", { email: `${key}@example.invalid` }));
    const userId = await t.run(ctx => ctx.db.insert("appUsers", { authUserId, email: `${key}@example.invalid`, name: spec.name ?? `Person ${key}`, role: spec.role ?? "mentor", travelLead: spec.travelLead ?? false, financialEdit: false, active: spec.active ?? true, ...(spec.parentStaffAccess ? { parentStaffAccess: spec.parentStaffAccess } : {}), ...(spec.accessRevision !== undefined ? { accessRevision: spec.accessRevision } : {}), ...(spec.archivedAt !== undefined ? { archivedAt: spec.archivedAt } : {}) }));
    const client = t.withIdentity({ subject: `${authUserId}|session` });
    return { userId, authUserId, client };
  }
  const coach = await addUser("coach", { role: "coach" });
  const season = await t.run(ctx => ctx.db.insert("seasons", { name: "2026-27", year: 2026, status: "active", startsAt: 1, permissionVersion: "v1", createdBy: coach.userId }));
  async function addStudent(key: string, extra: { userId?: boolean; seasonId?: Id<"seasons">; active?: boolean; subteam?: string } = {}) {
    const user = await addUser(key, { role: "student" });
    const studentId = await t.run(ctx => ctx.db.insert("students", { seasonId: extra.seasonId ?? season, ...(extra.userId === false ? {} : { userId: user.userId }), legalName: `Student ${key}`, preferredName: key, email: `${key}@example.invalid`, subteam: extra.subteam ?? "Programming", active: extra.active ?? true, travelTeam: false, roomCategoryLocked: false, allergies: { state: "unknown" }, medications: { state: "unknown" } }));
    return { ...user, studentId };
  }
  /** A Parent with staff access signed in with that role selected: a real session and operatingRoles row, as in adultBulkInvites.test.ts. viewer() then reports role "mentor". */
  async function addParentWithSession(key: string, staffAccess: "mentor" | "travelLead") {
    const user = await addUser(key, { role: "parent", parentStaffAccess: staffAccess, accessRevision: 2 });
    const session = await t.run(async ctx => {
      const sessionId = await ctx.db.insert("authSessions", { userId: user.authUserId, expirationTime: Date.now() + 86_400_000 });
      await ctx.db.insert("operatingRoles", { sessionId, userId: user.userId, role: staffAccess, accessRevision: 2 });
      return sessionId;
    });
    return { ...user, client: t.withIdentity({ subject: `${user.authUserId}|${session}` }) };
  }
  const mentor = await addUser("mentor");
  const parentStaff = await addUser("parentstaff", { role: "parent", parentStaffAccess: "mentor", accessRevision: 3 });
  const grantAdult = (userId: Id<"appUsers">, role: MediaRole, expectedRevision: number) => coach.client.mutation(api.mediaAccess.setMediaRoleForAdult, { userId, role, expectedRevision, reason: REASON });
  const roleOf = (userId: Id<"appUsers">) => t.run(ctx => mediaRoleOf(ctx, userId));
  const rows = () => t.run(ctx => ctx.db.query("mediaAccess").take(50));
  const audits = () => t.run(ctx => ctx.db.query("audit").withIndex("by_entity_and_entityId", q => q.eq("entity", "mediaAccess")).take(50));
  /** The Coach changes a Parent's staff access the way the app does, so accessRevision moves exactly as in production. */
  const setStaffAccess = async (userId: Id<"appUsers">, staffAccess: "mentor" | "travelLead" | null) => {
    const user = await t.run(ctx => ctx.db.get(userId));
    await coach.client.mutation(api.accounts.updateParentStaffAccess, { userId, expectedRevision: user?.accessRevision ?? 0, staffAccess, reason: "Staff access change" });
  };
  /** Starts a new season, the way a season change leaves the old one archived. */
  const startNewSeason = async () => {
    await t.run(async ctx => { await ctx.db.patch(season, { status: "archived" }); await ctx.db.insert("seasons", { name: "2027-28", year: 2027, status: "active", startsAt: 2, permissionVersion: "v1", createdBy: coach.userId }); });
  };
  return { t, coach, season, mentor, parentStaff, addUser, addStudent, addParentWithSession, grantAdult, roleOf, rows, audits, setStaffAccess, startNewSeason };
}

describe("Media grants: who ends up with which role", () => {
  it.each<{ target: "mentor" | "parentStaff"; role: MediaRole; resolved: MediaRole }>([
    { target: "mentor", role: "editor", resolved: "editor" },
    { target: "mentor", role: "reviewer", resolved: "reviewer" },
    { target: "mentor", role: "admin", resolved: "admin" },
    { target: "mentor", role: "none", resolved: "none" },
    { target: "parentStaff", role: "editor", resolved: "editor" },
    { target: "parentStaff", role: "reviewer", resolved: "reviewer" },
    { target: "parentStaff", role: "none", resolved: "none" },
  ])("Coach sets $target to $role, who then resolves $resolved", async ({ target, role, resolved }) => {
    const f = await fixture();
    await f.grantAdult(f[target].userId, role, 0);
    expect(await f.roleOf(f[target].userId)).toBe(resolved);
  });

  it.each<{ role: Exclude<MediaRole, "admin">; resolved: MediaRole }>([
    { role: "editor", resolved: "editor" }, { role: "reviewer", resolved: "reviewer" }, { role: "none", resolved: "none" },
  ])("Coach sets a Student to $role, who then resolves $resolved", async ({ role, resolved }) => {
    const f = await fixture();
    const student = await f.addStudent("kid");
    await f.coach.client.mutation(api.mediaAccess.setMediaRoleForStudent, { studentId: student.studentId, role, expectedRevision: 0, reason: REASON });
    expect(await f.roleOf(student.userId)).toBe(resolved);
    expect(await f.rows()).toMatchObject([{ studentId: student.studentId, seasonId: f.season }]);
  });

  it("revoking sets the role to none and keeps the one row", async () => {
    const f = await fixture();
    await f.grantAdult(f.mentor.userId, "reviewer", 0);
    await f.grantAdult(f.mentor.userId, "none", 1);
    expect(await f.roleOf(f.mentor.userId)).toBe("none");
    expect(await f.rows()).toHaveLength(1);
  });

  it("a Coach is Admin with no row, and a person with no grant is none", async () => {
    const f = await fixture();
    expect(await f.roleOf(f.coach.userId)).toBe("admin");
    expect(await f.roleOf(f.mentor.userId)).toBe("none");
    expect(await f.rows()).toHaveLength(0);
  });

  it("an inactive user resolves none even with a grant", async () => {
    const f = await fixture();
    await f.grantAdult(f.mentor.userId, "editor", 0);
    await f.t.run(ctx => ctx.db.patch(f.mentor.userId, { active: false }));
    expect(await f.roleOf(f.mentor.userId)).toBe("none");
  });

  it("a Student cannot be made Admin: the validator refuses it and nothing is written", async () => {
    const f = await fixture();
    const student = await f.addStudent("kid");
    await expect(f.coach.client.mutation(api.mediaAccess.setMediaRoleForStudent, { studentId: student.studentId, role: "admin" as "editor", expectedRevision: 0, reason: REASON })).rejects.toThrow(/Validator error: Expected one of .*"admin"/);
    expect(await f.rows()).toHaveLength(0);
  });

  it("a Student row that somehow says admin still resolves at most reviewer", async () => {
    const f = await fixture();
    const student = await f.addStudent("kid");
    await f.t.run(ctx => ctx.db.insert("mediaAccess", { userId: student.userId, role: "admin", studentId: student.studentId, seasonId: f.season, revision: 1, grantedBy: f.coach.userId, updatedAt: Date.now() }));
    expect(await f.roleOf(student.userId)).toBe("reviewer");
  });
});

describe("Media grants: who may grant", () => {
  it("refuses every non-Coach, including a non-Coach Admin, and writes nothing", async () => {
    const f = await fixture();
    const target = await f.addUser("target");
    const mentorAdmin = await f.addUser("mentoradmin");
    await f.grantAdult(mentorAdmin.userId, "admin", 0);
    expect(await f.roleOf(mentorAdmin.userId)).toBe("admin");
    const travelLead = await f.addUser("travellead", { travelLead: true });
    const kid = await f.addStudent("kid");
    const before = { rows: await f.rows(), audits: await f.audits() };
    for (const actor of [f.mentor, mentorAdmin, travelLead, f.parentStaff, kid]) {
      await expect(actor.client.mutation(api.mediaAccess.setMediaRoleForAdult, { userId: target.userId, role: "editor", expectedRevision: 0, reason: REASON })).rejects.toThrow(NOT_COACH);
      await expect(actor.client.mutation(api.mediaAccess.setMediaRoleForStudent, { studentId: kid.studentId, role: "editor", expectedRevision: 0, reason: REASON })).rejects.toThrow(NOT_COACH);
    }
    expect({ rows: await f.rows(), audits: await f.audits() }).toEqual(before);
  });

  it("refuses a Parent granting themselves, with or without staff access", async () => {
    const f = await fixture();
    const parentPlain = await f.addUser("parentplain", { role: "parent" });
    for (const parent of [f.parentStaff, parentPlain]) {
      await expect(parent.client.mutation(api.mediaAccess.setMediaRoleForAdult, { userId: parent.userId, role: "editor", expectedRevision: 0, reason: REASON })).rejects.toThrow(NOT_COACH);
    }
    expect(await f.rows()).toHaveLength(0);
  });

  it("lets the Coach give Admin to a Mentor", async () => {
    const f = await fixture();
    await f.grantAdult(f.mentor.userId, "admin", 0);
    expect(await f.mentor.client.query(api.media.access.me, {})).toEqual({ role: "admin", name: "Person mentor", userId: f.mentor.userId });
  });

  it("refuses a grant to a stored Coach with the exact message", async () => {
    const f = await fixture();
    const otherCoach = await f.addUser("coach2", { role: "coach" });
    for (const userId of [otherCoach.userId, f.coach.userId]) {
      await expect(f.grantAdult(userId, "editor", 0)).rejects.toThrow("Coaches already have full access to Venom Media. Choose a Mentor or a Parent.");
    }
    expect(await f.rows()).toHaveLength(0);
  });

  it.each([
    { name: "empty", reason: "" },
    { name: "only spaces", reason: "   " },
    { name: "over 1,000 characters", reason: "x".repeat(1001) },
  ])("refuses a reason that is $name", async ({ reason }) => {
    const f = await fixture();
    await expect(f.coach.client.mutation(api.mediaAccess.setMediaRoleForAdult, { userId: f.mentor.userId, role: "editor", expectedRevision: 0, reason })).rejects.toThrow("Enter a reason (up to 1,000 characters).");
    expect(await f.rows()).toHaveLength(0);
  });
});

describe("Media grants: revision, duplicates and audit", () => {
  it("refuses a stale expectedRevision, and 0 means no row yet", async () => {
    const f = await fixture();
    await expect(f.grantAdult(f.mentor.userId, "editor", 1)).rejects.toThrow(STALE);
    await f.grantAdult(f.mentor.userId, "editor", 0);
    await expect(f.grantAdult(f.mentor.userId, "reviewer", 0)).rejects.toThrow(STALE);
    await f.grantAdult(f.mentor.userId, "reviewer", 1);
    expect(await f.rows()).toMatchObject([{ role: "reviewer", revision: 2 }]);
  });

  it("never creates a second row for one user", async () => {
    const f = await fixture();
    for (const [index, role] of (["editor", "reviewer", "admin", "none"] as const).entries()) await f.grantAdult(f.mentor.userId, role, index);
    expect(await f.rows()).toMatchObject([{ userId: f.mentor.userId, role: "none", revision: 4 }]);
  });

  it("writes an audit row with before, after and the trimmed reason", async () => {
    const f = await fixture();
    await f.coach.client.mutation(api.mediaAccess.setMediaRoleForAdult, { userId: f.mentor.userId, role: "editor", expectedRevision: 0, reason: `  ${REASON}  ` });
    await f.grantAdult(f.mentor.userId, "reviewer", 1);
    const rows = await f.audits();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ actorId: f.coach.userId, entity: "mediaAccess", entityId: f.mentor.userId, reason: REASON });
    expect(JSON.parse(rows[0].beforeJson!)).toMatchObject({ role: "none", revision: 0 });
    expect(JSON.parse(rows[0].afterJson!)).toMatchObject({ role: "editor", revision: 1 });
    expect(JSON.parse(rows[1].beforeJson!)).toMatchObject({ role: "editor", revision: 1 });
    expect(JSON.parse(rows[1].afterJson!)).toMatchObject({ role: "reviewer", revision: 2 });
  });
});

describe("Media grants: who can be a target", () => {
  it("refuses a Parent without staff access", async () => {
    const f = await fixture();
    const parentPlain = await f.addUser("parentplain", { role: "parent" });
    await expect(f.grantAdult(parentPlain.userId, "editor", 0)).rejects.toThrow("does not have staff access");
    expect(await f.rows()).toHaveLength(0);
  });

  it("refuses Admin for a Parent with staff access, in the handler", async () => {
    const f = await fixture();
    await expect(f.grantAdult(f.parentStaff.userId, "admin", 0)).rejects.toThrow("not an Admin");
    expect(await f.rows()).toHaveLength(0);
  });

  it("caps a Parent admin row that was written directly at reviewer", async () => {
    const f = await fixture();
    await f.t.run(ctx => ctx.db.insert("mediaAccess", { userId: f.parentStaff.userId, role: "admin", seasonId: f.season, grantedAtAccessRevision: 3, revision: 1, grantedBy: f.coach.userId, updatedAt: Date.now() }));
    expect(await f.roleOf(f.parentStaff.userId)).toBe("reviewer");
  });

  it("stores the Parent's accessRevision and the active season, and treats an unset accessRevision as 0", async () => {
    const f = await fixture();
    await f.grantAdult(f.parentStaff.userId, "editor", 0);
    expect(await f.rows()).toMatchObject([{ seasonId: f.season, grantedAtAccessRevision: 3 }]);
    const fresh = await f.addUser("freshparent", { role: "parent", parentStaffAccess: "travelLead" });
    await f.grantAdult(fresh.userId, "reviewer", 0);
    expect(await f.roleOf(fresh.userId)).toBe("reviewer");
    expect((await f.rows()).find(row => row.userId === fresh.userId)?.grantedAtAccessRevision).toBe(0);
  });

  it("refuses a Student through the adult function, and an inactive account", async () => {
    const f = await fixture();
    const kid = await f.addStudent("kid");
    await expect(f.grantAdult(kid.userId, "editor", 0)).rejects.toThrow("set on the student's record");
    const gone = await f.addUser("gone", { active: false });
    await expect(f.grantAdult(gone.userId, "editor", 0)).rejects.toThrow("Reactivate it before changing its Venom Media access.");
    expect(await f.rows()).toHaveLength(0);
  });

  it.each<{ name: string; setup: (f: Awaited<ReturnType<typeof fixture>>) => Promise<Id<"students">>; message: string }>([
    { name: "a student not on this season's roster", message: "not on the current roster", setup: async f => { const old = await f.t.run(ctx => ctx.db.insert("seasons", { name: "Old", year: 2020, status: "archived", startsAt: 0, permissionVersion: "v0", createdBy: f.coach.userId })); return (await f.addStudent("kid", { seasonId: old })).studentId; } },
    { name: "an inactive student", message: "not on the current roster", setup: async f => (await f.addStudent("kid", { active: false })).studentId },
    { name: "a student with no sign-in linked", message: "does not have a sign-in yet", setup: async f => (await f.addStudent("kid", { userId: false })).studentId },
    { name: "a student whose account is inactive", message: "missing or inactive", setup: async f => { const kid = await f.addStudent("kid"); await f.t.run(ctx => ctx.db.patch(kid.userId, { active: false })); return kid.studentId; } },
  ])("refuses the Student function for $name", async ({ setup, message }) => {
    const f = await fixture();
    const studentId = await setup(f);
    await expect(f.coach.client.mutation(api.mediaAccess.setMediaRoleForStudent, { studentId, role: "editor", expectedRevision: 0, reason: REASON })).rejects.toThrow(message);
    expect(await f.rows()).toHaveLength(0);
  });
});

describe("Media grants end when their basis ends", () => {
  it("a Parent loses Media access the moment staff access is removed", async () => {
    const f = await fixture();
    await f.grantAdult(f.parentStaff.userId, "editor", 0);
    expect(await f.roleOf(f.parentStaff.userId)).toBe("editor");
    await f.setStaffAccess(f.parentStaff.userId, null);
    expect(await f.roleOf(f.parentStaff.userId)).toBe("none");
  });

  it("restoring staff access does not bring the old grant back, and a new grant does", async () => {
    const f = await fixture();
    await f.grantAdult(f.parentStaff.userId, "reviewer", 0);
    await f.setStaffAccess(f.parentStaff.userId, null);
    await f.setStaffAccess(f.parentStaff.userId, "mentor");
    expect(await f.roleOf(f.parentStaff.userId)).toBe("none");
    await f.grantAdult(f.parentStaff.userId, "reviewer", 1);
    expect(await f.roleOf(f.parentStaff.userId)).toBe("reviewer");
  });

  it("changing a Parent between Mentor and Travel Lead access ends the grant", async () => {
    const f = await fixture();
    await f.grantAdult(f.parentStaff.userId, "editor", 0);
    await f.setStaffAccess(f.parentStaff.userId, "travelLead");
    expect(await f.roleOf(f.parentStaff.userId)).toBe("none");
    await f.grantAdult(f.parentStaff.userId, "editor", 1);
    await f.setStaffAccess(f.parentStaff.userId, "mentor");
    expect(await f.roleOf(f.parentStaff.userId)).toBe("none");
  });

  it("a Parent grant ends with the season", async () => {
    const f = await fixture();
    await f.grantAdult(f.parentStaff.userId, "editor", 0);
    await f.startNewSeason();
    expect(await f.roleOf(f.parentStaff.userId)).toBe("none");
    await f.grantAdult(f.parentStaff.userId, "editor", 1);
    expect(await f.roleOf(f.parentStaff.userId)).toBe("editor");
  });

  it("a Parent with no staff access is none even if a row matches their revision and the season", async () => {
    const f = await fixture();
    const parent = await f.addUser("parentplain", { role: "parent", accessRevision: 5 });
    await f.t.run(ctx => ctx.db.insert("mediaAccess", { userId: parent.userId, role: "editor", seasonId: f.season, grantedAtAccessRevision: 5, revision: 1, grantedBy: f.coach.userId, updatedAt: Date.now() }));
    expect(await f.roleOf(parent.userId)).toBe("none");
  });

  it("a Student row pointing at someone else's roster record is none", async () => {
    const f = await fixture();
    const kid = await f.addStudent("kid");
    const other = await f.addStudent("other");
    await f.t.run(ctx => ctx.db.insert("mediaAccess", { userId: kid.userId, role: "editor", studentId: other.studentId, seasonId: f.season, revision: 1, grantedBy: f.coach.userId, updatedAt: Date.now() }));
    expect(await f.roleOf(kid.userId)).toBe("none");
  });

  it("a Student grant ends with the season, and with a removed or moved roster record", async () => {
    const f = await fixture();
    const kid = await f.addStudent("kid");
    await f.coach.client.mutation(api.mediaAccess.setMediaRoleForStudent, { studentId: kid.studentId, role: "editor", expectedRevision: 0, reason: REASON });
    const clock = vi.spyOn(Date, "now");
    try {
      const granted = (await f.rows())[0].updatedAt;
      // Deactivating a roster record (admin.updateRoster) sets archivedAt and keeps it on reactivation, so a grant made before it does not return.
      const roster = (active: boolean, expectedRevision: number) => f.coach.client.mutation(api.admin.updateRoster, { studentId: kid.studentId, expectedRevision, active, reason: "Roster change" });
      clock.mockReturnValue(granted + 10);
      await roster(false, 0);
      expect(await f.roleOf(kid.userId)).toBe("none");
      clock.mockReturnValue(granted + 15);
      await roster(true, 1);
      expect(await f.roleOf(kid.userId)).toBe("none");
      clock.mockReturnValue(granted + 20);
      await f.coach.client.mutation(api.mediaAccess.setMediaRoleForStudent, { studentId: kid.studentId, role: "editor", expectedRevision: 1, reason: REASON });
      expect(await f.roleOf(kid.userId)).toBe("editor");
    } finally { clock.mockRestore(); }
    await f.startNewSeason();
    expect(await f.roleOf(kid.userId)).toBe("none");
  });

  it("with no active season, Student and Parent grants are none, Mentor and Coach are unchanged, and nothing throws", async () => {
    const f = await fixture();
    const kid = await f.addStudent("kid");
    await f.coach.client.mutation(api.mediaAccess.setMediaRoleForStudent, { studentId: kid.studentId, role: "editor", expectedRevision: 0, reason: REASON });
    await f.grantAdult(f.parentStaff.userId, "editor", 0);
    await f.grantAdult(f.mentor.userId, "reviewer", 0);
    await f.t.run(ctx => ctx.db.patch(f.season, { status: "archived" }));
    expect(await f.roleOf(kid.userId)).toBe("none");
    expect(await f.roleOf(f.parentStaff.userId)).toBe("none");
    expect(await f.roleOf(f.mentor.userId)).toBe("reviewer");
    expect(await f.roleOf(f.coach.userId)).toBe("admin");
    expect(await f.mentor.client.query(api.media.access.me, {})).toMatchObject({ role: "reviewer" });
  });

  it("a Mentor's old grant does not return after Mentor to Coach to Mentor", async () => {
    const f = await fixture();
    await f.grantAdult(f.mentor.userId, "admin", 0);
    const edit = (role: "coach" | "mentor", expectedRevision: number) => f.coach.client.mutation(api.accounts.updateAdult, { userId: f.mentor.userId, expectedRevision, role, travelLead: false, financialEdit: false, healthExport: false, active: true, reason: "Role change" });
    await edit("coach", 0);
    expect(await f.roleOf(f.mentor.userId)).toBe("admin");
    await edit("mentor", 1);
    expect(await f.roleOf(f.mentor.userId)).toBe("none");
    await f.grantAdult(f.mentor.userId, "editor", 1);
    expect(await f.roleOf(f.mentor.userId)).toBe("editor");
  });

  it.each([
    { change: "travelLead", edit: { travelLead: true, financialEdit: false, healthExport: false } },
    { change: "financialEdit (with Travel Lead)", edit: { travelLead: true, financialEdit: true, healthExport: false } },
    { change: "healthExport (with Travel Lead)", edit: { travelLead: true, financialEdit: false, healthExport: true } },
  ])("any Coach edit of a Mentor ($change) ends their Media grant until the Coach grants again", async ({ edit }) => {
    const f = await fixture();
    await f.grantAdult(f.mentor.userId, "editor", 0);
    await f.coach.client.mutation(api.accounts.updateAdult, { userId: f.mentor.userId, expectedRevision: 0, role: "mentor", ...edit, active: true, reason: "Access edit" });
    expect(await f.roleOf(f.mentor.userId)).toBe("none");
    await f.grantAdult(f.mentor.userId, "editor", 1);
    expect(await f.roleOf(f.mentor.userId)).toBe("editor");
  });

  it("a Mentor row older than archivedAt is none even when the revision matches (the second guard)", async () => {
    const f = await fixture();
    const old = await f.addUser("oldmentor", { archivedAt: 5_000 });
    await f.t.run(ctx => ctx.db.insert("mediaAccess", { userId: old.userId, role: "editor", grantedAtAccessRevision: 0, revision: 1, grantedBy: f.coach.userId, updatedAt: 5_000 }));
    expect(await f.roleOf(old.userId)).toBe("none");
    await f.t.run(async ctx => { const row = await ctx.db.query("mediaAccess").withIndex("by_userId", q => q.eq("userId", old.userId)).unique(); if (row) await ctx.db.patch(row._id, { updatedAt: 5_001 }); });
    expect(await f.roleOf(old.userId)).toBe("editor");
  });

  it("a reactivated adult is none until a new grant is made", async () => {
    const f = await fixture();
    const clock = vi.spyOn(Date, "now");
    try {
      clock.mockReturnValue(1_000);
      await f.grantAdult(f.mentor.userId, "editor", 0);
      const access = { role: "mentor" as const, travelLead: false, financialEdit: false, healthExport: false };
      clock.mockReturnValue(2_000);
      await f.coach.client.mutation(api.accounts.updateAdult, { userId: f.mentor.userId, expectedRevision: 0, ...access, active: false, reason: "Left the team" });
      clock.mockReturnValue(3_000);
      await f.coach.client.mutation(api.accounts.updateAdult, { userId: f.mentor.userId, expectedRevision: 1, ...access, active: true, reason: "Came back" });
      expect(await f.roleOf(f.mentor.userId)).toBe("none");
      clock.mockReturnValue(4_000);
      await f.grantAdult(f.mentor.userId, "editor", 1);
      expect(await f.roleOf(f.mentor.userId)).toBe("editor");
    } finally { clock.mockRestore(); }
  });
});

describe("Media: me", () => {
  it("tells a signed-in person with no grant they are none, and others their role", async () => {
    const f = await fixture();
    expect(await f.mentor.client.query(api.media.access.me, {})).toEqual({ role: "none", name: "Person mentor", userId: f.mentor.userId });
    await f.grantAdult(f.mentor.userId, "reviewer", 0);
    expect(await f.mentor.client.query(api.media.access.me, {})).toEqual({ role: "reviewer", name: "Person mentor", userId: f.mentor.userId });
    expect(await f.coach.client.query(api.media.access.me, {})).toEqual({ role: "admin", name: "Person coach", userId: f.coach.userId });
  });

  it("refuses someone who is not signed in", async () => {
    const f = await fixture();
    await expect(f.t.query(api.media.access.me, {})).rejects.toThrow("not signed in");
  });
});

describe("Media: listForCoach", () => {
  it("lists name, stored role, effective role and season for the Coach only, one page at a time", async () => {
    const f = await fixture();
    await f.grantAdult(f.mentor.userId, "editor", 0);
    await f.grantAdult(f.parentStaff.userId, "reviewer", 0);
    await f.setStaffAccess(f.parentStaff.userId, null);
    const first = await f.coach.client.query(api.mediaAccess.listForCoach, { paginationOpts: { numItems: 1, cursor: null } });
    expect(first.page).toHaveLength(1);
    const all = await f.coach.client.query(api.mediaAccess.listForCoach, { paginationOpts: { numItems: 10, cursor: null } });
    expect(all.page).toEqual([
      { userId: f.mentor.userId, name: "Person mentor", role: "editor", effectiveRole: "editor", revision: 1, seasonName: null },
      { userId: f.parentStaff.userId, name: "Person parentstaff", role: "reviewer", effectiveRole: "none", revision: 1, seasonName: "2026-27" },
    ]);
    await expect(f.mentor.client.query(api.mediaAccess.listForCoach, { paginationOpts: { numItems: 10, cursor: null } })).rejects.toThrow(NOT_COACH);
  });

  it("shows effectiveRole none for a Parent and a Student whose grant is from an earlier season", async () => {
    const f = await fixture();
    const kid = await f.addStudent("kid");
    await f.grantAdult(f.parentStaff.userId, "editor", 0);
    await f.coach.client.mutation(api.mediaAccess.setMediaRoleForStudent, { studentId: kid.studentId, role: "editor", expectedRevision: 0, reason: REASON });
    await f.grantAdult(f.mentor.userId, "editor", 0);
    await f.startNewSeason();
    const all = await f.coach.client.query(api.mediaAccess.listForCoach, { paginationOpts: { numItems: 10, cursor: null } });
    expect(all.page.map(row => [row.name, row.role, row.effectiveRole])).toEqual([["Person parentstaff", "editor", "none"], ["Person kid", "editor", "none"], ["Person mentor", "editor", "editor"]]);
  });

  it.each([{ numItems: 1000 }, { numItems: 51 }, { numItems: 0 }])("refuses a page size of $numItems", async ({ numItems }) => {
    const f = await fixture();
    await expect(f.coach.client.query(api.mediaAccess.listForCoach, { paginationOpts: { numItems, cursor: null } })).rejects.toThrow("could not load");
  });

  it("accepts the largest page size, 50", async () => {
    const f = await fixture();
    expect((await f.coach.client.query(api.mediaAccess.listForCoach, { paginationOpts: { numItems: 50, cursor: null } })).page).toEqual([]);
  });
});

describe("canPhoneUpload (mediaSettings.phoneUpload)", () => {
  type Who = "coach" | "mentor" | "parentWithGrant" | "student";
  const stored: Record<Who, Pick<Doc<"appUsers">, "role" | "parentStaffAccess">> = {
    coach: { role: "coach" }, mentor: { role: "mentor" }, parentWithGrant: { role: "parent", parentStaffAccess: "mentor" }, student: { role: "student" },
  };
  it.each<{ who: Who; mediaRole: MediaRole; setting: PhoneUploadSetting; allowed: boolean }>([
    { who: "mentor", mediaRole: "editor", setting: "editors", allowed: true },
    { who: "mentor", mediaRole: "reviewer", setting: "editors", allowed: true },
    { who: "mentor", mediaRole: "editor", setting: "reviewers", allowed: false },
    { who: "mentor", mediaRole: "reviewer", setting: "reviewers", allowed: true },
    { who: "mentor", mediaRole: "admin", setting: "reviewers", allowed: true },
    { who: "mentor", mediaRole: "editor", setting: "adults", allowed: true },
    { who: "mentor", mediaRole: "none", setting: "adults", allowed: false },
    { who: "mentor", mediaRole: "none", setting: "editors", allowed: false },
    { who: "coach", mediaRole: "admin", setting: "editors", allowed: true },
    { who: "coach", mediaRole: "admin", setting: "reviewers", allowed: true },
    { who: "coach", mediaRole: "admin", setting: "adults", allowed: true },
    // Parent with a valid grant (a Parent without one resolves to "none"):
    { who: "parentWithGrant", mediaRole: "editor", setting: "editors", allowed: true },
    { who: "parentWithGrant", mediaRole: "editor", setting: "reviewers", allowed: false },
    { who: "parentWithGrant", mediaRole: "reviewer", setting: "reviewers", allowed: true },
    { who: "parentWithGrant", mediaRole: "editor", setting: "adults", allowed: true },
    { who: "parentWithGrant", mediaRole: "none", setting: "adults", allowed: false },
    // Students: allowed only where the setting lets Editors or Reviewers in, never under "adults".
    { who: "student", mediaRole: "editor", setting: "editors", allowed: true },
    { who: "student", mediaRole: "reviewer", setting: "reviewers", allowed: true },
    { who: "student", mediaRole: "editor", setting: "adults", allowed: false },
    { who: "student", mediaRole: "reviewer", setting: "adults", allowed: false },
    { who: "student", mediaRole: "none", setting: "editors", allowed: false },
  ])("$who with Media role $mediaRole under $setting: $allowed", ({ who, mediaRole, setting, allowed }) => {
    expect(canPhoneUpload(stored[who], mediaRole, setting)).toBe(allowed);
  });
});

describe("mediaRoleOf takes no season from its caller", () => {
  it("does not compile with a season argument, and ignores one at runtime", async () => {
    const f = await fixture();
    await f.grantAdult(f.parentStaff.userId, "editor", 0);
    await f.startNewSeason();
    // @ts-expect-error mediaRoleOf accepts no season; a stale season must not be able to revive an expired grant
    const role = await f.t.run(ctx => mediaRoleOf(ctx, f.parentStaff.userId, { id: f.season }));
    expect(role).toBe("none");
  });
});

describe("authorTeamLabel", () => {
  const student = { _id: "kid" as Id<"appUsers">, role: "student" as const };
  const childRecord = { userId: "kid" as Id<"appUsers">, subteam: "Programming" };
  it.each([
    { name: "a Student gets their own subteam", stored: student, record: childRecord, label: "Programming" },
    { name: "a Student with no record gets none", stored: student, record: undefined, label: undefined },
    { name: "a Student is never given another student's subteam", stored: student, record: { userId: "other" as Id<"appUsers">, subteam: "Mechanical" }, label: undefined },
    { name: "a Parent gets none, even when given their child's record", stored: { _id: "kid" as Id<"appUsers">, role: "parent" as const }, record: childRecord, label: undefined },
    { name: "a Mentor gets none", stored: { _id: "kid" as Id<"appUsers">, role: "mentor" as const }, record: childRecord, label: undefined },
    { name: "a Coach gets none", stored: { _id: "kid" as Id<"appUsers">, role: "coach" as const }, record: childRecord, label: undefined },
  ])("$name", ({ stored, record, label }) => {
    expect(authorTeamLabel(stored, record)).toBe(label);
  });
});

describe("Media: taking access away is always allowed when there is a row to clear", () => {
  type F = Awaited<ReturnType<typeof fixture>>;

  // Each state is one the person can end up in after a grant was made. Revoke must work; a new grant must still be refused.
  it.each<{ state: string; setup: (f: F) => Promise<void>; grantMessage: string }>([
    { state: "a Mentor who became a Coach", grantMessage: "Coaches already have full access", setup: async f => { await f.coach.client.mutation(api.accounts.updateAdult, { userId: f.mentor.userId, expectedRevision: 0, role: "coach", travelLead: false, financialEdit: false, healthExport: false, active: true, reason: "Promoted" }); } },
    { state: "an inactive adult", grantMessage: "This account is inactive", setup: async f => { await f.t.run(ctx => ctx.db.patch(f.mentor.userId, { active: false })); } },
  ])("adult function, $state: revoke works, a new grant is refused", async ({ setup, grantMessage }) => {
    const f = await fixture();
    await f.grantAdult(f.mentor.userId, "editor", 0);
    await setup(f);
    await expect(f.grantAdult(f.mentor.userId, "reviewer", 1)).rejects.toThrow(grantMessage);
    await f.grantAdult(f.mentor.userId, "none", 1);
    expect(await f.rows()).toMatchObject([{ userId: f.mentor.userId, role: "none", revision: 2 }]);
    const rows = await f.audits();
    expect(rows).toHaveLength(2);
    expect(JSON.parse(rows[1].beforeJson!)).toMatchObject({ role: "editor", revision: 1 });
    expect(JSON.parse(rows[1].afterJson!)).toMatchObject({ role: "none", revision: 2 });
    expect(rows[1]).toMatchObject({ reason: REASON, actorId: f.coach.userId, entityId: f.mentor.userId });
  });

  it("adult function, a Parent who lost staff access: revoke works, a new grant is refused", async () => {
    const f = await fixture();
    await f.grantAdult(f.parentStaff.userId, "editor", 0);
    await f.setStaffAccess(f.parentStaff.userId, null);
    await expect(f.grantAdult(f.parentStaff.userId, "reviewer", 1)).rejects.toThrow("does not have staff access");
    await f.grantAdult(f.parentStaff.userId, "none", 1);
    expect(await f.rows()).toMatchObject([{ role: "none", revision: 2 }]);
    expect(await f.audits()).toHaveLength(2);
  });

  it.each([{ role: "none" as const }, { role: "editor" as const }])("adult function refuses a Student target even with a row ($role)", async ({ role }) => {
    const f = await fixture();
    const kid = await f.addStudent("kid");
    await f.coach.client.mutation(api.mediaAccess.setMediaRoleForStudent, { studentId: kid.studentId, role: "editor", expectedRevision: 0, reason: REASON });
    await expect(f.grantAdult(kid.userId, role, 1)).rejects.toThrow("set on the student's record");
    expect(await f.rows()).toMatchObject([{ role: "editor", revision: 1 }]);
  });

  it("revoking with no row still follows the target rules (a Coach is refused)", async () => {
    const f = await fixture();
    await expect(f.grantAdult(f.coach.userId, "none", 0)).rejects.toThrow("Coaches already have full access");
    expect(await f.rows()).toHaveLength(0);
  });

  it.each<{ state: string; setup: (f: F, kid: { userId: Id<"appUsers">; studentId: Id<"students"> }) => Promise<void>; grantMessage: string }>([
    { state: "the roster record is inactive", grantMessage: "not on the current roster", setup: async (f, kid) => { await f.t.run(ctx => ctx.db.patch(kid.studentId, { active: false })); } },
    { state: "a new season has started", grantMessage: "not on the current roster", setup: async f => { await f.startNewSeason(); } },
    { state: "their sign-in is inactive", grantMessage: "missing or inactive", setup: async (f, kid) => { await f.t.run(ctx => ctx.db.patch(kid.userId, { active: false })); } },
  ])("student function, when $state: revoke works, a new grant is refused", async ({ setup, grantMessage }) => {
    const f = await fixture();
    const kid = await f.addStudent("kid");
    const call = (role: "none" | "editor" | "reviewer", expectedRevision: number) => f.coach.client.mutation(api.mediaAccess.setMediaRoleForStudent, { studentId: kid.studentId, role, expectedRevision, reason: REASON });
    await call("editor", 0);
    await setup(f, kid);
    // The "new season" case has the old roster record in the old season, so the grant is refused for that reason too.
    await expect(call("reviewer", 1)).rejects.toThrow(grantMessage === "missing or inactive" ? grantMessage : "not on the current roster");
    await call("none", 1);
    expect(await f.rows()).toMatchObject([{ userId: kid.userId, role: "none", revision: 2 }]);
    expect(await f.audits()).toHaveLength(2);
  });

  it("student function: the off-roster revoke needs a Student row, so a non-student row on that sign-in is refused", async () => {
    const f = await fixture();
    const kid = await f.addStudent("kid", { active: false });
    await f.t.run(ctx => ctx.db.insert("mediaAccess", { userId: kid.userId, role: "editor", revision: 1, grantedBy: f.coach.userId, updatedAt: Date.now() }));
    await expect(f.coach.client.mutation(api.mediaAccess.setMediaRoleForStudent, { studentId: kid.studentId, role: "none", expectedRevision: 1, reason: REASON })).rejects.toThrow("not on the current roster");
    expect(await f.rows()).toMatchObject([{ role: "editor", revision: 1 }]);
    expect(await f.audits()).toHaveLength(0);
  });

  it("student function, a record with no sign-in or no row is still refused", async () => {
    const f = await fixture();
    const noSignIn = await f.addStudent("nosignin", { userId: false });
    const noRow = await f.addStudent("norow", { active: false });
    for (const studentId of [noSignIn.studentId, noRow.studentId]) {
      await expect(f.coach.client.mutation(api.mediaAccess.setMediaRoleForStudent, { studentId, role: "none", expectedRevision: 0, reason: REASON })).rejects.toThrow(/does not have a sign-in yet|not on the current roster/);
    }
    expect(await f.rows()).toHaveLength(0);
  });
});

describe("Media: statusForPeople (what the Coach screens show)", () => {
  it("answers for people with and without a grant, in the order asked, with the revision the set functions need", async () => {
    const f = await fixture();
    await f.grantAdult(f.mentor.userId, "reviewer", 0);
    await f.grantAdult(f.mentor.userId, "none", 1);
    await f.grantAdult(f.mentor.userId, "editor", 2);
    const bare = await f.addUser("bare");
    const answer = await f.coach.client.query(api.mediaAccess.statusForPeople, { userIds: [bare.userId, f.mentor.userId, f.coach.userId], studentIds: [] });
    expect(answer.users).toEqual([
      { userId: bare.userId, role: "none", effectiveRole: "none", revision: 0 },
      { userId: f.mentor.userId, role: "editor", effectiveRole: "editor", revision: 3 },
      { userId: f.coach.userId, role: "none", effectiveRole: "admin", revision: 0 },
    ]);
  });

  it("shows a grant that ended as stored but not effective: access settings changed, new season, staff access removed", async () => {
    const f = await fixture();
    await f.grantAdult(f.mentor.userId, "admin", 0);
    await f.grantAdult(f.parentStaff.userId, "editor", 0);
    await f.t.run(async ctx => { await ctx.db.patch(f.mentor.userId, { accessRevision: 5 }); });
    await f.startNewSeason();
    const answer = await f.coach.client.query(api.mediaAccess.statusForPeople, { userIds: [f.mentor.userId, f.parentStaff.userId], studentIds: [] });
    expect(answer.users.map(row => [row.role, row.effectiveRole, row.revision])).toEqual([["admin", "none", 1], ["editor", "none", 1]]);
    // The set function accepts the revision this query handed out, so a screen can give the access again.
    await f.grantAdult(f.mentor.userId, "admin", answer.users[0].revision);
    expect(await f.roleOf(f.mentor.userId)).toBe("admin");
  });

  it("answers for a student from the student's own sign-in: no sign-in, no grant, a grant, an ended grant, and a row that is not a Student grant", async () => {
    const f = await fixture();
    const unlinked = await f.addStudent("unlinked", { userId: false });
    const plain = await f.addStudent("plain");
    const granted = await f.addStudent("granted");
    await f.coach.client.mutation(api.mediaAccess.setMediaRoleForStudent, { studentId: granted.studentId, role: "reviewer", expectedRevision: 0, reason: REASON });
    const stray = await f.addStudent("stray");
    await f.t.run(ctx => ctx.db.insert("mediaAccess", { userId: stray.userId, role: "editor", revision: 4, grantedBy: f.coach.userId, updatedAt: Date.now() }));
    const ask = () => f.coach.client.query(api.mediaAccess.statusForPeople, { userIds: [], studentIds: [unlinked.studentId, plain.studentId, granted.studentId, stray.studentId] });
    expect((await ask()).students).toEqual([
      { studentId: unlinked.studentId, role: "none", effectiveRole: "none", revision: 0 },
      { studentId: plain.studentId, role: "none", effectiveRole: "none", revision: 0 },
      { studentId: granted.studentId, role: "reviewer", effectiveRole: "reviewer", revision: 1 },
      { studentId: stray.studentId, role: "none", effectiveRole: "none", revision: 4 },
    ]);
    await f.startNewSeason();
    expect((await ask()).students[2]).toEqual({ studentId: granted.studentId, role: "reviewer", effectiveRole: "none", revision: 1 });
  });

  it("counts a grant as a record's own only when it is bound to that record: an earlier season's record of the same student shows none", async () => {
    const f = await fixture();
    const kid = await f.addStudent("kid");
    await f.coach.client.mutation(api.mediaAccess.setMediaRoleForStudent, { studentId: kid.studentId, role: "editor", expectedRevision: 0, reason: REASON });
    // The same sign-in also has an archived record from an earlier season.
    const oldSeason = await f.t.run(ctx => ctx.db.insert("seasons", { name: "2025-26", year: 2025, status: "archived", startsAt: 0, permissionVersion: "v1", createdBy: f.coach.userId }));
    const oldRecord = await f.t.run(ctx => ctx.db.insert("students", { seasonId: oldSeason, userId: kid.userId, legalName: "Student kid", preferredName: "kid", email: "kid@example.invalid", subteam: "Programming", active: false, travelTeam: false, roomCategoryLocked: false, allergies: { state: "unknown" }, medications: { state: "unknown" } }));
    const answer = await f.coach.client.query(api.mediaAccess.statusForPeople, { userIds: [], studentIds: [kid.studentId, oldRecord] });
    expect(answer.students).toEqual([
      { studentId: kid.studentId, role: "editor", effectiveRole: "editor", revision: 1 },
      { studentId: oldRecord, role: "none", effectiveRole: "none", revision: 1 },
    ]);
  });

  it("refuses everyone but a Coach, and a list of more than 50 people, with plain messages", async () => {
    const f = await fixture();
    await expect(f.mentor.client.query(api.mediaAccess.statusForPeople, { userIds: [f.mentor.userId], studentIds: [] })).rejects.toThrow(NOT_COACH);
    await expect(f.t.query(api.mediaAccess.statusForPeople, { userIds: [], studentIds: [] })).rejects.toThrow("You are not signed in");
    const many = Array.from({ length: 51 }, () => f.mentor.userId);
    await expect(f.coach.client.query(api.mediaAccess.statusForPeople, { userIds: many, studentIds: [] })).rejects.toThrow("could not load");
    await expect(f.coach.client.query(api.mediaAccess.statusForPeople, { userIds: many.slice(0, 50), studentIds: [] })).resolves.toMatchObject({ users: expect.any(Array) });
  });
});

describe("Media: the Coach screens offer exactly the levels the server accepts", () => {
  type Fix = Awaited<ReturnType<typeof fixture>>;
  type Case =
    | { name: string; adult: (f: Fix) => Promise<{ userId: Id<"appUsers">; facts: AdultFacts }> }
    | { name: string; student: (f: Fix) => Promise<{ studentId: Id<"students">; facts: StudentFacts }> };
  const put = (f: Fix, userId: Id<"appUsers">, role: MediaRole, extra: { seasonId?: Id<"seasons">; studentId?: Id<"students">; grantedAtAccessRevision?: number } = {}) =>
    f.t.run(ctx => ctx.db.insert("mediaAccess", { userId, role, revision: 1, grantedBy: f.coach.userId, updatedAt: Date.now(), ...extra }));
  const adult = (kind: AdultFacts["kind"], active: boolean, staffAccess?: boolean): AdultFacts => ({ kind, active, ...(staffAccess === undefined ? {} : { staffAccess }) });
  /** A Parent or Mentor with the given stored grant. */
  const person = (role: "mentor" | "parent", spec: { staff?: boolean; active?: boolean; grant?: MediaRole; bump?: boolean }) => async (f: Fix) => {
    const user = await f.addUser(`p-${Math.random().toString(36).slice(2, 8)}`, { role, active: true, ...(spec.staff ? { parentStaffAccess: "mentor" as const } : {}) });
    if (spec.grant) await put(f, user.userId, spec.grant, { grantedAtAccessRevision: 0, ...(role === "parent" ? { seasonId: f.season } : {}) });
    if (spec.bump) await f.t.run(ctx => ctx.db.patch(user.userId, { accessRevision: 5 }));
    if (spec.active === false) await f.t.run(ctx => ctx.db.patch(user.userId, { active: false }));
    return { userId: user.userId, facts: adult(role, spec.active !== false, role === "parent" ? spec.staff === true : undefined) };
  };
  const pupil = (spec: { signIn?: boolean; signInActive?: boolean; rosterActive?: boolean; grant?: "editor"; ended?: boolean }) => async (f: Fix) => {
    const kid = await f.addStudent(`s-${Math.random().toString(36).slice(2, 8)}`, { userId: spec.signIn !== false });
    if (spec.grant && spec.signIn !== false) await f.coach.client.mutation(api.mediaAccess.setMediaRoleForStudent, { studentId: kid.studentId, role: spec.grant, expectedRevision: 0, reason: REASON });
    if (spec.ended) await f.t.run(ctx => ctx.db.patch(kid.studentId, { archivedAt: Date.now() + 10_000 }));
    if (spec.rosterActive === false) await f.t.run(ctx => ctx.db.patch(kid.studentId, { active: false }));
    if (spec.signInActive === false) await f.t.run(ctx => ctx.db.patch(kid.userId, { active: false }));
    return { studentId: kid.studentId, facts: { rosterActive: spec.rosterActive !== false, signIn: spec.signIn === false ? "unlinked" : "linked", signInAccess: spec.signIn === false ? "unknown" : spec.signInActive === false ? "inactive" : "active" } as StudentFacts };
  };
  // The Coach with a leftover stored grant is left out on purpose: the screen shows "Full access (Coach)" with no button, though the server would still clear the old row.
  const cases: Case[] = [
    { name: "Mentor, no access", adult: person("mentor", {}) },
    { name: "Mentor, Editor", adult: person("mentor", { grant: "editor" }) },
    { name: "Mentor, grant ended", adult: person("mentor", { grant: "admin", bump: true }) },
    { name: "inactive Mentor, no access", adult: person("mentor", { active: false }) },
    { name: "inactive Mentor, old grant", adult: person("mentor", { grant: "editor", active: false }) },
    { name: "Parent with staff access, no access", adult: person("parent", { staff: true }) },
    { name: "Parent with staff access, Reviewer", adult: person("parent", { staff: true, grant: "reviewer" }) },
    { name: "Parent without staff access", adult: person("parent", {}) },
    { name: "Parent without staff access, old grant", adult: person("parent", { grant: "reviewer" }) },
    { name: "inactive Parent with staff access", adult: person("parent", { staff: true, active: false }) },
    { name: "Coach", adult: async f => ({ userId: f.coach.userId, facts: adult("coach", true) }) },
    { name: "student on the roster with a sign-in", student: pupil({}) },
    { name: "student with Editor", student: pupil({ grant: "editor" }) },
    { name: "student whose grant ended", student: pupil({ grant: "editor", ended: true }) },
    { name: "archived student", student: pupil({ rosterActive: false }) },
    { name: "archived student with access", student: pupil({ grant: "editor", rosterActive: false }) },
    { name: "student with no sign-in yet", student: pupil({ signIn: false }) },
    { name: "student whose sign-in is turned off", student: pupil({ signInActive: false }) },
    { name: "student whose sign-in is turned off, with access", student: pupil({ grant: "editor", signInActive: false }) },
  ];
  const levels: MediaLevel[] = ["none", "editor", "reviewer", "admin"];
  const runs = cases.flatMap(c => levels.map(level => ({ c, level })));
  it.each(runs)("$c.name: $level", async ({ c, level }) => {
    const f = await fixture();
    if ("adult" in c) {
      const { userId, facts } = await c.adult(f);
      const status = (await f.coach.client.query(api.mediaAccess.statusForPeople, { userIds: [userId], studentIds: [] })).users[0];
      const offered = adultMediaView(facts, status).options.includes(level);
      const accepted = await f.coach.client.mutation(api.mediaAccess.setMediaRoleForAdult, { userId, role: level, expectedRevision: status.revision, reason: REASON }).then(() => true, () => false);
      expect(accepted).toBe(offered);
    } else {
      const { studentId, facts } = await c.student(f);
      const status = (await f.coach.client.query(api.mediaAccess.statusForPeople, { userIds: [], studentIds: [studentId] })).students[0];
      const offered = studentMediaView(facts, status).options.includes(level);
      const accepted = await f.coach.client.mutation(api.mediaAccess.setMediaRoleForStudent, { studentId, role: level as "none", expectedRevision: status.revision, reason: REASON }).then(() => true, () => false);
      expect(accepted).toBe(offered);
    }
  });
});

describe("Media: a Parent signed in with a staff role selected", () => {
  it.each(["mentor", "travelLead"] as const)("is a Reviewer through me, cannot grant or list, and stays capped at Reviewer (%s)", async staff => {
    const f = await fixture();
    const parent = await f.addParentWithSession(`parent-${staff}`, staff);
    const kid = await f.addStudent("kid");
    // The session really carries the staff role (viewer() reports Mentor, and Travel Lead for that selection).
    const seen = await parent.client.query(api.app.viewer, {});
    expect(seen.user).toMatchObject({ role: "mentor", travelLead: staff === "travelLead" });
    await f.grantAdult(parent.userId, "reviewer", 0);
    expect(await parent.client.query(api.media.access.me, {})).toMatchObject({ role: "reviewer" });
    await expect(parent.client.mutation(api.mediaAccess.setMediaRoleForAdult, { userId: f.mentor.userId, role: "editor", expectedRevision: 0, reason: REASON })).rejects.toThrow(NOT_COACH);
    await expect(parent.client.mutation(api.mediaAccess.setMediaRoleForStudent, { studentId: kid.studentId, role: "editor", expectedRevision: 0, reason: REASON })).rejects.toThrow(NOT_COACH);
    await expect(parent.client.query(api.mediaAccess.listForCoach, { paginationOpts: { numItems: 5, cursor: null } })).rejects.toThrow(NOT_COACH);
    await expect(parent.client.query(api.mediaAccess.statusForPeople, { userIds: [f.mentor.userId], studentIds: [] })).rejects.toThrow(NOT_COACH);
    await f.t.run(async ctx => { const row = await ctx.db.query("mediaAccess").withIndex("by_userId", q => q.eq("userId", parent.userId)).unique(); if (row) await ctx.db.patch(row._id, { role: "admin" }); });
    expect(await parent.client.query(api.media.access.me, {})).toMatchObject({ role: "reviewer" });
  });

  it("a Parent with staff access and a plain session gets the granted role through me", async () => {
    const f = await fixture();
    await f.grantAdult(f.parentStaff.userId, "editor", 0);
    expect(await f.parentStaff.client.query(api.media.access.me, {})).toEqual({ role: "editor", name: "Person parentstaff", userId: f.parentStaff.userId });
  });
});

describe("Media: the Coach assistant key", () => {
  it("has no operation whose name starts with media, so it cannot reach Media grants without a deliberate change", () => {
    expect(Object.keys(ASSISTANT_OPERATIONS).filter(name => name.toLowerCase().startsWith("media"))).toEqual([]);
  });
});
