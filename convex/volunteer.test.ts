/// <reference types="vite/client" />
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTest } from "../testUtils";
import { zonedWallTimeToUtc } from "../shared/chicago-time";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { notifyEventScheduleChange } from "./lib/notificationTriggers";
import { digestSummary } from "./notificationDigest";
import { addDays, todayKeyAt } from "./lib/volunteerSlots";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const HOUR = 3_600_000, DAY = 24 * HOUR;

/**
 * Synthetic people. Parents A and B are linked to current students; "old" is linked to an inactive student, "other" to a student of
 * another season; "staffParent" is a Parent with Mentor access and "leadParent" one with Travel Lead access, both linked to a current student.
 */
async function fixture() {
  const t = createTest(schema, modules);
  const ids = await t.run(async ctx => {
    const account = async (name: string, role: "coach" | "mentor" | "parent" | "student", extra: { travelLead?: boolean; parentStaffAccess?: "mentor" | "travelLead" } = {}) => {
      const auth = await ctx.db.insert("users", { email: `${name.replace(/ /g, "")}@synthetic.test`, name });
      const user = await ctx.db.insert("appUsers", { authUserId: auth, email: `${name.replace(/ /g, "")}@synthetic.test`, name, role, travelLead: extra.travelLead ?? false, financialEdit: false, active: true, ...(extra.parentStaffAccess ? { parentStaffAccess: extra.parentStaffAccess } : {}) });
      const session = await ctx.db.insert("authSessions", { userId: auth, expirationTime: Date.now() + 30 * DAY });
      return { auth, user, session };
    };
    const coach = await account("Coach Casey", "coach");
    const lead = await account("Lead Lee", "mentor", { travelLead: true });
    const mentor = await account("Mentor Max", "mentor");
    const studentAccount = await account("Student Sam", "student");
    const people = {
      parentA: await account("Parent Avery", "parent"), parentB: await account("Parent Blake", "parent"), parentOld: await account("Parent Old", "parent"),
      parentOther: await account("Parent Other", "parent"), staffParent: await account("Parent Staffer", "parent", { parentStaffAccess: "mentor" }),
      leadParent: await account("Parent Leader", "parent", { parentStaffAccess: "travelLead" }), unlinked: await account("Parent Unlinked", "parent"),
    };
    // A stored season end well ahead, so lists in these tests never meet the end of May.
    const season = await ctx.db.insert("seasons", { name: "Synthetic", year: 2026, status: "active", startsAt: 0, endsAt: Date.now() + 400 * DAY, permissionVersion: "DRAFT", createdBy: coach.user });
    const oldSeason = await ctx.db.insert("seasons", { name: "Old", year: 2025, status: "archived", startsAt: 0, permissionVersion: "DRAFT", createdBy: coach.user });
    const student = async (name: string, seasonId: Id<"seasons">, active = true, userId?: Id<"appUsers">) => await ctx.db.insert("students", { seasonId, ...(userId ? { userId } : {}), legalName: name, preferredName: name, email: `${name.replace(/ /g, "")}@synthetic.test`, subteam: "Other", active, travelTeam: false, roomCategoryLocked: false, allergies: { state: "none" }, medications: { state: "none" } });
    const link = async (parent: { user: Id<"appUsers"> }, studentId: Id<"students">) => await ctx.db.insert("familyLinks", { parentUserId: parent.user, studentId, seasonId: (await ctx.db.get(studentId))!.seasonId, active: true, createdBy: coach.user });
    const sam = await student("Student Sam", season, true, studentAccount.user);
    await link(people.parentA, sam);
    await link(people.parentB, await student("Student Bea", season));
    await link(people.parentOld, await student("Student Inactive", season, false));
    await link(people.parentOther, await student("Student Earlier", oldSeason));
    await link(people.staffParent, await student("Student Cy", season));
    await link(people.leadParent, await student("Student Dee", season));
    return { coach, lead, mentor, studentAccount, ...people, season };
  });
  const as = (p: { auth: Id<"users">; session: Id<"authSessions"> }) => t.withIdentity({ subject: `${p.auth}|${p.session}` });
  const who = {
    coach: as(ids.coach), lead: as(ids.lead), mentor: as(ids.mentor), student: as(ids.studentAccount), parentA: as(ids.parentA), parentB: as(ids.parentB), parentOld: as(ids.parentOld),
    parentOther: as(ids.parentOther), staffParent: as(ids.staffParent), leadParent: as(ids.leadParent), unlinked: as(ids.unlinked),
  };
  const asOf = () => Date.now();
  /** A list with one slot per day from tomorrow for a week (all days chosen), `families` per slot. */
  const makeList = async (families = 2, caller = who.coach, title = "Snacks for build night") => {
    const today = todayKeyAt(Date.now());
    return await caller.mutation(api.volunteerStaff.createList, { title, place: "Build site", note: "Bring something nut free.", startDate: addDays(today, 1), endDate: addDays(today, 7), repeat: "chosenDays", weekdays: [0, 1, 2, 3, 4, 5, 6], familiesPerSlot: families });
  };
  const slotsOf = async (jobId: Id<"volunteerJobs">) => (await who.coach.query(api.volunteerStaff.getList, { jobId })).slots;
  // The background "new spots" notice is left out unless asked for: it arrives on its own schedule, so most tests should not depend on it.
  const notices = async (userId: Id<"appUsers">, withNew = false) => (await t.run(async ctx => await ctx.db.query("notifications").withIndex("by_userId_and_createdAt", q => q.eq("userId", userId)).take(50))).filter(n => withNew || !(n.title.startsWith("Help needed:") || n.title === "New volunteer spots"));
  const addEvent = async (over: Record<string, unknown> = {}) => await t.run(async ctx => {
    const startsAt = Date.now() + 10 * DAY;
    return await ctx.db.insert("events", { seasonId: ids.season, name: "Field Build Day", type: "Team", startsAt, endsAt: startsAt + 8 * HOUR, destination: "Build site", travel: "Own", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false, archived: false, ...over });
  });
  return { t, ids, who, asOf, makeList, slotsOf, notices, addEvent };
}

describe("who can sign up", () => {
  it.each([
    ["a Student", "student"],
    ["a Mentor who is not a Parent", "mentor"],
    ["a Coach", "coach"],
    ["a Parent whose only student is not on this season’s roster", "parentOld"],
    ["a Parent whose only student is on an earlier season", "parentOther"],
    ["a Parent with no linked student", "unlinked"],
  ] as const)("refuses %s", async (_name, key) => {
    const f = await fixture();
    const { jobId } = await f.makeList();
    const [first] = await f.slotsOf(jobId);
    await expect(f.who[key].mutation(api.volunteer.signUp, { slotIds: [first.slotId] })).rejects.toThrow("Only a Parent of a current student");
    await expect(f.who[key].query(api.volunteer.openJobs, { asOf: f.asOf() })).rejects.toThrow("Only a Parent of a current student");
    expect(await f.who[key].query(api.volunteer.access, {})).toEqual({ canSignUp: false });
    expect((await f.slotsOf(jobId))[0].filled).toBe(0);
  });

  it.each([["a linked Parent", "parentA"], ["a Parent with Mentor access", "staffParent"], ["a Parent with Travel Lead access", "leadParent"]] as const)("lets %s sign up", async (_name, key) => {
    const f = await fixture();
    const { jobId } = await f.makeList();
    const [first] = await f.slotsOf(jobId);
    expect(await f.who[key].query(api.volunteer.access, {})).toEqual({ canSignUp: true });
    await f.who[key].mutation(api.volunteer.signUp, { slotIds: [first.slotId] });
    expect((await f.slotsOf(jobId))[0].filled).toBe(1);
  });

  it("still lets a Parent who switched to Travel Lead sign up as a Parent, and create lists as a Travel Lead", async () => {
    const f = await fixture();
    await f.who.coach.mutation(api.accounts.updateParentStaffAccess, { userId: f.ids.leadParent.user, expectedRevision: 0, staffAccess: "travelLead", reason: "Approved travel volunteer" });
    // Parent session first: a Parent, so no staff powers.
    await expect(f.makeList(1, f.who.leadParent)).rejects.toThrow("Only a Coach or Travel Lead");
    await f.who.leadParent.mutation(api.accounts.selectOperatingRole, { role: "travelLead" });
    const { jobId } = await f.makeList(1, f.who.leadParent);
    const [first] = await f.slotsOf(jobId);
    await f.who.leadParent.mutation(api.volunteer.signUp, { slotIds: [first.slotId] });
    expect((await f.slotsOf(jobId))[0].filled).toBe(1);
  });
});

describe("who can manage lists and jobs", () => {
  it.each([
    ["a Mentor", "mentor"], ["a Parent", "parentA"], ["a Student", "student"], ["a Parent with Travel Lead access in a Parent session", "leadParent"],
  ] as const)("refuses %s on every staff function", async (_name, key) => {
    const f = await fixture();
    const { jobId } = await f.makeList();
    const [first] = await f.slotsOf(jobId);
    const event = await f.addEvent();
    const caller = f.who[key];
    const refused = "Only a Coach or Travel Lead";
    await expect(f.makeList(1, caller)).rejects.toThrow(refused);
    await expect(caller.mutation(api.volunteerStaff.updateList, { jobId, title: "Changed" })).rejects.toThrow(refused);
    await expect(caller.mutation(api.volunteerStaff.removeList, { jobId })).rejects.toThrow(refused);
    await expect(caller.mutation(api.volunteerStaff.removeSlot, { slotId: first.slotId })).rejects.toThrow(refused);
    await expect(caller.mutation(api.volunteerStaff.addEventJob, { eventId: event, title: "Cook", peopleNeeded: 2 })).rejects.toThrow(refused);
    await expect(caller.mutation(api.volunteerStaff.addVolunteer, { slotId: first.slotId, userId: f.ids.parentA.user })).rejects.toThrow(refused);
    await expect(caller.query(api.volunteerStaff.listLists, { asOf: f.asOf() })).rejects.toThrow(refused);
    await expect(caller.query(api.volunteerStaff.getList, { jobId })).rejects.toThrow(refused);
    await expect(caller.query(api.volunteerStaff.searchParents, {})).rejects.toThrow(refused);
  });

  it.each([["a Coach", "coach"], ["a Travel Lead", "lead"]] as const)("lets %s create, edit and remove a list", async (_name, key) => {
    const f = await fixture();
    const { jobId, slotCount } = await f.makeList(2, f.who[key]);
    expect(slotCount).toBe(7);
    await f.who[key].mutation(api.volunteerStaff.updateList, { jobId, title: "Drinks", place: "", familiesPerSlot: 3 });
    const { list } = await f.who[key].query(api.volunteerStaff.getList, { jobId });
    expect([list.title, list.place, list.familiesPerSlot]).toEqual(["Drinks", null, 3]);
    await f.who[key].mutation(api.volunteerStaff.removeList, { jobId });
    expect(await f.who[key].query(api.volunteerStaff.listLists, { asOf: f.asOf() })).toEqual([]);
  });

  it("refuses to lower families per slot below the signups a slot already has", async () => {
    const f = await fixture();
    const { jobId } = await f.makeList(2);
    const [first] = await f.slotsOf(jobId);
    await f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [first.slotId] });
    await f.who.parentB.mutation(api.volunteer.signUp, { slotIds: [first.slotId] });
    await expect(f.who.coach.mutation(api.volunteerStaff.updateList, { jobId, familiesPerSlot: 1 })).rejects.toThrow("Choose 2 or more");
  });
});

