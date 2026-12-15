import { ConvexError, v } from "convex/values";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { activeSeason, audit, requireRole, viewer } from "./lib/access";
import { mediaRolesForList } from "./lib/mediaAccess";
import { mediaRoleValidator, type MediaRole } from "./lib/mediaValidators";

// Coach-only grants for Venom Media (IMPLEMENTATION.md 3.2). The grant lives in `mediaAccess`, never on appUsers.
// expectedRevision is the `revision` of the user's mediaAccess row, and 0 when the user has no row yet.

const staleMessage = "This account changed since you opened it. Reload to see the latest, then try again.";
const adultRoleValidator = mediaRoleValidator;
const studentRoleValidator = v.union(v.literal("none"), v.literal("editor"), v.literal("reviewer")); // a Student is never Admin

/** Coach-only, decided on the STORED role (a Parent's session role can be "mentor" but never "coach"). */
async function requireCoach(ctx: MutationCtx | QueryCtx): Promise<Doc<"appUsers">> {
  const signedIn = await viewer(ctx);
  const stored = await ctx.db.get(signedIn._id);
  if (!stored) throw new ConvexError("Your account was not found. Sign in again.");
  requireRole(stored, "coach");
  return stored;
}

function cleanReason(reason: string): string {
  const trimmed = reason.trim();
  if (!trimmed || trimmed.length > 1000) throw new ConvexError("Enter a reason (up to 1,000 characters).");
  return trimmed;
}

type GrantRow = Pick<Doc<"mediaAccess">, "role" | "revision" | "studentId" | "seasonId" | "grantedAtAccessRevision">;
type Binding = Pick<GrantRow, "studentId" | "seasonId" | "grantedAtAccessRevision">;
function summary(row: GrantRow | null) {
  return row
    ? { role: row.role, revision: row.revision, studentId: row.studentId ?? null, seasonId: row.seasonId ?? null, grantedAtAccessRevision: row.grantedAtAccessRevision ?? null }
    : { role: "none" as const, revision: 0, studentId: null, seasonId: null, grantedAtAccessRevision: null };
}
const grantRow = (ctx: QueryCtx, userId: Id<"appUsers">) => ctx.db.query("mediaAccess").withIndex("by_userId", q => q.eq("userId", userId)).unique();
/** A revoke keeps what the row was bound to, so the audit trail and the row still say what was revoked. */
const keepBinding = (row: Doc<"mediaAccess">): Binding => ({ studentId: row.studentId, seasonId: row.seasonId, grantedAtAccessRevision: row.grantedAtAccessRevision });

/** One row per user: patch the existing row or insert the first one, check the revision, and write the audit row. */
async function writeGrant(ctx: MutationCtx, actor: Doc<"appUsers">, userId: Id<"appUsers">, row: Doc<"mediaAccess"> | null, role: MediaRole, expectedRevision: number, reason: string, bound: Binding) {
  if ((row?.revision ?? 0) !== expectedRevision) throw new ConvexError(staleMessage);
  const fields = { role, studentId: bound.studentId, seasonId: bound.seasonId, grantedAtAccessRevision: bound.grantedAtAccessRevision, revision: (row?.revision ?? 0) + 1, grantedBy: actor._id, updatedAt: Date.now() };
  let after: GrantRow;
  if (row) { await ctx.db.patch(row._id, fields); after = { ...row, ...fields }; }
  else { await ctx.db.insert("mediaAccess", { userId, ...fields }); after = fields; }
  await audit(ctx, actor, "mediaAccess", userId, "setMediaRole", summary(row), summary(after), reason);
}

