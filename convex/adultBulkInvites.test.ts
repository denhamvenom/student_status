/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convexTest } from "convex-test";
import rateLimiter from "@convex-dev/rate-limiter/test";
import { api } from "./_generated/api";
import schema from "./schema";
import { tokenHash } from "./lib/invitationIdentity";
const emailSetUp = vi.hoisted(() => ({ on: true }));
vi.mock("./lib/parentInviteEmail", () => ({ parentInviteEmailConfiguration: () => !emailSetUp.on ? null : ({ apiKey: "synthetic", from: "Synthetic <test@example.invalid>", replyTo: "test@example.invalid", origin: "https://example.invalid" }) }));
const modules = import.meta.glob("./**/*.ts");
// Fake timers keep the queued invitation emails from running on their own, so each test decides when (and whether) they are sent.
const fetched = vi.fn(async (_url: string, _init: { body: string }) => new Response(JSON.stringify({ id: "synthetic" }), { status: 200 }));
beforeEach(() => { emailSetUp.on = true; vi.useFakeTimers(); fetched.mockClear(); vi.stubGlobal("fetch", fetched); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

type Role = "coach" | "otherCoach" | "inactiveCoach" | "mentor" | "travelLead" | "parent" | "student";
const accounts: Record<Role, { role: "coach" | "mentor" | "parent" | "student"; travelLead: boolean; active?: boolean }> = {
  coach: { role: "coach", travelLead: false }, otherCoach: { role: "coach", travelLead: false }, inactiveCoach: { role: "coach", travelLead: false, active: false },
  mentor: { role: "mentor", travelLead: false }, travelLead: { role: "mentor", travelLead: true },
  parent: { role: "parent", travelLead: false }, student: { role: "student", travelLead: false },
};
async function fixture() {
  const t = convexTest(schema, modules);
  rateLimiter.register(t);
  const insertAccount = (role: Role) => t.run(async ctx => {
    const authUserId = await ctx.db.insert("users", { email: `${role}@example.org`, name: role });
    const userId = await ctx.db.insert("appUsers", { authUserId, email: `${role}@example.org`, name: role, travelLead: accounts[role].travelLead, role: accounts[role].role, financialEdit: false, active: accounts[role].active ?? true });
    return { authUserId, userId };
  });
  const auths = {} as Record<Role, Awaited<ReturnType<typeof insertAccount>>>;
  for (const role of Object.keys(accounts) as Role[]) auths[role] = await insertAccount(role);
  const as = (role: Role) => t.withIdentity({ subject: `${auths[role].authUserId}|session` });
  // A Parent who also holds Travel Lead access, signed in with that role selected.
  const lead = await t.run(async ctx => {
    const authUserId = await ctx.db.insert("users", { email: "parentlead@example.org", name: "Parent Lead" });
    const userId = await ctx.db.insert("appUsers", { authUserId, email: "parentlead@example.org", name: "Parent Lead", role: "parent", parentStaffAccess: "travelLead", travelLead: false, financialEdit: false, active: true });
    const session = await ctx.db.insert("authSessions", { userId: authUserId, expirationTime: Date.now() + 86400_000 });
    await ctx.db.insert("operatingRoles", { sessionId: session, userId, role: "travelLead", accessRevision: 0 });
    return { authUserId, session };
  });
  const parentLead = t.withIdentity({ subject: `${lead.authUserId}|${lead.session}` });
  return { t, auths, as, coach: as("coach"), parentLead };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
const key = () => `upload-${crypto.randomUUID()}`;
const person = (email: string, over: Partial<{ name: string; role: string; financialEdit: boolean; healthExport: boolean }> = {}) => ({ name: "Ana Rivera", email, role: "mentor", financialEdit: false, healthExport: false, ...over });
const invitations = (f: Fixture) => f.t.run(ctx => ctx.db.query("adultInvitations").take(300));
const writes = async (f: Fixture) => ({ invitations: await invitations(f), batches: await f.t.run(ctx => ctx.db.query("adultInviteBatches").take(10)), audit: await f.t.run(ctx => ctx.db.query("audit").take(500)) });
const inviteBase = (f: Fixture) => ({ role: "mentor" as const, travelLead: false, financialEdit: false, healthExport: false, createdBy: f.auths.coach.userId });
const single = (email: string) => ({ email, role: "mentor" as const, travelLead: false, financialEdit: false, healthExport: false });
const char = (code: number) => String.fromCharCode(code);

describe("bulk adult invitations", () => {
  it("lets a Coach invite many Mentors and Travel Leads, storing names and writing the same audit entry as a single invitation", async () => {
    const f = await fixture();
    const outcome = await f.coach.mutation(api.adultBulkInvites.create, { idempotencyKey: key(), rows: [
      person(" Ana@Example.org ", { name: "  José   O’Neil-García " }),
      person("lead@example.org", { name: "Lee Lead", role: "Travel Lead", financialEdit: true, healthExport: true }),
      person("noname@example.org", { name: "" }),
    ] });
    expect(outcome).toMatchObject({ created: 3, skipped: 0 });
    const rows = await invitations(f);
    expect(rows.map(row => [row.email, row.name, row.role, row.travelLead, row.financialEdit, row.healthExport, row.status, row.emailStatus]).sort()).toEqual([
      ["ana@example.org", "José O’Neil-García", "mentor", false, false, false, "pending", "queued"],
      ["lead@example.org", "Lee Lead", "mentor", true, true, true, "pending", "queued"],
      ["noname@example.org", undefined, "mentor", false, false, false, "pending", "queued"],
    ]);
    const entries = (await f.t.run(ctx => ctx.db.query("audit").take(50))).filter(entry => entry.entity === "adultInvitations");
    expect(entries).toHaveLength(3);
    expect(entries.every(entry => entry.action === "create" && entry.actorId === f.auths.coach.userId)).toBe(true);
    expect(JSON.parse(entries.find(entry => entry.beforeJson === undefined && entry.afterJson?.includes("Lee Lead"))!.afterJson!)).toMatchObject({ email: "lead@example.org", name: "Lee Lead", role: "mentor", travelLead: true, financialEdit: true, healthExport: true });
    const result = await f.coach.query(api.adultBulkInvites.result, { batchId: outcome.batchId });
    expect(result?.rows.map(row => [row.email, row.outcome, row.emailStatus])).toEqual([["ana@example.org", "created", "queued"], ["lead@example.org", "created", "queued"], ["noname@example.org", "created", "queued"]]);
    const listed = await f.coach.query(api.accounts.invitations, { paginationOpts: { numItems: 10, cursor: null } });
    expect(listed.page.find(row => row.email === "ana@example.org")?.name).toBe("José O’Neil-García");
  });

  it("spaces the queued emails apart", async () => {
    const f = await fixture();
    await f.coach.mutation(api.adultBulkInvites.create, { idempotencyKey: key(), rows: ["a", "b", "c"].map(name => person(`${name}@example.org`)) });
    const sends = (await f.t.run(async ctx => (await ctx.db.system.query("_scheduled_functions").take(50)).filter(job => job.name.includes("adultInviteEmail:send")).map(job => job.scheduledTime))).sort((a, b) => a - b);
    expect(sends).toHaveLength(3);
    expect(sends[1] - sends[0]).toBeGreaterThanOrEqual(500); expect(sends[2] - sends[1]).toBeGreaterThanOrEqual(500);
  });

  describe("who can use it", () => {
    it.each(["mentor", "travelLead", "parent", "student", "inactiveCoach", "parentLead"] as const)("refuses a %s without writing anything", async who => {
      const f = await fixture();
      const caller = who === "parentLead" ? f.parentLead : f.as(who);
      const before = await writes(f);
      await expect(caller.mutation(api.adultBulkInvites.create, { idempotencyKey: key(), rows: [person("new@example.org")] })).rejects.toThrow();
      await expect(caller.query(api.adultBulkInvites.preview, { emails: ["new@example.org"], asOf: Date.now() })).rejects.toThrow();
      expect(await writes(f)).toEqual(before);
    });

    it("refuses a caller who is not signed in", async () => {
      const f = await fixture();
      await expect(f.t.mutation(api.adultBulkInvites.create, { idempotencyKey: key(), rows: [person("new@example.org")] })).rejects.toThrow();
      await expect(f.t.query(api.adultBulkInvites.preview, { emails: ["new@example.org"], asOf: Date.now() })).rejects.toThrow();
      expect(await invitations(f)).toHaveLength(0);
    });

    it("shows an upload's results only to the Coach who sent it", async () => {
      const f = await fixture();
      const { batchId } = await f.coach.mutation(api.adultBulkInvites.create, { idempotencyKey: key(), rows: [person("one@example.org")] });
      expect(await f.coach.query(api.adultBulkInvites.result, { batchId })).toMatchObject({ created: 1 });
      expect(await f.as("otherCoach").query(api.adultBulkInvites.result, { batchId })).toBeNull();
      for (const caller of [f.as("mentor"), f.as("travelLead"), f.as("parent"), f.as("student"), f.as("inactiveCoach"), f.parentLead, f.t]) await expect(caller.query(api.adultBulkInvites.result, { batchId })).rejects.toThrow();
    });
  });

  describe("what a row may contain", () => {
    const names = [
      ["a name with a zero-width character", `Ana${char(0x200b)}Rivera`, "unusual characters"],
      ["a name with a right-to-left override", `Ana${char(0x202e)}Rivera`, "unusual characters"],
      ["a name with a control character", `Ana${char(7)}Rivera`, "unusual characters"],
      ["a name with markup characters", "<b>Ana</b>", "unusual characters"],
      ["a name that is a web address", "https://example.org", "web address or email"],
      ["a name with www.", "Visit www.example.org", "web address or email"],
      ["a name with an @", "ana@example.org", "web address or email"],
      ["a name with a broken character", `Jos${char(0xfffd)}`, "CSV UTF-8"],
      ["a name that was read in the wrong encoding", `Jos${char(0x92)}`, "CSV UTF-8"],
      ["a name that is too long", "x".repeat(101), "100 characters"],
    ] as const;
    const cases: Array<[string, ReturnType<typeof person>, string]> = [
      ["a Coach row", person("c@example.org", { role: "Coach" }), "Coaches can’t be invited from a file"],
      ["money editing without Travel Lead", person("m@example.org", { financialEdit: true }), "only for Travel Leads"],
      ["health export without Travel Lead", person("h@example.org", { healthExport: true }), "only for Travel Leads"],
      ["a role that isn't offered", person("r@example.org", { role: "Parent" }), "Choose Mentor or Travel Lead"],
      ["an email that isn't valid", person("not-an-email"), "doesn’t look right"],
      ["the template's example row", person("example.person@example.invalid", { name: "Example Person" }), "Remove the example row before sending."],
      ...names.map(([label, name, message]): [string, ReturnType<typeof person>, string] => [label, person("n@example.org", { name }), message]),
    ];
    it.each(cases)("rejects the whole upload for %s, naming the email", async (_label, row, message) => {
      const f = await fixture();
      const before = await writes(f);
      await expect(f.coach.mutation(api.adultBulkInvites.create, { idempotencyKey: key(), rows: [person("ok@example.org"), row] })).rejects.toThrow(message);
      await expect(f.coach.mutation(api.adultBulkInvites.create, { idempotencyKey: key(), rows: [row] })).rejects.toThrow(row.email.trim().toLowerCase());
      expect(await writes(f)).toEqual(before);
    });

    it("accepts zero-width joiners and non-joiners, as used in Persian and Indic names", async () => {
      const f = await fixture();
      const names = [`می${char(0x200c)}خواهم`, `क${char(0x094d)}${char(0x200d)}ष`];
      expect(await f.coach.mutation(api.adultBulkInvites.create, { idempotencyKey: key(), rows: names.map((name, index) => person(`joiner${index}@example.org`, { name })) })).toMatchObject({ created: 2 });
      expect((await invitations(f)).map(row => row.name).sort()).toEqual([...names].sort());
    });

    it("rejects the same email twice in one file", async () => {
      const f = await fixture();
      await expect(f.coach.mutation(api.adultBulkInvites.create, { idempotencyKey: key(), rows: [person("same@example.org"), person(" SAME@example.org ")] })).rejects.toThrow("more than once");
      expect(await invitations(f)).toHaveLength(0);
    });

    it("allows 50 people and refuses 51 or none", async () => {
      const f = await fixture();
      const many = (count: number) => Array.from({ length: count }, (_, index) => person(`person${index}@example.org`));
      await expect(f.coach.mutation(api.adultBulkInvites.create, { idempotencyKey: key(), rows: many(51) })).rejects.toThrow("between 1 and 50");
      await expect(f.coach.mutation(api.adultBulkInvites.create, { idempotencyKey: key(), rows: [] })).rejects.toThrow("between 1 and 50");
      expect(await invitations(f)).toHaveLength(0);
      expect(await f.coach.mutation(api.adultBulkInvites.create, { idempotencyKey: key(), rows: many(50) })).toMatchObject({ created: 50 });
    });
  });

  it("skips emails that already have an account or an open invitation and replaces nothing", async () => {
    const f = await fixture();
    const now = Date.now();
    const base = inviteBase(f);
    const { open, expired } = await f.t.run(async ctx => ({
      open: await ctx.db.insert("adultInvitations", { ...base, email: "open@example.org", tokenHash: "open", status: "pending", createdAt: now - 2 * 3600_000, expiresAt: now + 86400_000 }),
      expired: await ctx.db.insert("adultInvitations", { ...base, email: "expired@example.org", tokenHash: "expired", status: "pending", createdAt: now - 9 * 86400_000, expiresAt: now - 86400_000 }),
    }));
    const emails = ["mentor@example.org", "open@example.org", "expired@example.org", "fresh@example.org"];
    const review = await f.coach.query(api.adultBulkInvites.preview, { emails, asOf: now });
    expect(review.rows.map(row => [row.skip, row.reason])).toEqual([["account", "Already has an account"], ["pending", "Already has an open invitation"], [null, null], [null, null]]);
    const outcome = await f.coach.mutation(api.adultBulkInvites.create, { idempotencyKey: key(), rows: emails.map(email => person(email)) });
    expect(outcome).toMatchObject({ created: 2, skipped: 2 });
    expect((await f.coach.query(api.adultBulkInvites.result, { batchId: outcome.batchId }))?.rows.map(row => [row.email, row.outcome, row.reason, row.emailStatus])).toEqual([
      ["mentor@example.org", "skipped", "Already has an account", null], ["open@example.org", "skipped", "Already has an open invitation", null], ["expired@example.org", "created", null, "queued"], ["fresh@example.org", "created", null, "queued"],
    ]);
    expect((await f.t.run(ctx => ctx.db.get(open)))?.status).toBe("pending");
    expect((await f.t.run(ctx => ctx.db.get(expired)))?.status).toBe("replaced");
    expect((await invitations(f)).filter(row => row.email === "open@example.org")).toHaveLength(1);
  });

  it("tells the review step only whether invitation email is set up", async () => {
    const f = await fixture();
    const ask = () => f.coach.query(api.adultBulkInvites.preview, { emails: [], asOf: Date.now() });
    expect(await ask()).toEqual({ emailReady: true, rows: [] });
    emailSetUp.on = false;
    expect(await ask()).toEqual({ emailReady: false, rows: [] });
  });

  describe("the one-hour wait", () => {
    it("skips an email invited less than an hour ago in an upload", async () => {
      const f = await fixture();
      await f.t.run(ctx => ctx.db.insert("adultInvitations", { ...inviteBase(f), email: "recent@example.org", tokenHash: "recent", status: "revoked", createdAt: Date.now() - 10 * 60_000, expiresAt: Date.now() + 86400_000 }));
      const outcome = await f.coach.mutation(api.adultBulkInvites.create, { idempotencyKey: key(), rows: [person("recent@example.org")] });
      expect(outcome).toMatchObject({ created: 0, skipped: 1 });
      expect((await f.coach.query(api.adultBulkInvites.result, { batchId: outcome.batchId }))?.rows[0]).toMatchObject({ outcome: "skipped", reason: "Invited less than an hour ago" });
    });

    it("makes the single form replace an open invitation older than an hour, and refuse one sent within the hour", async () => {
      const f = await fixture();
      const now = Date.now();
      const base = inviteBase(f);
      const old = await f.t.run(ctx => ctx.db.insert("adultInvitations", { ...base, email: "old@example.org", tokenHash: "old", status: "pending", createdAt: now - 2 * 3600_000, expiresAt: now + 86400_000 }));
      const fresh = await f.t.run(ctx => ctx.db.insert("adultInvitations", { ...base, email: "fresh@example.org", tokenHash: "fresh", status: "pending", createdAt: now - 10 * 60_000, expiresAt: now + 86400_000 }));
      await f.coach.mutation(api.accounts.inviteAdult, single("old@example.org"));
      expect((await f.t.run(ctx => ctx.db.get(old)))?.status).toBe("replaced");
      expect((await invitations(f)).filter(row => row.email === "old@example.org" && row.status === "pending")).toHaveLength(1);
      await expect(f.coach.mutation(api.accounts.inviteAdult, single("fresh@example.org"))).rejects.toThrow("less than one hour ago");
      expect((await f.t.run(ctx => ctx.db.get(fresh)))?.status).toBe("pending");
    });
  });

  it("limits one Coach to 100 invitations from files in a day, counting only invitations that are created", async () => {
    const f = await fixture();
    const many = (from: number, count: number) => Array.from({ length: count }, (_, index) => person(`person${from + index}@example.org`));
    await f.coach.mutation(api.adultBulkInvites.create, { idempotencyKey: key(), rows: many(0, 50) });
    await f.coach.mutation(api.adultBulkInvites.create, { idempotencyKey: key(), rows: [...many(0, 10), ...many(50, 40)] }); // 10 already invited: skipped, not counted
    expect(await invitations(f)).toHaveLength(90);
    const before = await writes(f);
    await expect(f.coach.mutation(api.adultBulkInvites.create, { idempotencyKey: key(), rows: many(100, 11) })).rejects.toThrow("up to 100 invitations");
    expect(await writes(f)).toEqual(before);
    expect(await f.coach.mutation(api.adultBulkInvites.create, { idempotencyKey: key(), rows: many(100, 10) })).toMatchObject({ created: 10 });
    expect(await f.as("otherCoach").mutation(api.adultBulkInvites.create, { idempotencyKey: key(), rows: many(200, 5) })).toMatchObject({ created: 5 });
    vi.advanceTimersByTime(24 * 3600_000);
    expect(await f.coach.mutation(api.adultBulkInvites.create, { idempotencyKey: key(), rows: many(300, 20) })).toMatchObject({ created: 20 });
  });

  it("gives the allowance back gradually, and says roughly when to try again", async () => {
    const f = await fixture();
    const many = (from: number, count: number) => Array.from({ length: count }, (_, index) => person(`person${from + index}@example.org`));
    await f.coach.mutation(api.adultBulkInvites.create, { idempotencyKey: key(), rows: many(0, 50) });
    await f.coach.mutation(api.adultBulkInvites.create, { idempotencyKey: key(), rows: many(50, 50) });
    await expect(f.coach.mutation(api.adultBulkInvites.create, { idempotencyKey: key(), rows: many(100, 10) })).rejects.toThrow(/refills gradually.*in about \d+ hours?/);
    vi.advanceTimersByTime(12 * 3600_000); // half a day gives back about half
    await expect(f.coach.mutation(api.adultBulkInvites.create, { idempotencyKey: key(), rows: many(100, 49) })).resolves.toMatchObject({ created: 49 });
    await expect(f.coach.mutation(api.adultBulkInvites.create, { idempotencyKey: key(), rows: many(200, 5) })).rejects.toThrow("up to 100 invitations");
  });

  it("answers a repeated submit with the first result and creates nothing twice", async () => {
    const f = await fixture();
    const idempotencyKey = key();
    const rows = [person("one@example.org"), person("two@example.org")];
    const first = await f.coach.mutation(api.adultBulkInvites.create, { idempotencyKey, rows });
    const again = await f.coach.mutation(api.adultBulkInvites.create, { idempotencyKey, rows: [{ ...rows[0], email: " ONE@example.org " }, rows[1]] });
    expect(again).toEqual(first);
    expect(await invitations(f)).toHaveLength(2);
    expect(await f.t.run(ctx => ctx.db.query("audit").take(50))).toHaveLength(2);
    await expect(f.coach.mutation(api.adultBulkInvites.create, { idempotencyKey, rows: [rows[0]] })).rejects.toThrow("already sent");
    expect(await invitations(f)).toHaveLength(2);
  });

  it.each([
    ["the sign-in has a name", "Google Name", "Google Name"],
    ["the sign-in has no name", undefined, "Typed Name"],
    ["an email-code sign-in names the account by its address", " Adult@Example.org ", "Typed Name"],
  ])("when %s, the account is named %s", async (_label, signInName, expected) => {
    const f = await fixture();
    await f.coach.mutation(api.adultBulkInvites.create, { idempotencyKey: key(), rows: [person("adult@example.org", { name: "Typed Name" })] });
    const token = "b".repeat(64);
    const [invitation] = await invitations(f);
    await f.t.run(async ctx => ctx.db.patch(invitation._id, { tokenHash: await tokenHash(token) }));
    const authUserId = await f.t.run(async ctx => {
      const id = await ctx.db.insert("users", { email: "adult@example.org", emailVerificationTime: 1, ...(signInName ? { name: signInName } : {}) });
      await ctx.db.insert("authAccounts", { userId: id, provider: "google", providerAccountId: "adult", emailVerified: "adult@example.org" });
      return id;
    });
    const accepted = await f.t.withIdentity({ subject: `${authUserId}|session` }).mutation(api.accounts.accept, { token });
    expect((await f.t.run(ctx => ctx.db.get(accepted.userId)))?.name).toBe(expected);
  });

  it("greets the person by name in the invitation email, with the name made safe for the page", async () => {
    const f = await fixture();
    await f.coach.mutation(api.adultBulkInvites.create, { idempotencyKey: key(), rows: [person("adult@example.org", { name: "Ana O'Neil & Sons" })] });
    vi.advanceTimersByTime(1000); await f.t.finishInProgressScheduledFunctions(); // the first email only; the 20-minute "stalled" check is left unrun
    expect(fetched).toHaveBeenCalledTimes(1);
    const body = JSON.parse(fetched.mock.calls[0][1].body) as { text: string; html: string; subject: string };
    expect(body.text.startsWith("Hi Ana O'Neil & Sons,\n\n")).toBe(true);
    expect(body.html).toContain("<p>Hi Ana O'Neil &amp; Sons,</p>");
    expect(body.subject).toBe("Mentor invitation to Venom Status");
  });
});