describe("filling a slot", () => {
  it("takes the last spot only once, even when two Parents try at the same moment", async () => {
    const f = await fixture();
    const { jobId } = await f.makeList(1);
    const [first] = await f.slotsOf(jobId);
    const results = await Promise.allSettled([
      f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [first.slotId] }),
      f.who.parentB.mutation(api.volunteer.signUp, { slotIds: [first.slotId] }),
    ]);
    expect(results.map(r => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((await f.slotsOf(jobId))[0]).toMatchObject({ filled: 1, full: true, spotsLeft: 0 });
    await expect(f.who.staffParent.mutation(api.volunteer.signUp, { slotIds: [first.slotId] })).rejects.toThrow("is full");
  });

  it("refuses a duplicate signup and leaves the count alone", async () => {
    const f = await fixture();
    const { jobId } = await f.makeList(2);
    const [first] = await f.slotsOf(jobId);
    await f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [first.slotId] });
    await expect(f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [first.slotId] })).rejects.toThrow("already signed up");
    expect((await f.slotsOf(jobId))[0].filled).toBe(1);
  });

  it("signs up for several slots all or none", async () => {
    const f = await fixture();
    const { jobId } = await f.makeList(1);
    const [first, second, third] = await f.slotsOf(jobId);
    await f.who.parentB.mutation(api.volunteer.signUp, { slotIds: [second.slotId] });
    await expect(f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [first.slotId, second.slotId, third.slotId] })).rejects.toThrow("is full");
    expect((await f.slotsOf(jobId)).map(s => s.filled).slice(0, 3)).toEqual([0, 1, 0]);
    await f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [first.slotId, third.slotId] });
    expect((await f.who.parentA.query(api.volunteer.mySignups, { asOf: f.asOf() })).map(s => s.slotId)).toEqual([first.slotId, third.slotId]);
  });

  it("refuses a slot that already started and a removed list", async () => {
    const f = await fixture();
    const { jobId } = await f.makeList(2);
    const [first, second] = await f.slotsOf(jobId);
    await f.t.run(async ctx => { await ctx.db.patch(first.slotId, { startsAt: Date.now() - HOUR, endsAt: Date.now() + HOUR }); });
    await expect(f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [first.slotId] })).rejects.toThrow("already started");
    await f.who.coach.mutation(api.volunteerStaff.removeList, { jobId });
    await expect(f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [second.slotId] })).rejects.toThrow("removed");
  });
});

describe("what a Parent can see", () => {
  it("shows counts and the viewer’s own signup, never other volunteers' names or ids", async () => {
    const f = await fixture();
    const { jobId } = await f.makeList(2);
    const [first, second] = await f.slotsOf(jobId);
    await f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [first.slotId] });
    await f.who.parentB.mutation(api.volunteer.signUp, { slotIds: [first.slotId, second.slotId] });
    const seen = await f.who.staffParent.query(api.volunteer.openJobs, { asOf: f.asOf() });
    expect(seen.lists[0].slots.slice(0, 2)).toMatchObject([{ filled: 2, capacity: 2, full: true, mine: false }, { filled: 1, capacity: 2, full: false, spotsLeft: 1, mine: false }]);
    const everything = JSON.stringify(seen) + JSON.stringify(await f.who.staffParent.query(api.volunteer.mySignups, { asOf: f.asOf() }));
    for (const hidden of ["Avery", "Blake", f.ids.parentA.user, f.ids.parentB.user, "@synthetic.test"]) expect(everything).not.toContain(hidden);
    const mine = await f.who.parentB.query(api.volunteer.openJobs, { asOf: f.asOf() });
    expect(mine.lists[0].slots.slice(0, 2).map(s => s.mine)).toEqual([true, true]);
    expect(await f.who.parentA.query(api.volunteer.mySignups, { asOf: f.asOf() })).toHaveLength(1);
  });

  it("shows staff the volunteers' names and nothing else about them", async () => {
    const f = await fixture();
    const { jobId } = await f.makeList(2);
    const [first] = await f.slotsOf(jobId);
    await f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [first.slotId] });
    const volunteer = (await f.slotsOf(jobId))[0].volunteers[0];
    expect(volunteer).toMatchObject({ name: "Parent Avery", userId: f.ids.parentA.user, addedByStaff: false });
    expect(Object.keys(volunteer).sort()).toEqual(["addedByStaff", "name", "signupId", "userId"]);
    const found = await f.who.lead.query(api.volunteerStaff.searchParents, { search: "av" });
    expect(found).toEqual([{ userId: f.ids.parentA.user, name: "Parent Avery", studentNames: ["Student Sam"] }]);
    const everyone = (await f.who.coach.query(api.volunteerStaff.searchParents, {})).map(p => p.name);
    expect(everyone).toEqual(expect.arrayContaining(["Parent Avery", "Parent Blake", "Parent Staffer"]));
    expect(everyone).not.toContain("Parent Old");
    expect(everyone).not.toContain("Parent Other");
    expect(everyone).not.toContain("Parent Unlinked");
  });
});

describe("cancelling", () => {
  it("lets a Parent cancel more than 48 hours ahead and tells the list’s creator", async () => {
    const f = await fixture();
    const { jobId } = await f.makeList(2, f.who.lead);
    const slots = await f.slotsOf(jobId);
    const far = slots[5]; // five or six days away
    await f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [far.slotId] });
    const [mine] = await f.who.parentA.query(api.volunteer.mySignups, { asOf: f.asOf() });
    expect(mine.canCancel).toBe(true);
    await f.who.parentA.mutation(api.volunteer.cancelMySignup, { signupId: mine.signupId });
    expect((await f.slotsOf(jobId))[5].filled).toBe(0);
    const told = await f.notices(f.ids.lead.user);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ category: "staff", urgent: false });
    expect(JSON.stringify(told)).not.toContain("Avery");
  });

  it("refuses within 48 hours with the words to ask a Coach or Travel Lead, and lets staff remove the volunteer any time", async () => {
    const f = await fixture();
    const { jobId } = await f.makeList(2);
    const [tomorrow] = await f.slotsOf(jobId);
    await f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [tomorrow.slotId] });
    const [mine] = await f.who.parentA.query(api.volunteer.mySignups, { asOf: f.asOf() });
    expect(mine.canCancel).toBe(false);
    await expect(f.who.parentA.mutation(api.volunteer.cancelMySignup, { signupId: mine.signupId })).rejects.toThrow("This spot is less than 48 hours away. To cancel, ask a Coach or Travel Lead.");
    expect((await f.slotsOf(jobId))[0].filled).toBe(1);
    await f.who.lead.mutation(api.volunteerStaff.removeVolunteer, { signupId: mine.signupId });
    expect((await f.slotsOf(jobId))[0].filled).toBe(0);
    expect((await f.notices(f.ids.parentA.user)).map(n => n.title)).toContain("Volunteer spot removed");
  });

  it("does not let a Parent cancel someone else’s signup", async () => {
    const f = await fixture();
    const { jobId } = await f.makeList(2);
    const slots = await f.slotsOf(jobId);
    await f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [slots[5].slotId] });
    const [mine] = await f.who.parentA.query(api.volunteer.mySignups, { asOf: f.asOf() });
    await expect(f.who.parentB.mutation(api.volunteer.cancelMySignup, { signupId: mine.signupId })).rejects.toThrow("not found");
    expect((await f.slotsOf(jobId))[5].filled).toBe(1);
  });
});

describe("removing a slot or a list", () => {
  it("notifies the volunteers of a deleted slot, in the Volunteering category and not urgent", async () => {
    const f = await fixture();
    const { jobId } = await f.makeList(2);
    const slots = await f.slotsOf(jobId);
    await f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [slots[2].slotId, slots[3].slotId] });
    await f.who.parentB.mutation(api.volunteer.signUp, { slotIds: [slots[2].slotId] });
    expect(await f.who.coach.mutation(api.volunteerStaff.removeSlot, { slotId: slots[2].slotId })).toEqual({ removedVolunteers: 2 });
    for (const parent of [f.ids.parentA, f.ids.parentB]) {
      const rows = await f.notices(parent.user);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ category: "volunteer", title: "Volunteer spot removed", urgent: false, pushStatus: "digest" });
    }
    expect(await f.slotsOf(jobId)).toHaveLength(6);
    expect((await f.who.parentA.query(api.volunteer.mySignups, { asOf: f.asOf() })).map(s => s.slotId)).toEqual([slots[3].slotId]);
  });

  it("refuses to remove the last slot of a list and tells staff to remove the list", async () => {
    const f = await fixture();
    const today = todayKeyAt(Date.now());
    const { jobId } = await f.who.coach.mutation(api.volunteerStaff.createList, { title: "One day", startDate: addDays(today, 2), endDate: addDays(today, 2), repeat: "chosenDays", weekdays: [0, 1, 2, 3, 4, 5, 6], familiesPerSlot: 1 });
    const [only] = await f.slotsOf(jobId);
    await expect(f.who.coach.mutation(api.volunteerStaff.removeSlot, { slotId: only.slotId })).rejects.toThrow("Remove the list instead");
  });

  it("removes a list with its signups and tells each volunteer once", async () => {
    const f = await fixture();
    const { jobId } = await f.makeList(2);
    const slots = await f.slotsOf(jobId);
    await f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [slots[1].slotId, slots[2].slotId] });
    expect(await f.who.lead.mutation(api.volunteerStaff.removeList, { jobId })).toEqual({ removedVolunteers: 1 });
    expect((await f.notices(f.ids.parentA.user)).map(n => n.title)).toEqual(["Volunteer list removed"]);
    expect(await f.who.parentA.query(api.volunteer.mySignups, { asOf: f.asOf() })).toEqual([]);
    expect((await f.who.parentB.query(api.volunteer.openJobs, { asOf: f.asOf() })).lists).toEqual([]);
    expect(await f.t.run(async ctx => await ctx.db.query("volunteerSignups").take(10))).toEqual([]);
  });
});

describe("adding volunteers by hand", () => {
  it("adds a linked Parent, refuses others, a full slot and a duplicate, and tells the Parent", async () => {
    const f = await fixture();
    const { jobId } = await f.makeList(1);
    const [first, second] = await f.slotsOf(jobId);
    await f.who.lead.mutation(api.volunteerStaff.addVolunteer, { slotId: first.slotId, userId: f.ids.parentA.user });
    const [volunteer] = (await f.slotsOf(jobId))[0].volunteers;
    expect(volunteer).toMatchObject({ userId: f.ids.parentA.user, addedByStaff: true });
    expect((await f.notices(f.ids.parentA.user)).map(n => n.category)).toEqual(["volunteer"]);
    await expect(f.who.lead.mutation(api.volunteerStaff.addVolunteer, { slotId: first.slotId, userId: f.ids.parentB.user })).rejects.toThrow("is full");
    await expect(f.who.lead.mutation(api.volunteerStaff.addVolunteer, { slotId: second.slotId, userId: f.ids.studentAccount.user })).rejects.toThrow("not a linked Parent");
    await expect(f.who.lead.mutation(api.volunteerStaff.addVolunteer, { slotId: second.slotId, userId: f.ids.parentOld.user })).rejects.toThrow("not a linked Parent");
    await expect(f.who.lead.mutation(api.volunteerStaff.addVolunteer, { slotId: second.slotId, userId: f.ids.mentor.user })).rejects.toThrow("not a linked Parent");
    await f.who.lead.mutation(api.volunteerStaff.updateList, { jobId, familiesPerSlot: 2 });
    await expect(f.who.lead.mutation(api.volunteerStaff.addVolunteer, { slotId: first.slotId, userId: f.ids.parentA.user })).rejects.toThrow("already signed up");
  });
});