export const setMediaRoleForAdult = mutation({
  args: { userId: v.id("appUsers"), role: adultRoleValidator, expectedRevision: v.number(), reason: v.string() }, returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await requireCoach(ctx);
    const reason = cleanReason(args.reason);
    const target = await ctx.db.get(args.userId);
    if (!target) throw new ConvexError("This account was not found. Reload the list, then try again.");
    const row = await grantRow(ctx, target._id);
    if (target.role === "student") throw new ConvexError("Venom Media access for a Student is set on the student's record. Open the student, then try again.");
    // Taking access away is always allowed when there is a row to clear, whatever state the account is in now.
    if (args.role === "none" && row) {
      await writeGrant(ctx, actor, target._id, row, "none", args.expectedRevision, reason, keepBinding(row));
      return null;
    }
    if (target.role === "coach") throw new ConvexError("Coaches already have full access to Venom Media. Choose a Mentor or a Parent.");
    if (!target.active) throw new ConvexError("This account is inactive. Reactivate it before changing its Venom Media access.");
    // The grant is bound to the access settings it was made under (a later change needs a new grant).
    const revision = target.accessRevision ?? 0;
    if (target.role === "mentor") {
      await writeGrant(ctx, actor, target._id, row, args.role, args.expectedRevision, reason, { grantedAtAccessRevision: revision });
      return null;
    }
    if (!target.parentStaffAccess) throw new ConvexError("This Parent does not have staff access. Give staff access first, then try again.");
    if (args.role === "admin") throw new ConvexError("A Parent can be an Editor or a Reviewer, not an Admin. Choose Editor or Reviewer.");
    // A Parent grant is also bound to this season.
    await writeGrant(ctx, actor, target._id, row, args.role, args.expectedRevision, reason, { seasonId: (await activeSeason(ctx))._id, grantedAtAccessRevision: revision });
    return null;
  },
});

export const setMediaRoleForStudent = mutation({
  args: { studentId: v.id("students"), role: studentRoleValidator, expectedRevision: v.number(), reason: v.string() }, returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await requireCoach(ctx);
    const reason = cleanReason(args.reason);
    const student = await ctx.db.get(args.studentId);
    if (!student) throw new ConvexError("This student was not found. Reload the roster, then try again.");
    const row = student.userId ? await grantRow(ctx, student.userId) : null;
    // Taking access away is always allowed when the student's sign-in has a Student row to clear (a row with no studentId is not one), whatever state the roster record is in now.
    if (args.role === "none" && row?.studentId !== undefined && student.userId) {
      await writeGrant(ctx, actor, student.userId, row, "none", args.expectedRevision, reason, keepBinding(row));
      return null;
    }
    const season = await activeSeason(ctx);
    // "Active student" is defined as in studentAccess(): student.active and on the active season's roster.
    if (!student.active || student.seasonId !== season._id) throw new ConvexError("This student is not on the current roster. Reload the roster, then try again.");
    if (!student.userId) throw new ConvexError("This student does not have a sign-in yet. Give them an invitation code on Join requests, then try again.");
    const user = await ctx.db.get(student.userId);
    if (!user || !user.active || user.role !== "student") throw new ConvexError("This student's sign-in is missing or inactive. Check their account, then try again.");
    await writeGrant(ctx, actor, user._id, row, args.role, args.expectedRevision, reason, { studentId: student._id, seasonId: season._id });
    return null;
  },
});

/** Same shape as the page limits in retentionReview.ts: at most 50 rows, and a cap on rows read. */
function boundedPage(options: typeof paginationOptsValidator.type) {
  if (!Number.isInteger(options.numItems) || options.numItems < 1 || options.numItems > 50) throw new ConvexError("Venom Media access could not load. Reload the page and try again.");
  if (options.maximumRowsRead !== undefined && (!Number.isSafeInteger(options.maximumRowsRead) || options.maximumRowsRead < 1)) throw new ConvexError("Venom Media access could not load. Reload the page and try again.");
  return { ...options, maximumRowsRead: Math.min(options.maximumRowsRead ?? 51, 51) };
}