describe("event jobs", () => {
  it("follows the event’s own times, shows Parents only the event’s name, times and place, and refuses Mentors-only and canceled events", async () => {
    const f = await fixture();
    const eventId = await f.addEvent();
    const { jobId } = await f.who.coach.mutation(api.volunteerStaff.addEventJob, { eventId, title: "Bring a dish", note: "Serves 10", peopleNeeded: 3 });
    const open = await f.who.parentA.query(api.volunteer.openJobs, { asOf: f.asOf() });
    expect(open.events).toHaveLength(1);
    expect(open.events[0].event).toMatchObject({ name: "Field Build Day", place: "Build site" });
    expect(open.events[0].jobs[0]).toMatchObject({ jobId, title: "Bring a dish", note: "Serves 10" });
    expect(open.events[0].jobs[0].slots).toMatchObject([{ kind: "event", capacity: 3, filled: 0 }]);
    // The time is read from the event when asked, not copied: move the event and the slot moves with it.
    const slotId = open.events[0].jobs[0].slots[0].slotId;
    const moved = Date.now() + 12 * DAY;
    await f.t.run(async ctx => { await ctx.db.patch(eventId, { startsAt: moved, endsAt: moved + 2 * HOUR }); });
    const after = await f.who.parentA.query(api.volunteer.openJobs, { asOf: f.asOf() });
    expect(after.events[0].jobs[0].slots[0]).toMatchObject({ startsAt: moved, endsAt: moved + 2 * HOUR });
    expect(await f.t.run(async ctx => (await ctx.db.get(slotId))!.startsAt ?? null)).toBeNull();
    const mentorsOnly = await f.addEvent({ audienceKind: "mentorsOnly" });
    await expect(f.who.coach.mutation(api.volunteerStaff.addEventJob, { eventId: mentorsOnly, title: "Cook", peopleNeeded: 1 })).rejects.toThrow("Mentors only");
    const canceled = await f.addEvent({ cancelled: true });
    await expect(f.who.coach.mutation(api.volunteerStaff.addEventJob, { eventId: canceled, title: "Cook", peopleNeeded: 1 })).rejects.toThrow("canceled, archived or over");
  });

  it("supports time slots, switches a whole-event job to time slots only while it has no volunteers, and tells volunteers when the event time changes or it is canceled", async () => {
    const f = await fixture();
    const eventId = await f.addEvent();
    const event = await f.t.run(async ctx => (await ctx.db.get(eventId))!);
    const { jobId: followJob } = await f.who.coach.mutation(api.volunteerStaff.addEventJob, { eventId, title: "Cook", peopleNeeded: 2 });
    const { jobId: timedJob } = await f.who.coach.mutation(api.volunteerStaff.addEventJob, { eventId, title: "Set up", peopleNeeded: 1, timeSlots: [{ startsAt: event.startsAt, endsAt: event.startsAt + 2 * HOUR }, { startsAt: event.startsAt + 2 * HOUR, endsAt: event.startsAt + 4 * HOUR }] });
    const view = await f.who.coach.query(api.volunteerStaff.eventJobs, { eventId });
    const follow = view.jobs.find(j => j.jobId === followJob)!, timed = view.jobs.find(j => j.jobId === timedJob)!;
    expect([follow.followsEvent, follow.slots.length, timed.followsEvent, timed.slots.length]).toEqual([true, 1, false, 2]);
    await f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [follow.slots[0].slotId, timed.slots[0].slotId] });
    await f.who.parentB.mutation(api.volunteer.signUp, { slotIds: [timed.slots[1].slotId] });
    await expect(f.who.coach.mutation(api.volunteerStaff.addJobTimeSlot, { jobId: followJob, startsAt: event.startsAt, endsAt: event.startsAt + HOUR })).rejects.toThrow("already signed up for the whole event");

    // The event time changes: every volunteer on its jobs hears about it.
    const before = { ...event };
    await f.t.run(async ctx => {
      await ctx.db.patch(eventId, { startsAt: event.startsAt + HOUR, endsAt: event.endsAt + HOUR });
      await notifyEventScheduleChange(ctx, before);
    });
    expect((await f.notices(f.ids.parentA.user)).map(n => [n.category, n.title])).toEqual([["volunteer", "Time changed: Field Build Day"]]);
    // A volunteer on a fixed time slot is told too (the slot itself moves; see the event-move test).
    expect((await f.notices(f.ids.parentB.user)).map(n => n.title)).toEqual(["Time changed: Field Build Day"]);

    // Cancelation: everyone signed up to any job on the event hears once.
    const changed = { ...before, startsAt: event.startsAt + HOUR, endsAt: event.endsAt + HOUR };
    await f.t.run(async ctx => {
      await ctx.db.patch(eventId, { cancelled: true });
      await notifyEventScheduleChange(ctx, changed);
    });
    expect((await f.notices(f.ids.parentA.user)).map(n => n.title).sort()).toEqual(["Canceled: Field Build Day", "Time changed: Field Build Day"]);
    expect((await f.notices(f.ids.parentB.user)).map(n => n.title).sort()).toEqual(["Canceled: Field Build Day", "Time changed: Field Build Day"]);
    await expect(f.who.parentB.mutation(api.volunteer.signUp, { slotIds: [follow.slots[0].slotId] })).rejects.toThrow("canceled or over");
    expect((await f.who.parentB.query(api.volunteer.openJobs, { asOf: f.asOf() })).events).toEqual([]);
  });

  it("removes one job and tells its volunteers", async () => {
    const f = await fixture();
    const eventId = await f.addEvent();
    const { jobId } = await f.who.lead.mutation(api.volunteerStaff.addEventJob, { eventId, title: "Cook", peopleNeeded: 2 });
    const { jobs } = await f.who.lead.query(api.volunteerStaff.eventJobs, { eventId });
    await f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [jobs[0].slots[0].slotId] });
    await expect(f.who.lead.mutation(api.volunteerStaff.removeSlot, { slotId: jobs[0].slots[0].slotId })).rejects.toThrow("follows the event’s own times");
    expect(await f.who.lead.mutation(api.volunteerStaff.removeEventJob, { jobId })).toEqual({ removedVolunteers: 1 });
    expect((await f.notices(f.ids.parentA.user)).map(n => n.title)).toEqual(["Volunteer job removed"]);
    expect((await f.who.lead.query(api.volunteerStaff.eventJobs, { eventId })).jobs).toEqual([]);
  });
});

describe("notices", () => {
  it("tells only linked Parents of current students about new spots, once per 5 PM summary, in the Volunteering category", async () => {
    const f = await fixture();
    const { jobId } = await f.makeList(2);
    await f.t.mutation(internal.volunteerNotices.announceNew, { jobId, cursor: null });
    await f.t.mutation(internal.volunteerNotices.announceNew, { jobId, cursor: null });
    for (const parent of [f.ids.parentA, f.ids.parentB, f.ids.staffParent]) {
      const rows = await f.notices(parent.user, true);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ category: "volunteer", urgent: false, pushStatus: "digest" });
    }
    for (const outsider of [f.ids.parentOld, f.ids.parentOther, f.ids.unlinked, f.ids.coach, f.ids.mentor, f.ids.studentAccount]) expect(await f.notices(outsider.user, true)).toEqual([]);
  });

  it("respects a Parent who turned Volunteering off, and lists the category only for Parents", async () => {
    const f = await fixture();
    expect((await f.who.parentA.query(api.notifications.getMyPreferences, {})).find(row => row.category === "volunteer")).toMatchObject({ label: "Volunteering", enabled: true, urgentByDefault: false, description: "New volunteer spots, a reminder the day before, and changes to spots you signed up for." });
    expect((await f.who.coach.query(api.notifications.getMyPreferences, {})).some(row => row.category === "volunteer")).toBe(false);
    expect((await f.who.student.query(api.notifications.getMyPreferences, {})).some(row => row.category === "volunteer")).toBe(false);
    await f.who.parentA.mutation(api.notifications.setCategoryEnabled, { category: "volunteer", enabled: false });
    const { jobId } = await f.makeList(2);
    await f.t.mutation(internal.volunteerNotices.announceNew, { jobId, cursor: null });
    expect((await f.notices(f.ids.parentA.user, true))[0]).toMatchObject({ category: "volunteer", pushStatus: "skipped" });
    expect(await f.t.run(async ctx => await ctx.db.query("notificationDigestItems").withIndex("by_userId_and_flushedAt", q => q.eq("userId", f.ids.parentA.user)).take(5))).toEqual([]);
  });

  it("sends the day-before reminder once, however often the pass runs", async () => {
    const f = await fixture();
    const { jobId } = await f.makeList(2);
    const [tomorrow] = await f.slotsOf(jobId);
    await f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [tomorrow.slotId] });
    // 4 PM Chicago today: tomorrow's slot starts the next calendar day.
    const now = zonedWallTimeToUtc(todayKeyAt(Date.now()), "16:00");
    await f.t.mutation(internal.volunteerNotices.remindSlots, { now, cursor: null });
    await f.t.mutation(internal.volunteerNotices.remindSlots, { now, cursor: null });
    const rows = (await f.notices(f.ids.parentA.user)).filter(n => n.title.startsWith("Volunteering tomorrow"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ category: "volunteer", urgent: false, pushStatus: "digest" });
    expect(await f.t.run(async ctx => (await ctx.db.query("volunteerSignups").take(5))[0].reminderSentAt)).toBeDefined();
    expect(await f.notices(f.ids.parentB.user)).toEqual([]);
  });
});

describe("where notices link, and what they say", () => {
  // Every Parent notice opens Parent Home at the volunteer section; the creator's notice opens the list's page, or the event for an event job.
  it.each([["a Volunteer list", "list"], ["an event job", "eventJob"]] as const)("%s", async (_name, shape) => {
    // A fixed clock: late at night before the spring time change, the third day's spot is under 48 hours away.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-12T18:00:00Z"));
    const f = await fixture();
    let jobId: Id<"volunteerJobs">, slotIds: Id<"volunteerSlots">[], staffUrl: string, eventId: Id<"events"> | null = null;
    if (shape === "list") {
      ({ jobId } = await f.makeList(3, f.who.lead));
      slotIds = (await f.slotsOf(jobId)).map(s => s.slotId); // the first is tomorrow, so it gets the day-before reminder
      staffUrl = `/volunteer-lists/${jobId}`;
    } else {
      eventId = await f.addEvent();
      const start = Date.now() + 10 * DAY;
      ({ jobId } = await f.who.lead.mutation(api.volunteerStaff.addEventJob, { eventId, title: "Cook", peopleNeeded: 3, timeSlots: [{ startsAt: start, endsAt: start + 2 * HOUR }, { startsAt: start + DAY, endsAt: start + DAY + 2 * HOUR }, { startsAt: start + 2 * DAY, endsAt: start + 2 * DAY + 2 * HOUR }] }));
      slotIds = (await f.who.lead.query(api.volunteerStaff.eventJobs, { eventId })).jobs[0].slots.map(s => s.slotId);
      staffUrl = `/events/${eventId}`;
    }
    const signupFor = async (slotId: Id<"volunteerSlots">, userId: Id<"appUsers">) => (await f.t.run(async ctx => await ctx.db.query("volunteerSignups").withIndex("by_slotId_and_userId", q => q.eq("slotId", slotId).eq("userId", userId)).unique()))!._id;

    await f.t.mutation(internal.volunteerNotices.announceNew, { jobId, cursor: null });
    await f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [slotIds[0], slotIds[1], slotIds[2]] });
    await f.who.lead.mutation(api.volunteerStaff.addVolunteer, { slotId: slotIds[0], userId: f.ids.parentB.user });
    await f.who.lead.mutation(api.volunteerStaff.removeVolunteer, { signupId: await signupFor(slotIds[0], f.ids.parentB.user) });
    await f.who.parentA.mutation(api.volunteer.cancelMySignup, { signupId: await signupFor(slotIds[2], f.ids.parentA.user) });
    await f.t.mutation(internal.volunteerNotices.remindSlots, { now: zonedWallTimeToUtc(todayKeyAt(Date.now()), "16:00"), cursor: null });
    await f.who.lead.mutation(api.volunteerStaff.removeSlot, { slotId: slotIds[1] });
    if (eventId) {
      const event = await f.t.run(async ctx => (await ctx.db.get(eventId!))!);
      await f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [slotIds[2]] });
      await f.t.run(async ctx => { await ctx.db.patch(eventId!, { cancelled: true }); await notifyEventScheduleChange(ctx, event); });
    }
    await f.who.lead.mutation(shape === "list" ? api.volunteerStaff.removeList : api.volunteerStaff.removeEventJob, { jobId });

    const parentRows = [...await f.notices(f.ids.parentA.user, true), ...await f.notices(f.ids.parentB.user, true)];
    expect(parentRows.length).toBeGreaterThanOrEqual(shape === "list" ? 4 : 5);
    for (const row of parentRows) {
      expect(row.url, row.title).toBe("/#volunteer");
      // Notices about the Parent's own spots send them to Your volunteer spots; only new spots mention Help needed. No person's name.
      if (row.title.startsWith("Help needed") || row.title === "New volunteer spots") expect(row.body).toContain("Help needed");
      else expect(row.body, row.title).toContain("Your volunteer spots");
      expect(row.body + row.title).not.toMatch(/Avery|Blake|Casey|Lee/);
    }
    expect(parentRows.map(r => r.title)).toEqual(expect.arrayContaining(["You were added to a volunteer spot", "Volunteer spot removed"]));
    if (shape === "list") expect(parentRows.map(r => r.title)).toContain("Volunteering tomorrow: Snacks for build night");
    expect((await f.notices(f.ids.lead.user)).map(n => [n.title, n.url])).toEqual([[`A Parent canceled: ${shape === "list" ? "Snacks for build night" : "Cook"}`, staffUrl]]);
  });
});

// ---------- Round 2 rules ----------

type Fixture = Awaited<ReturnType<typeof fixture>>;
const titlesOf = async (f: Fixture, userId: Id<"appUsers">, withNew = false) => (await f.notices(userId, withNew)).map(n => n.title);
const eventRevision = (f: Fixture, eventId: Id<"events">) => f.t.run(async ctx => (await ctx.db.get(eventId))!.calendarRevision ?? 0);
/** The real event edit mutation (every edit path reaches the volunteer hook through it). */
const editEvent = async (f: Fixture, eventId: Id<"events">, changes: { startsAt?: number; endsAt?: number; destination?: string; cancelled?: boolean }) =>
  await f.who.coach.mutation(api.eventCalendar.update, { eventId, expectedRevision: await eventRevision(f, eventId), ...changes });
const studentIdOf = (f: Fixture, name: string) => f.t.run(async ctx => (await ctx.db.query("students").take(50)).find(s => s.legalName === name)!._id);
/** An event for specific students only. */
async function restrictedEvent(f: Fixture, names: string[]) {
  const eventId = await f.addEvent({ audienceKind: "students", mandatory: false });
  for (const name of names) { const studentId = await studentIdOf(f, name); await f.t.run(async ctx => { await ctx.db.insert("eventAudienceStudents", { eventId, studentId }); }); }
  return eventId;
}
const sweep = async (f: Fixture) => {
  for (const kind of ["list", "eventJob"] as const) await f.t.mutation(internal.volunteerNotices.sweepEligibility, { now: Date.now(), kind, cursor: null, remind: false });
};

describe("event jobs are for the Parents whose student the event is for", () => {
  it.each([
    ["an event for specific students", async (f: Fixture) => await restrictedEvent(f, ["Student Sam"]), ["parentA"], ["parentB", "staffParent", "leadParent"]],
    ["a whole-team event", async (f: Fixture) => await f.addEvent({ audienceKind: "everyone", mandatory: true }), ["parentA", "parentB", "staffParent", "leadParent"], []],
    ["an older event with no audience saved", async (f: Fixture) => await f.addEvent(), ["parentA", "parentB", "staffParent", "leadParent"], []],
  ] as const)("%s", async (_name, makeEvent, included, excluded) => {
    const f = await fixture();
    const eventId = await makeEvent(f);
    const { jobId } = await f.who.coach.mutation(api.volunteerStaff.addEventJob, { eventId, title: "Cook", peopleNeeded: 5 });
    const [slotId] = (await f.who.coach.query(api.volunteerStaff.eventJobs, { eventId })).jobs[0].slots.map(s => s.slotId);
    await f.t.mutation(internal.volunteerNotices.announceNew, { jobId, cursor: null });
    for (const key of included) {
      expect((await f.who[key].query(api.volunteer.openJobs, { asOf: f.asOf() })).events.map(e => e.event.eventId), key).toEqual([eventId]);
      expect(await titlesOf(f, f.ids[key].user, true), key).toEqual(["Help needed: Field Build Day"]);
      await f.who[key].mutation(api.volunteer.signUp, { slotIds: [slotId] });
    }
    for (const key of excluded) {
      expect((await f.who[key].query(api.volunteer.openJobs, { asOf: f.asOf() })).events, key).toEqual([]);
      expect(await titlesOf(f, f.ids[key].user, true), key).toEqual([]);
      await expect(f.who[key].mutation(api.volunteer.signUp, { slotIds: [slotId] }), key).rejects.toThrow("isn’t open to your student");
    }
    // Volunteer lists reach every current Parent whatever the events say.
    const list = await f.makeList(2);
    const [first] = await f.slotsOf(list.jobId);
    for (const key of [...included, ...excluded]) expect((await f.who[key].query(api.volunteer.openJobs, { asOf: f.asOf() })).lists, key).toHaveLength(1);
    await f.who.parentB.mutation(api.volunteer.signUp, { slotIds: [first.slotId] });
  });

  it("finds jobs on later events however many job-less events come first", async () => {
    const f = await fixture();
    for (let i = 0; i < 120; i++) await f.addEvent({ name: `Empty ${i}`, startsAt: Date.now() + (11 + i) * DAY / 24, endsAt: Date.now() + (12 + i) * DAY / 24 });
    const late = await f.addEvent({ name: "Late event", startsAt: Date.now() + 60 * DAY, endsAt: Date.now() + 60 * DAY + 2 * HOUR });
    await f.who.coach.mutation(api.volunteerStaff.addEventJob, { eventId: late, title: "Cook", peopleNeeded: 2 });
    expect((await f.who.parentA.query(api.volunteer.openJobs, { asOf: f.asOf() })).events.map(e => e.event.name)).toEqual(["Late event"]);
  });
});

describe("event changes reach volunteers", () => {
  async function eventWithVolunteers(f: Fixture) {
    const eventId = await f.addEvent();
    const event = await f.t.run(async ctx => (await ctx.db.get(eventId))!);
    await f.who.coach.mutation(api.volunteerStaff.addEventJob, { eventId, title: "Cook", peopleNeeded: 2 });
    await f.who.coach.mutation(api.volunteerStaff.addEventJob, { eventId, title: "Set up", peopleNeeded: 1, timeSlots: [{ startsAt: event.startsAt, endsAt: event.startsAt + 2 * HOUR }, { startsAt: event.startsAt + 3 * HOUR, endsAt: event.startsAt + 5 * HOUR }] });
    const { jobs } = await f.who.coach.query(api.volunteerStaff.eventJobs, { eventId });
    const follow = jobs.find(j => j.title === "Cook")!.slots[0], timed = jobs.find(j => j.title === "Set up")!.slots;
    await f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [follow.slotId, timed[0].slotId] });
    await f.who.parentB.mutation(api.volunteer.signUp, { slotIds: [timed[1].slotId] });
    return { eventId, event, follow, timed };
  }
  const slotTimesOf = async (f: Fixture, eventId: Id<"events">) => (await f.who.coach.query(api.volunteerStaff.eventJobs, { eventId })).jobs.flatMap(j => j.slots).map(s => [s.kind, s.startsAt, s.endsAt]);

  it("moves fixed time slots by the same amount, tells every volunteer once, and tells them again for a place change", async () => {
    const f = await fixture();
    const { eventId, event } = await eventWithVolunteers(f);
    await f.t.run(async ctx => { for (const s of await ctx.db.query("volunteerSignups").take(10)) await ctx.db.patch(s._id, { reminderSentAt: 1 }); });
    await editEvent(f, eventId, { startsAt: event.startsAt + DAY, endsAt: event.endsAt + DAY });
    expect(await slotTimesOf(f, eventId)).toEqual([
      ["event", event.startsAt + DAY, event.endsAt + DAY],
      ["time", event.startsAt + DAY, event.startsAt + DAY + 2 * HOUR],
      ["time", event.startsAt + DAY + 3 * HOUR, event.startsAt + DAY + 5 * HOUR],
    ]);
    for (const parent of [f.ids.parentA, f.ids.parentB]) expect(await titlesOf(f, parent.user)).toEqual(["Time changed: Field Build Day"]);
    expect(await f.t.run(async ctx => (await ctx.db.query("volunteerSignups").take(10)).map(s => s.reminderSentAt ?? null))).toEqual([null, null, null]);
    await editEvent(f, eventId, { destination: "New field" });
    for (const parent of [f.ids.parentA, f.ids.parentB]) expect(await titlesOf(f, parent.user)).toEqual(["Time changed: Field Build Day", "Place changed: Field Build Day"]);
    expect((await slotTimesOf(f, eventId))[1]).toEqual(["time", event.startsAt + DAY, event.startsAt + DAY + 2 * HOUR]);
  });

  it("keeps a slot’s length when only the end moves, and sends nothing for an event that has ended", async () => {
    const f = await fixture();
    const { eventId, event } = await eventWithVolunteers(f);
    await editEvent(f, eventId, { endsAt: event.endsAt + HOUR });
    expect((await slotTimesOf(f, eventId))[1]).toEqual(["time", event.startsAt, event.startsAt + 2 * HOUR]);
    expect(await titlesOf(f, f.ids.parentA.user)).toEqual(["Time changed: Field Build Day"]);

    const past = await f.addEvent({ name: "Last week", startsAt: Date.now() - 3 * HOUR, endsAt: Date.now() - HOUR });
    const jobId = await f.t.run(async ctx => {
      const jobId = await ctx.db.insert("volunteerJobs", { seasonId: f.ids.season, kind: "eventJob", eventId: past, title: "Cook", capacity: 2, createdBy: f.ids.coach.user, createdAt: Date.now() });
      const slotId = await ctx.db.insert("volunteerSlots", { jobId, seasonId: f.ids.season, eventId: past, kind: "event", allDay: false, capacity: 2, filled: 1 });
      await ctx.db.insert("volunteerSignups", { slotId, jobId, userId: f.ids.parentB.user, createdAt: Date.now() });
      return jobId;
    });
    await editEvent(f, past, { destination: "Elsewhere" });
    await editEvent(f, past, { startsAt: Date.now() - 4 * HOUR });
    expect(await titlesOf(f, f.ids.parentB.user)).toEqual(["Time changed: Field Build Day"]);
    expect(jobId).toBeDefined();
  });

  it("tells volunteers again for each change, even when the time goes back (A to B to A to B), and for each cancel and restore", async () => {
    const f = await fixture();
    const { eventId, event } = await eventWithVolunteers(f);
    for (const days of [1, 0, 1]) await editEvent(f, eventId, { startsAt: event.startsAt + days * DAY, endsAt: event.endsAt + days * DAY });
    expect((await titlesOf(f, f.ids.parentA.user)).filter(t => t.startsWith("Time changed"))).toHaveLength(3);
    await editEvent(f, eventId, { cancelled: true });
    await editEvent(f, eventId, { cancelled: false });
    await editEvent(f, eventId, { cancelled: true });
    const titles = await titlesOf(f, f.ids.parentB.user);
    expect(titles.filter(t => t.startsWith("Canceled"))).toHaveLength(2);
    expect(titles.filter(t => t.startsWith("Back on"))).toHaveLength(1);
    const back = (await f.notices(f.ids.parentB.user)).find(n => n.title.startsWith("Back on"))!;
    expect(back.body).toContain("still signed up");
    expect(back.url).toBe("/#volunteer");
  });
});