export const listForCoach = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(v.object({ userId: v.id("appUsers"), name: v.string(), role: mediaRoleValidator, effectiveRole: mediaRoleValidator, revision: v.number(), seasonName: v.union(v.string(), v.null()) })),
  handler: async (ctx, args) => {
    await requireCoach(ctx);
    const page = await ctx.db.query("mediaAccess").paginate(boundedPage(args.paginationOpts));
    const roles = await mediaRolesForList(ctx, page.page.map(row => row.userId));
    // Fetch each distinct user and season once, even when many rows share them.
    const seasonIds = [...new Set(page.page.flatMap(row => row.seasonId ? [row.seasonId] : []))];
    const seasonNames = new Map(await Promise.all(seasonIds.map(async id => [id, (await ctx.db.get(id))?.name ?? null] as const)));
    const rows = await Promise.all(page.page.map(async (row, index) => {
      const user = await ctx.db.get(row.userId);
      // effectiveRole is what the person can do now: a stored grant can be expired (new season, access settings changed).
      return { userId: row.userId, name: user?.name ?? "Account not found", role: row.role, effectiveRole: roles[index], revision: row.revision, seasonName: (row.seasonId && seasonNames.get(row.seasonId)) || null };
    }));
    return { ...page, page: rows };
  },
});

const MAX_LOOKUP = 50;
const statusValidator = v.object({ role: mediaRoleValidator, effectiveRole: mediaRoleValidator, revision: v.number() });

/**
 * What each person on a Coach screen holds now, for the people on screen (not only people with a grant row).
 * `role` is the stored grant, `effectiveRole` what it lets them do today, and `revision` is the expectedRevision the set functions need (0 when no row).
 * Adults are looked up by userId. A student is looked up by studentId and answered from that student's own sign-in, and only a grant bound to
 * that very record counts (row.studentId equals the studentId asked about, as setMediaRoleForStudent binds it). A grant bound to another record of
 * the same student (an earlier season's) shows none, with the same revision so a new grant patches the one row. Never takes a season: mediaRolesForList reads the active one itself. At most 50 people per call.
 */
export const statusForPeople = query({
  args: { userIds: v.array(v.id("appUsers")), studentIds: v.array(v.id("students")) },
  returns: v.object({ users: v.array(v.object({ userId: v.id("appUsers"), ...statusValidator.fields })), students: v.array(v.object({ studentId: v.id("students"), ...statusValidator.fields })) }),
  handler: async (ctx, args) => {
    await requireCoach(ctx);
    if (args.userIds.length + args.studentIds.length > MAX_LOOKUP) throw new ConvexError("Venom Media access could not load. Reload the page and try again.");
    const students = await Promise.all(args.studentIds.map(async studentId => ({ studentId, userId: (await ctx.db.get(studentId))?.userId ?? null })));
    const lookups = [...args.userIds, ...students.flatMap(student => student.userId ? [student.userId] : [])];
    const roles = await mediaRolesForList(ctx, lookups);
    const state = new Map<Id<"appUsers">, { role: MediaRole; effectiveRole: MediaRole; revision: number; rowStudentId: Id<"students"> | undefined }>();
    await Promise.all(lookups.map(async (userId, index) => {
      const row = await grantRow(ctx, userId);
      state.set(userId, { role: row?.role ?? "none", effectiveRole: roles[index], revision: row?.revision ?? 0, rowStudentId: row?.studentId });
    }));
    const none = { role: "none" as const, effectiveRole: "none" as const, revision: 0 };
    return {
      users: args.userIds.map(userId => { const { role, effectiveRole, revision } = state.get(userId)!; return { userId, role, effectiveRole, revision }; }),
      students: students.map(({ studentId, userId }) => {
        const found = userId ? state.get(userId) : undefined;
        if (!found) return { studentId, ...none };
        // Not bound to this record (no studentId, or another record): show none, but keep the revision so a new grant patches the row.
        if (found.rowStudentId !== studentId) return { studentId, ...none, revision: found.revision };
        return { studentId, role: found.role, effectiveRole: found.effectiveRole, revision: found.revision };
      }),
    };
  },
});