describe("repeating meetings", () => {
  async function seriesEvent(f: Fixture) {
    const seriesId = await f.t.run(async ctx => await ctx.db.insert("eventSeries", {
      seasonId: f.ids.season, createdBy: f.ids.coach.user, createdAt: Date.now(), name: "Tuesday meeting", status: "active", origin: "created", localStartTime: "18:00", durationMinutes: 120, weekdays: [2], intervalWeeks: 1,
      startDate: "2027-01-05", timeZone: "America/Chicago", templateRevision: 0,
      template: { type: "Team", destination: "Build site", travel: "Own", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false },
    }));
    return { seriesId, eventId: await f.addEvent({ seriesId }) };
  }

  it("refuses new jobs and time slots on a meeting that repeats, and says to make a Volunteer list", async () => {
    const f = await fixture();
    const { seriesId, eventId } = await seriesEvent(f);
    const refused = "This meeting repeats. For help at every meeting, make a Volunteer list.";
    await expect(f.who.coach.mutation(api.volunteerStaff.addEventJob, { eventId, title: "Cook", peopleNeeded: 1 })).rejects.toThrow(refused);
    const plain = await f.addEvent();
    const { jobId } = await f.who.coach.mutation(api.volunteerStaff.addEventJob, { eventId: plain, title: "Cook", peopleNeeded: 1 });
    await f.t.run(async ctx => { await ctx.db.patch(plain, { seriesId }); });
    await expect(f.who.coach.mutation(api.volunteerStaff.addJobTimeSlot, { jobId, startsAt: Date.now() + 11 * DAY, endsAt: Date.now() + 11 * DAY + HOUR })).rejects.toThrow(refused);
  });

  it.each([
    ["a normal event", {}, null],
    ["a Mentors-only event", { audienceKind: "mentorsOnly" }, "mentorsOnly"],
    ["a canceled event", { cancelled: true }, "canceled"],
    ["an event that has ended", { startsAt: Date.now() - 3 * HOUR, endsAt: Date.now() - HOUR }, "ended"],
    ["an archived event", { archived: true }, "archived"],
  ] as const)("tells staff why %s can’t take jobs, and still returns its jobs", async (_name, over, reason) => {
    const f = await fixture();
    const eventId = await f.addEvent();
    const { jobId } = await f.who.coach.mutation(api.volunteerStaff.addEventJob, { eventId, title: "Cook", peopleNeeded: 1 });
    await f.t.run(async ctx => { await ctx.db.patch(eventId, over as never); });
    const view = await f.who.lead.query(api.volunteerStaff.eventJobs, { eventId });
    expect(view.event.jobsBlockedReason).toBe(reason);
    expect(view.jobs.map(j => j.jobId)).toEqual([jobId]);
  });

  it("flags a meeting of a repeating series", async () => {
    const f = await fixture();
    const { eventId } = await seriesEvent(f);
    expect((await f.who.coach.query(api.volunteerStaff.eventJobs, { eventId })).event.jobsBlockedReason).toBe("series");
  });
});

describe("a Parent who no longer qualifies loses their future spots", () => {
  async function volunteerOnList(f: Fixture) {
    const { jobId } = await f.makeList(2, f.who.lead);
    const slots = await f.slotsOf(jobId);
    await f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [slots[0].slotId, slots[5].slotId] });
    await f.who.parentB.mutation(api.volunteer.signUp, { slotIds: [slots[5].slotId] });
    return { jobId, slots };
  }

  it.each([
    ["the family link was ended", async (f: Fixture) => { await f.t.run(async ctx => { for (const l of await ctx.db.query("familyLinks").withIndex("by_parentUserId", q => q.eq("parentUserId", f.ids.parentA.user)).take(5)) await ctx.db.patch(l._id, { active: false }); }); }],
    ["the student was archived", async (f: Fixture) => { const id = await studentIdOf(f, "Student Sam"); await f.t.run(async ctx => { await ctx.db.patch(id, { active: false }); }); }],
  ] as const)("frees the spots, keeps counts right and tells the creator, but not the Parent, when %s", async (_name, change) => {
    const f = await fixture();
    const { jobId, slots } = await volunteerOnList(f);
    // The first spot has already started: it stays.
    await f.t.run(async ctx => { await ctx.db.patch(slots[0].slotId, { startsAt: Date.now() - HOUR, endsAt: Date.now() + HOUR }); });
    await change(f);
    await sweep(f);
    const after = await f.slotsOf(jobId);
    expect([after[0].filled, after[5].filled]).toEqual([1, 1]);
    expect(after[5].volunteers.map(v => v.userId)).toEqual([f.ids.parentB.user]);
    expect(await f.t.run(async ctx => (await ctx.db.query("volunteerSignups").withIndex("by_userId_and_createdAt", q => q.eq("userId", f.ids.parentA.user)).take(5)).length)).toBe(1);
    const staff = await f.notices(f.ids.lead.user);
    expect(staff).toHaveLength(1);
    expect(staff[0]).toMatchObject({ category: "staff", title: "Volunteer spots freed: Snacks for build night", url: `/volunteer-lists/${jobId}` });
    expect(await titlesOf(f, f.ids.parentA.user)).toEqual([]);
    await sweep(f);
    expect(await f.notices(f.ids.lead.user)).toHaveLength(1);
  });

  it("tells a Parent who is still a current Parent when the event stops including their student, and keeps the others", async () => {
    const f = await fixture();
    const eventId = await restrictedEvent(f, ["Student Sam", "Student Bea"]);
    await f.who.lead.mutation(api.volunteerStaff.addEventJob, { eventId, title: "Cook", peopleNeeded: 3 });
    const [slotId] = (await f.who.lead.query(api.volunteerStaff.eventJobs, { eventId })).jobs[0].slots.map(s => s.slotId);
    await f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [slotId] });
    await f.who.parentB.mutation(api.volunteer.signUp, { slotIds: [slotId] });
    await f.who.coach.mutation(api.eventAudienceEdit.change, { eventId, add: [], remove: [await studentIdOf(f, "Student Sam")] });
    await sweep(f);
    const view = (await f.who.lead.query(api.volunteerStaff.eventJobs, { eventId })).jobs[0].slots[0];
    expect([view.filled, view.volunteers.map(v => v.userId)]).toEqual([1, [f.ids.parentB.user]]);
    const told = await f.notices(f.ids.parentA.user);
    expect(told.map(n => n.title)).toEqual(["Volunteer spot removed"]);
    expect(told[0].body).toContain("no longer open to your student");
    expect(told[0].body).toContain("Your volunteer spots");
    expect(await titlesOf(f, f.ids.parentB.user)).toEqual([]);
    expect((await f.notices(f.ids.lead.user)).map(n => n.url)).toEqual([`/events/${eventId}`]);
  });

  it("frees every spot when the event becomes Mentors-only, and tells those Parents", async () => {
    const f = await fixture();
    const eventId = await f.addEvent();
    await f.who.lead.mutation(api.volunteerStaff.addEventJob, { eventId, title: "Cook", peopleNeeded: 3 });
    const [slotId] = (await f.who.lead.query(api.volunteerStaff.eventJobs, { eventId })).jobs[0].slots.map(s => s.slotId);
    await f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [slotId] });
    await f.who.parentB.mutation(api.volunteer.signUp, { slotIds: [slotId] });
    await f.t.run(async ctx => { await ctx.db.patch(eventId, { audienceKind: "mentorsOnly" }); });
    await sweep(f);
    expect((await f.who.lead.query(api.volunteerStaff.eventJobs, { eventId })).jobs[0].slots[0].filled).toBe(0);
    for (const parent of [f.ids.parentA, f.ids.parentB]) expect(await titlesOf(f, parent.user)).toEqual(["Volunteer spot removed"]);
  });

  it("still lets a Parent cancel their own spot more than 48 hours ahead after losing their place", async () => {
    const f = await fixture();
    const { jobId, slots } = await volunteerOnList(f);
    await f.t.run(async ctx => { for (const l of await ctx.db.query("familyLinks").withIndex("by_parentUserId", q => q.eq("parentUserId", f.ids.parentA.user)).take(5)) await ctx.db.patch(l._id, { active: false }); });
    const signup = await f.t.run(async ctx => (await ctx.db.query("volunteerSignups").withIndex("by_slotId_and_userId", q => q.eq("slotId", slots[5].slotId).eq("userId", f.ids.parentA.user)).unique())!._id);
    await f.who.parentA.mutation(api.volunteer.cancelMySignup, { signupId: signup });
    expect((await f.slotsOf(jobId))[5].filled).toBe(1);
    await expect(f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [slots[4].slotId] })).rejects.toThrow("Only a Parent of a current student");
    // Another Parent can't cancel it, and the one inside 48 hours is refused even for its owner.
    const near = await f.t.run(async ctx => (await ctx.db.query("volunteerSignups").withIndex("by_slotId_and_userId", q => q.eq("slotId", slots[0].slotId).eq("userId", f.ids.parentA.user)).unique())!._id);
    await expect(f.who.parentA.mutation(api.volunteer.cancelMySignup, { signupId: near })).rejects.toThrow("less than 48 hours");
  });
});

describe("posting a list", () => {
  it("refuses an end date after the season ends and accepts the last day", async () => {
    const f = await fixture();
    const today = todayKeyAt(Date.now());
    await f.t.run(async ctx => { await ctx.db.patch(f.ids.season, { endsAt: zonedWallTimeToUtc(addDays(today, 10), "12:00") }); });
    const post = (endDate: string) => f.who.coach.mutation(api.volunteerStaff.createList, { title: "Snacks", startDate: addDays(today, 1), endDate, repeat: "chosenDays", weekdays: [0, 1, 2, 3, 4, 5, 6], familiesPerSlot: 1 });
    await expect(post(addDays(today, 11))).rejects.toThrow("after this season ends on");
    expect((await post(addDays(today, 10))).slotCount).toBe(10);
  });

  it.each([
    ["each week, starting today", { repeat: "weekly" as const }, "The first week would already have started. Choose a start date from tomorrow on."],
    ["chosen days with a time window that began earlier today", { repeat: "chosenDays" as const, weekdays: [0, 1, 2, 3, 4, 5, 6], startTime: "00:00", endTime: "00:30" }, "The first spot would already have started."],
    ["chosen days, all day, starting today", { repeat: "chosenDays" as const, weekdays: [0, 1, 2, 3, 4, 5, 6] }, "The first day would already have started."],
  ])("refuses a list that starts with a spot already begun: %s", async (_name, shape, message) => {
    const f = await fixture();
    const today = todayKeyAt(Date.now());
    await expect(f.who.coach.mutation(api.volunteerStaff.createList, { title: "Snacks", startDate: today, endDate: addDays(today, 14), familiesPerSlot: 1, ...shape })).rejects.toThrow(message);
    expect(await f.who.coach.query(api.volunteerStaff.listLists, { asOf: f.asOf() })).toEqual([]);
  });

  it("changes families per slot only on spots that have not started, so a full past week can’t block it", async () => {
    const f = await fixture();
    const { jobId } = await f.makeList(2);
    const [first, second] = await f.slotsOf(jobId);
    await f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [first.slotId] });
    await f.who.parentB.mutation(api.volunteer.signUp, { slotIds: [first.slotId] });
    await f.t.run(async ctx => { await ctx.db.patch(first.slotId, { startsAt: Date.now() - 2 * HOUR, endsAt: Date.now() + HOUR }); });
    await f.who.coach.mutation(api.volunteerStaff.updateList, { jobId, familiesPerSlot: 1 });
    const slots = await f.slotsOf(jobId);
    expect([slots[0].capacity, slots[0].filled, slots[1].capacity]).toEqual([2, 2, 1]);
    await f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [second.slotId] });
    await expect(f.who.coach.mutation(api.volunteerStaff.updateList, { jobId, familiesPerSlot: 3 })).resolves.toBeNull();
    await f.who.parentB.mutation(api.volunteer.signUp, { slotIds: [second.slotId] });
    await expect(f.who.coach.mutation(api.volunteerStaff.updateList, { jobId, familiesPerSlot: 1 })).rejects.toThrow("Choose 2 or more");
  });
});

describe("staff tools", () => {
  it("finds a Parent by a student’s name and lists each Parent’s students", async () => {
    const f = await fixture();
    const found = await f.who.lead.query(api.volunteerStaff.searchParents, { search: "bea" });
    expect(found).toEqual([{ userId: f.ids.parentB.user, name: "Parent Blake", studentNames: ["Student Bea"] }]);
    const all = await f.who.coach.query(api.volunteerStaff.searchParents, {});
    expect(all.find(p => p.userId === f.ids.parentA.user)).toEqual({ userId: f.ids.parentA.user, name: "Parent Avery", studentNames: ["Student Sam"] });
    expect(all.every(p => p.studentNames.length > 0)).toBe(true);
    expect(await f.who.lead.query(api.volunteerStaff.searchParents, { search: "nobody by this name" })).toEqual([]);
  });

  it("won’t add a Parent to an event job when the event isn’t for their student", async () => {
    const f = await fixture();
    const eventId = await restrictedEvent(f, ["Student Sam"]);
    await f.who.lead.mutation(api.volunteerStaff.addEventJob, { eventId, title: "Cook", peopleNeeded: 3 });
    const [slotId] = (await f.who.lead.query(api.volunteerStaff.eventJobs, { eventId })).jobs[0].slots.map(s => s.slotId);
    await expect(f.who.lead.mutation(api.volunteerStaff.addVolunteer, { slotId, userId: f.ids.parentB.user })).rejects.toThrow("isn’t open to that Parent’s student");
    await f.who.lead.mutation(api.volunteerStaff.addVolunteer, { slotId, userId: f.ids.parentA.user });
  });

  it("tells the creator of a job a Parent canceled, or every Coach and Travel Lead when the creator no longer is one", async () => {
    const f = await fixture();
    const cancel = async (jobId: Id<"volunteerJobs">) => {
      const slots = await f.slotsOf(jobId);
      await f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [slots[5].slotId] });
      const [mine] = await f.who.parentA.query(api.volunteer.mySignups, { asOf: f.asOf() });
      await f.who.parentA.mutation(api.volunteer.cancelMySignup, { signupId: mine.signupId });
    };
    const { jobId } = await f.makeList(2, f.who.lead);
    await cancel(jobId);
    expect(await titlesOf(f, f.ids.lead.user)).toEqual(["A Parent canceled: Snacks for build night"]);
    expect(await titlesOf(f, f.ids.coach.user)).toEqual([]);
    await f.t.run(async ctx => { await ctx.db.patch(f.ids.lead.user, { travelLead: false }); });
    await cancel(jobId);
    expect(await titlesOf(f, f.ids.coach.user)).toEqual(["A Parent canceled: Snacks for build night"]);
    expect(await titlesOf(f, f.ids.lead.user)).toEqual(["A Parent canceled: Snacks for build night"]);
  });

  it("tells nobody about a spot that has already started when staff remove it", async () => {
    const f = await fixture();
    const { jobId } = await f.makeList(2);
    const slots = await f.slotsOf(jobId);
    await f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [slots[0].slotId] });
    await f.who.parentB.mutation(api.volunteer.signUp, { slotIds: [slots[0].slotId, slots[2].slotId] });
    await f.t.run(async ctx => { await ctx.db.patch(slots[0].slotId, { startsAt: Date.now() - HOUR, endsAt: Date.now() + HOUR }); });
    const signup = await f.t.run(async ctx => (await ctx.db.query("volunteerSignups").withIndex("by_slotId_and_userId", q => q.eq("slotId", slots[0].slotId).eq("userId", f.ids.parentA.user)).unique())!._id);
    await f.who.coach.mutation(api.volunteerStaff.removeVolunteer, { signupId: signup });
    expect(await f.notices(f.ids.parentA.user)).toEqual([]);
    expect(await f.who.coach.mutation(api.volunteerStaff.removeList, { jobId })).toEqual({ removedVolunteers: 1 });
    expect(await titlesOf(f, f.ids.parentB.user)).toEqual(["Volunteer list removed"]);
    await f.who.parentA.query(api.volunteer.mySignups, { asOf: f.asOf() });
  });
});

describe("reminders and the summary", () => {
  it.each([
    ["an open event", {}, 1],
    ["a canceled event", { cancelled: true }, 0],
    ["a Mentors-only event", { audienceKind: "mentorsOnly" }, 0],
    ["an archived event", { archived: true }, 0],
  ] as const)("%s", async (_name, over, reminders) => {
    const f = await fixture();
    const eventId = await f.addEvent();
    const tomorrow = addDays(todayKeyAt(Date.now()), 1);
    await f.who.coach.mutation(api.volunteerStaff.addEventJob, { eventId, title: "Set up", peopleNeeded: 2, timeSlots: [{ startsAt: zonedWallTimeToUtc(tomorrow, "10:00"), endsAt: zonedWallTimeToUtc(tomorrow, "12:00") }] });
    const [slotId] = (await f.who.coach.query(api.volunteerStaff.eventJobs, { eventId })).jobs[0].slots.map(s => s.slotId);
    await f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [slotId] });
    await f.t.run(async ctx => { await ctx.db.patch(eventId, over as never); });
    await f.t.mutation(internal.volunteerNotices.remindSlots, { now: zonedWallTimeToUtc(todayKeyAt(Date.now()), "16:00"), cursor: null });
    expect((await titlesOf(f, f.ids.parentA.user)).filter(t => t.startsWith("Volunteering tomorrow"))).toHaveLength(reminders);
  });

  it("ignores a spot that belongs to another season", async () => {
    const f = await fixture();
    const { jobId } = await f.makeList(2);
    const [tomorrow] = await f.slotsOf(jobId);
    await f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [tomorrow.slotId] });
    const old = await f.t.run(async ctx => (await ctx.db.query("seasons").take(5)).find(s => s.status === "archived")!._id);
    await f.t.run(async ctx => { await ctx.db.patch(tomorrow.slotId, { seasonId: old }); });
    await f.t.mutation(internal.volunteerNotices.remindSlots, { now: zonedWallTimeToUtc(todayKeyAt(Date.now()), "16:00"), cursor: null });
    expect(await titlesOf(f, f.ids.parentA.user)).toEqual([]);
  });

  it("words the 5 PM summary without a false count for new spots", () => {
    const item = (kind: string) => ({ category: "volunteer", kind, url: "/#volunteer" }) as never;
    expect(digestSummary("volunteer", [item("volunteerNew")])).toEqual({ title: "Volunteering: new volunteer spots", body: "Open Home to see them.", url: "/#volunteer" });
    expect(digestSummary("volunteer", [item("volunteerNew"), item("volunteerReminder"), item("volunteerReminder"), item("volunteerChange")]).title).toBe("Volunteering: new volunteer spots, 2 volunteer reminders, 1 change to a volunteer spot");
  });
});

// ---------- Round 3 ----------

afterEach(() => { vi.useRealTimers(); });

describe("an event the student is already on stays theirs", () => {
  it("keeps a Parent's volunteer spot, and tells them about new spots, after the student changes subteam", async () => {
    const f = await fixture();
    const sam = await studentIdOf(f, "Student Sam");
    await f.t.run(async ctx => { await ctx.db.patch(sam, { subteam: "Build" }); });
    const subteamEvent = async (name: string, signedUp: boolean) => {
      const eventId = await f.addEvent({ name, audienceKind: "subteams", audienceSubteams: ["Build"], mandatory: false });
      if (signedUp) await f.t.run(async ctx => { await ctx.db.insert("participants", { eventId, studentId: sam, status: "confirmed", createdAt: Date.now(), updatedAt: Date.now() }); });
      const { jobId } = await f.who.coach.mutation(api.volunteerStaff.addEventJob, { eventId, title: `Cook for ${name}`, peopleNeeded: 3 });
      const [slotId] = (await f.who.coach.query(api.volunteerStaff.eventJobs, { eventId })).jobs[0].slots.map(s => s.slotId);
      await f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [slotId] });
      return { eventId, jobId, slotId };
    };
    const onIt = await subteamEvent("Signed up before", true);
    const notOnIt = await subteamEvent("Never signed up", false);
    // The student moves to another subteam: the first event still shows on Home (they are on it); the second is no longer theirs.
    await f.t.run(async ctx => { await ctx.db.patch(sam, { subteam: "Other" }); });
    await sweep(f);
    const filled = async (eventId: Id<"events">) => (await f.who.coach.query(api.volunteerStaff.eventJobs, { eventId })).jobs[0].slots[0].filled;
    expect([await filled(onIt.eventId), await filled(notOnIt.eventId)]).toEqual([1, 0]);
    expect((await f.who.parentA.query(api.volunteer.openJobs, { asOf: f.asOf() })).events.map(e => e.event.name)).toEqual(["Signed up before"]);
    // New spots on that event still reach the Parent, and staff can still add them to another job there.
    const more = await f.who.coach.mutation(api.volunteerStaff.addEventJob, { eventId: onIt.eventId, title: "Clean up", peopleNeeded: 2 });
    await f.t.mutation(internal.volunteerNotices.announceNew, { jobId: more.jobId, cursor: null });
    expect((await f.notices(f.ids.parentA.user, true)).map(n => n.title)).toContain("Help needed: Signed up before");
    expect(await titlesOf(f, f.ids.parentB.user, true)).toEqual([]);
    const second = (await f.who.coach.query(api.volunteerStaff.eventJobs, { eventId: onIt.eventId })).jobs.find(j => j.title === "Clean up")!.slots[0].slotId;
    await f.who.coach.mutation(api.volunteerStaff.addVolunteer, { slotId: second, userId: f.ids.parentA.user });
    await f.who.parentA.mutation(api.volunteer.cancelMySignup, { signupId: await f.t.run(async ctx => (await ctx.db.query("volunteerSignups").withIndex("by_slotId_and_userId", q => q.eq("slotId", onIt.slotId).eq("userId", f.ids.parentA.user)).unique())!._id) });
  });
});

describe("the hourly run", () => {
  /** Tomorrow: a list spot, a time slot on one event and a job that follows another event; Parent A holds all three. */
  async function tomorrowsSpots() {
    vi.useFakeTimers();
    const today = todayKeyAt(Date.now());
    vi.setSystemTime(zonedWallTimeToUtc(today, "16:00"));
    const f = await fixture();
    const tomorrow = addDays(today, 1);
    const { jobId } = await f.makeList(2, f.who.lead, "Snacks");
    const listSlot = (await f.slotsOf(jobId))[0].slotId;
    const followEvent = await f.addEvent({ name: "Morning event", startsAt: zonedWallTimeToUtc(tomorrow, "10:00"), endsAt: zonedWallTimeToUtc(tomorrow, "12:00") });
    await f.who.coach.mutation(api.volunteerStaff.addEventJob, { eventId: followEvent, title: "Greet", peopleNeeded: 2 });
    const followSlot = (await f.who.coach.query(api.volunteerStaff.eventJobs, { eventId: followEvent })).jobs[0].slots[0].slotId;
    const timedEvent = await f.addEvent({ name: "Later event", startsAt: Date.now() + 9 * DAY, endsAt: Date.now() + 9 * DAY + 4 * HOUR });
    await f.who.coach.mutation(api.volunteerStaff.addEventJob, { eventId: timedEvent, title: "Set up", peopleNeeded: 2, timeSlots: [{ startsAt: zonedWallTimeToUtc(tomorrow, "14:00"), endsAt: zonedWallTimeToUtc(tomorrow, "16:00") }] });
    const timedSlot = (await f.who.coach.query(api.volunteerStaff.eventJobs, { eventId: timedEvent })).jobs[0].slots[0].slotId;
    await f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [listSlot, followSlot, timedSlot] });
    return f;
  }
  const reminders = async (f: Fixture) => (await titlesOf(f, f.ids.parentA.user)).filter(t => t.startsWith("Volunteering tomorrow")).sort();
  const wanted = ["Volunteering tomorrow: Greet", "Volunteering tomorrow: Set up", "Volunteering tomorrow: Snacks"];

  it("sweeps, then queues each reminder once: a list spot, a time slot and a job that follows its event", async () => {
    const f = await tomorrowsSpots();
    await f.t.mutation(internal.volunteerNotices.hourly, {});
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await reminders(f)).toEqual(wanted);
    expect(await reminders({ ...f, notices: f.notices } as Fixture)).toEqual(wanted);
    expect(await titlesOf(f, f.ids.parentB.user)).toEqual([]);
    // The separate reminder run that backs it up sends nothing twice.
    await f.t.mutation(internal.volunteerNotices.remindRun, { now: Date.now() });
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await reminders(f)).toEqual(wanted);
  });

  it("queues the reminders on their own too, so a sweep that stops partway can't cost a day of reminders", async () => {
    const f = await tomorrowsSpots();
    await f.t.mutation(internal.volunteerNotices.remindRun, { now: Date.now() });
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await reminders(f)).toEqual(wanted);
  });

  it("does nothing outside the 4 PM hour but the sweep", async () => {
    const f = await tomorrowsSpots();
    vi.setSystemTime(zonedWallTimeToUtc(todayKeyAt(Date.now()), "11:00"));
    await f.t.mutation(internal.volunteerNotices.hourly, {});
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await reminders(f)).toEqual([]);
  });
});

describe("a list can't run past the season", () => {
  it("uses the next May 31 when the season has no end date", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-12T18:00:00Z"));
    const f = await fixture();
    await f.t.run(async ctx => { await ctx.db.patch(f.ids.season, { endsAt: undefined }); });
    const today = todayKeyAt(Date.now());
    const year = Number(today.slice(0, 4)), may31 = `${Number(today.slice(5, 7)) >= 6 ? year + 1 : year}-05-31`;
    const post = (endDate: string) => f.who.coach.mutation(api.volunteerStaff.createList, { title: "Snacks", startDate: addDays(today, 1), endDate, repeat: "weekly", familiesPerSlot: 1 });
    await expect(post(addDays(may31, 1))).rejects.toThrow(`after this season ends on May 31, ${may31.slice(0, 4)}`);
    await expect(post(addDays(may31, 200))).rejects.toThrow("after this season ends");
    expect((await post(may31)).slotCount).toBeGreaterThan(0);
  });

  it("tells staff the last day, in every list and from a query for an empty page", async () => {
    const f = await fixture();
    const today = todayKeyAt(Date.now());
    const { jobId } = await f.makeList(1);
    const stored = new Date(Date.now() + 400 * DAY).toISOString().slice(0, 10);
    expect((await f.who.coach.query(api.volunteerStaff.listLists, { asOf: f.asOf() }))[0].seasonEndDate).toBe(stored);
    expect((await f.who.coach.query(api.volunteerStaff.getList, { jobId })).list.seasonEndDate).toBe(stored);
    expect(await f.who.lead.query(api.volunteerStaff.seasonEnd, { asOf: f.asOf() })).toEqual({ seasonEndDate: stored });
    await f.t.run(async ctx => { await ctx.db.patch(f.ids.season, { endsAt: undefined }); });
    const year = Number(today.slice(0, 4)), may31 = `${Number(today.slice(5, 7)) >= 6 ? year + 1 : year}-05-31`;
    expect((await f.who.coach.query(api.volunteerStaff.listLists, { asOf: f.asOf() }))[0].seasonEndDate).toBe(may31);
    await expect(f.who.mentor.query(api.volunteerStaff.seasonEnd, { asOf: f.asOf() })).rejects.toThrow("Only a Coach or Travel Lead");
  });
});

describe("moving an event across a DST change", () => {
  it("keeps each time slot at the same local time on the same relative day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-03-01T18:00:00Z"));
    const f = await fixture();
    const startsAt = zonedWallTimeToUtc("2027-03-12", "18:00"), endsAt = zonedWallTimeToUtc("2027-03-13", "02:00");
    const eventId = await f.addEvent({ startsAt, endsAt });
    const t = (date: string, time: string) => zonedWallTimeToUtc(date, time);
    await f.who.coach.mutation(api.volunteerStaff.addEventJob, { eventId, title: "Set up", peopleNeeded: 1, timeSlots: [{ startsAt: t("2027-03-12", "18:00"), endsAt: t("2027-03-12", "20:00") }, { startsAt: t("2027-03-13", "11:00"), endsAt: t("2027-03-13", "12:30") }] });
    // Daylight saving starts Sunday, March 14: three days later is one hour fewer in the way.
    await editEvent(f, eventId, { startsAt: t("2027-03-15", "18:00"), endsAt: t("2027-03-16", "02:00") });
    const times = (await f.who.coach.query(api.volunteerStaff.eventJobs, { eventId })).jobs[0].slots.map(s => [s.startsAt, s.endsAt]);
    expect(times).toEqual([[t("2027-03-15", "18:00"), t("2027-03-15", "20:00")], [t("2027-03-16", "11:00"), t("2027-03-16", "12:30")]]);
    // And back again.
    await editEvent(f, eventId, { startsAt, endsAt });
    expect((await f.who.coach.query(api.volunteerStaff.eventJobs, { eventId })).jobs[0].slots.map(s => [s.startsAt, s.endsAt])).toEqual([[t("2027-03-12", "18:00"), t("2027-03-12", "20:00")], [t("2027-03-13", "11:00"), t("2027-03-13", "12:30")]]);
  });
});

describe("notices about a change reach only volunteers who still qualify", () => {
  it("skips a Parent whose student was taken off the event, for a time change and for a restore", async () => {
    const f = await fixture();
    const eventId = await restrictedEvent(f, ["Student Sam", "Student Bea"]);
    await f.who.lead.mutation(api.volunteerStaff.addEventJob, { eventId, title: "Cook", peopleNeeded: 3 });
    const [slotId] = (await f.who.lead.query(api.volunteerStaff.eventJobs, { eventId })).jobs[0].slots.map(s => s.slotId);
    await f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [slotId] });
    await f.who.parentB.mutation(api.volunteer.signUp, { slotIds: [slotId] });
    await f.who.coach.mutation(api.eventAudienceEdit.change, { eventId, add: [], remove: [await studentIdOf(f, "Student Sam")] });
    const event = await f.t.run(async ctx => (await ctx.db.get(eventId))!);
    await editEvent(f, eventId, { startsAt: event.startsAt + DAY, endsAt: event.endsAt + DAY });
    await editEvent(f, eventId, { cancelled: true });
    await editEvent(f, eventId, { cancelled: false });
    expect((await titlesOf(f, f.ids.parentB.user)).sort()).toEqual(["Back on: Field Build Day", "Canceled: Field Build Day", "Time changed: Field Build Day"]);
    // The Parent who no longer qualifies hears only that it was canceled; the spot goes at the next sweep, with a notice.
    expect(await titlesOf(f, f.ids.parentA.user)).toEqual(["Canceled: Field Build Day"]);
  });
});

// ---------- Sweep once a day, plus right away on a change (efficiency P2-6, owner decisions D-2 and D-11) ----------

const FAKE = { toFake: ["setTimeout", "clearTimeout", "Date"] as ("setTimeout" | "clearTimeout" | "Date")[] };
const signupCount = (f: Fixture, userId: Id<"appUsers">, jobId?: Id<"volunteerJobs">) => f.t.run(async ctx =>
  (await ctx.db.query("volunteerSignups").withIndex("by_userId_and_createdAt", q => q.eq("userId", userId)).take(100)).filter(s => jobId === undefined || s.jobId === jobId).length);
const sweepStarts = (f: Fixture) => f.t.run(async ctx => (await ctx.db.system.query("_scheduled_functions").collect()).filter(row => row.name === "volunteerNotices:sweepEligibility" && (row.args[0] as { kind: string }).kind === "list").map(row => row.args[0] as { remind: boolean }));

describe("the sweep runs once a day", () => {
  it("over an idle day starts one full sweep, in the 4 PM hour, and queues tomorrow's reminders once", async () => {
    vi.useFakeTimers(FAKE);
    const today = todayKeyAt(Date.now());
    vi.setSystemTime(zonedWallTimeToUtc(today, "09:00"));
    const f = await fixture();
    const tomorrow = addDays(today, 1);
    const { jobId } = await f.makeList(2, f.who.lead, "Snacks");
    const slot = (await f.slotsOf(jobId))[0].slotId;
    await f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [slot] });
    expect(zonedWallTimeToUtc(tomorrow, "00:00")).toBeGreaterThan(Date.now());
    const reminders = async () => (await titlesOf(f, f.ids.parentA.user)).filter(t => t.startsWith("Volunteering tomorrow"));
    const tick = async (hour: number) => {
      vi.setSystemTime(zonedWallTimeToUtc(today, `${String(hour).padStart(2, "0")}:00`));
      await f.t.mutation(internal.volunteerNotices.hourly, {});
      await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    };
    for (let hour = 9; hour < 16; hour++) await tick(hour);
    expect(await sweepStarts(f)).toEqual([]);
    expect(await reminders()).toEqual([]);
    for (let hour = 16; hour < 24; hour++) await tick(hour);
    expect(await sweepStarts(f)).toEqual([expect.objectContaining({ remind: true })]);
    expect(await reminders()).toEqual(["Volunteering tomorrow: Snacks"]);
  });
});

describe("a change that can take a Parent's spots is checked right away, without a full sweep", () => {
  /** A list and an event job for Sam's and Bea's Parents (A and B); both Parents hold a spot on each. */
  async function twoJobs(f: Fixture) {
    const { jobId: listJob } = await f.makeList(2, f.who.lead);
    const listSlot = (await f.slotsOf(listJob))[5].slotId;
    const eventId = await restrictedEvent(f, ["Student Sam", "Student Bea"]);
    await f.who.lead.mutation(api.volunteerStaff.addEventJob, { eventId, title: "Cook", peopleNeeded: 3 });
    const eventJob = (await f.who.lead.query(api.volunteerStaff.eventJobs, { eventId })).jobs[0];
    for (const key of ["parentA", "parentB"] as const) await f.who[key].mutation(api.volunteer.signUp, { slotIds: [listSlot, eventJob.slots[0].slotId] });
    const eventJobId = await f.t.run(async ctx => (await ctx.db.query("volunteerJobs").withIndex("by_eventId_and_removedAt", q => q.eq("eventId", eventId)).unique())!._id);
    return { listJob, eventJobId, eventId };
  }
  const familyLinkOf = (f: Fixture, userId: Id<"appUsers">) => f.t.run(async ctx => (await ctx.db.query("familyLinks").withIndex("by_parentUserId", q => q.eq("parentUserId", userId)).first())!._id);

  it.each([
    ["a family link is removed (revokeFamilyLink)", async (f: Fixture) => { await f.who.coach.mutation(api.parentInvites.revokeFamilyLink, { linkId: await familyLinkOf(f, f.ids.parentA.user) }); }, { aList: 0, aEvent: 0 }],
    ["a student is made inactive (updateRoster)", async (f: Fixture) => { await f.who.coach.mutation(api.admin.updateRoster, { studentId: await studentIdOf(f, "Student Sam"), expectedRevision: 0, active: false, reason: "Left the team" }); }, { aList: 0, aEvent: 0 }],
    ["a student is taken off an event's list (eventAudienceEdit.change)", async (f: Fixture, eventId: Id<"events">) => { await f.who.coach.mutation(api.eventAudienceEdit.change, { eventId, add: [], remove: [await studentIdOf(f, "Student Sam")] }); }, { aList: 1, aEvent: 0 }],
  ] as const)("frees the stale spots promptly and leaves other Parents alone when %s", async (_name, change, expected) => {
    vi.useFakeTimers(FAKE);
    const f = await fixture();
    const { listJob, eventJobId, eventId } = await twoJobs(f);
    await change(f, eventId);
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect({ aList: await signupCount(f, f.ids.parentA.user, listJob), aEvent: await signupCount(f, f.ids.parentA.user, eventJobId) }).toEqual(expected);
    expect({ bList: await signupCount(f, f.ids.parentB.user, listJob), bEvent: await signupCount(f, f.ids.parentB.user, eventJobId) }).toEqual({ bList: 1, bEvent: 1 });
    const slots = await f.slotsOf(listJob);
    expect(slots[5].filled).toBe(1 + expected.aList);
    expect(await sweepStarts(f)).toEqual([]);
  });

  it("frees a subteam event's spots when the student moves to another subteam (updateRoster)", async () => {
    vi.useFakeTimers(FAKE);
    const f = await fixture();
    const eventId = await f.addEvent({ audienceKind: "subteams", audienceSubteams: ["Other"], mandatory: false });
    await f.who.lead.mutation(api.volunteerStaff.addEventJob, { eventId, title: "Cook", peopleNeeded: 3 });
    const slotId = (await f.who.lead.query(api.volunteerStaff.eventJobs, { eventId })).jobs[0].slots[0].slotId;
    await f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [slotId] });
    await f.who.coach.mutation(api.admin.updateRoster, { studentId: await studentIdOf(f, "Student Sam"), expectedRevision: 0, subteam: "Build" });
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await signupCount(f, f.ids.parentA.user)).toBe(0);
    expect(await titlesOf(f, f.ids.parentA.user)).toEqual(["Volunteer spot removed"]);
    expect(await sweepStarts(f)).toEqual([]);
  });
});

describe("a student who loses a secondary subteam or Leadership", () => {
  it.each([
    ["the CAD secondary subteam", "CAD", { secondarySubteam: "CAD" as const }, { secondarySubteam: null, leadership: false }],
    ["Leadership", "Leadership", { leadership: true }, { secondarySubteam: null, leadership: false }],
  ] as const)("frees the Parent's spots on an event for that group when they lose %s", async (_name, group, held, request) => {
    vi.useFakeTimers(FAKE);
    const f = await fixture();
    const studentId = await studentIdOf(f, "Student Sam");
    await f.t.run(async ctx => { await ctx.db.patch(studentId, held); });
    const eventId = await f.addEvent({ audienceKind: "subteams", audienceSubteams: [group], mandatory: false });
    await f.who.lead.mutation(api.volunteerStaff.addEventJob, { eventId, title: "Cook", peopleNeeded: 3 });
    const slotId = (await f.who.lead.query(api.volunteerStaff.eventJobs, { eventId })).jobs[0].slots[0].slotId;
    await f.who.parentA.mutation(api.volunteer.signUp, { slotIds: [slotId] });
    await f.who.coach.mutation(api.studentSubteams.setStudentSecondaryAndLeadership, { studentId, expectedRevision: 0, ...request });
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await signupCount(f, f.ids.parentA.user)).toBe(0);
    expect(await sweepStarts(f)).toEqual([]);
  });
});

describe("an event's check is paged by job", () => {
  it("frees the spots on every job of a busy event, more jobs than one page reads", async () => {
    vi.useFakeTimers(FAKE);
    const f = await fixture();
    const eventId = await restrictedEvent(f, ["Student Sam", "Student Bea"]);
    for (let n = 0; n < 7; n++) await f.who.lead.mutation(api.volunteerStaff.addEventJob, { eventId, title: `Job ${n}`, peopleNeeded: 3 });
    const slots = (await f.who.lead.query(api.volunteerStaff.eventJobs, { eventId })).jobs.map(job => job.slots[0].slotId);
    for (const key of ["parentA", "parentB"] as const) await f.who[key].mutation(api.volunteer.signUp, { slotIds: slots });
    await f.who.coach.mutation(api.eventAudienceEdit.change, { eventId, add: [], remove: [await studentIdOf(f, "Student Sam")] });
    await f.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect([await signupCount(f, f.ids.parentA.user), await signupCount(f, f.ids.parentB.user)]).toEqual([0, 7]);
  });
});

describe("the sweep skips jobs of events that are over", () => {
  /** Four event jobs on events that ended three days ago, each with `slots` slots holding a Parent who no longer qualifies. */
  async function pastJobs(slots: number) {
    const f = await fixture();
    await f.t.run(async ctx => {
      for (let n = 0; n < 4; n++) {
        const startsAt = Date.now() - 3 * DAY;
        const eventId = await ctx.db.insert("events", { seasonId: f.ids.season, name: `Past ${n}`, type: "Team", startsAt, endsAt: startsAt + 8 * HOUR, destination: "Build site", travel: "Own", overnight: false, roomingEnabled: false, feeCents: 0, signupMode: "open", allowWithdrawal: true, permissionRequired: false, firstRequired: false, archived: false });
        const jobId = await ctx.db.insert("volunteerJobs", { seasonId: f.ids.season, kind: "eventJob", eventId, title: `Past job ${n}`, capacity: 2, createdBy: f.ids.coach.user, createdAt: Date.now() });
        for (let s = 0; s < slots; s++) {
          const slotId = await ctx.db.insert("volunteerSlots", { jobId, seasonId: f.ids.season, eventId, kind: "event", allDay: false, capacity: 2, filled: 1 });
          await ctx.db.insert("volunteerSignups", { slotId, jobId, userId: f.ids.unlinked.user, createdAt: Date.now() });
        }
      }
    });
    return f;
  }
  const documentsRead = async (f: Fixture) => await f.t.run(async ctx => {
    await ctx.runMutation(internal.volunteerNotices.sweepEligibility, { now: Date.now(), kind: "eventJob", cursor: null, remind: false });
    return (await ctx.meta.getTransactionMetrics()).documentsRead.used;
  });

  it("reads no slots or sign-ups of a past event's job: the cost does not grow with them", async () => {
    const without = await documentsRead(await pastJobs(0));
    const f = await pastJobs(3);
    const withSlots = await documentsRead(f);
    expect(withSlots).toBe(without);
    // Nothing of theirs is touched, even though their Parent would not qualify.
    expect(await signupCount(f, f.ids.unlinked.user)).toBe(12);
  });
});
