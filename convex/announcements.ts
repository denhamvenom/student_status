import { ConvexError, v, type Infer } from "convex/values";
import { internalMutation, mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { makeFunctionReference } from "convex/server";
import { activeSeason, audit, isCoachOrTravelLead, viewer, type AppUser } from "./lib/access";
import { coachOnly, reaches, type Audience } from "../shared/announcement-audience";
import { notifyUsers, parentUserIdsForStudents, studentUserIds } from "./lib/notify";
import { assistantStampFields, assistantStampFromAudit } from "./lib/assistantHistory";

/** Student Home shows at most this many pinned messages; pinning one more is refused. */
const PIN_LIMIT = 5;
/** The staff page lists this many of the newest unpinned messages. */
const NOT_PINNED_LIMIT = 20;
const TITLE_MAX = 80;
const BODY_MAX = 500;

type Ctx = QueryCtx | MutationCtx;
type Announcement = Doc<"teamAnnouncements">;
type AuthorRole = Announcement["authorRole"];

const authorRole = v.union(v.literal("coach"), v.literal("travelLead"));
const audience = v.union(v.literal("students"), v.literal("parents"), v.literal("both"), v.literal("staff"), v.literal("everyone"));
const DESTINATIONS = ["students", "parents", "staff"] as const;
const destinationOf = (row: Announcement): Audience => row.audience ?? "students";

// Each destination has at most five current pins. Disjoint lists therefore hold at most fifteen rows;
// a Both or Everyone row occupies one slot in each destination it reaches. Read one extra for bounded legacy over-limit fixtures.
const PIN_WINDOW = DESTINATIONS.length * PIN_LIMIT + 1;
const pinnedAnnouncement = v.object({
  id: v.id("teamAnnouncements"), title: v.union(v.string(), v.null()), body: v.string(), authorName: v.string(), authorRole,
  pinnedAt: v.number(), showUntil: v.union(v.number(), v.null()), urgent: v.boolean(),
});
const staffAnnouncement = v.object({
  id: v.id("teamAnnouncements"), audience, title: v.union(v.string(), v.null()), body: v.string(), authorName: v.string(), authorRole,
  pinned: v.boolean(), pinnedAt: v.union(v.number(), v.null()), showUntil: v.union(v.number(), v.null()), urgent: v.boolean(), createdAt: v.number(), updatedAt: v.number(),
  ...assistantStampFields,
});

/** A Coach, or a Mentor with Travel Lead access (including a Parent who selected Travel Lead for this session). */
function managerRole(user: AppUser): AuthorRole | null {
  if (!isCoachOrTravelLead(user)) return null;
  return user.role === "coach" ? "coach" : "travelLead";
}

/** Urgent is Coach-only to send, so only a Coach may change, pin, unpin or remove an urgent announcement. */
const URGENT_COACH_ONLY = "Only a Coach can change an urgent announcement.";

async function requireManager(ctx: Ctx) {
  return await managerFor(ctx, await viewer(ctx));
}

async function managerFor(ctx: Ctx, actor: AppUser) {
  const role = managerRole(actor);
  if (!role) throw new ConvexError("Only a Coach or Travel Lead can manage announcements.");
  return { actor, role, season: await activeSeason(ctx) };
}

function cleanContent(args: { title?: string; body: string }) {
  const title = (args.title ?? "").trim();
  const body = args.body.replace(/\r\n?/g, "\n").trim();
  if (title.length > TITLE_MAX) throw new ConvexError(`Keep the title to ${TITLE_MAX} characters or fewer.`);
  if (!body) throw new ConvexError("Write a message before saving.");
  if (body.length > BODY_MAX) throw new ConvexError(`Keep the message to ${BODY_MAX} characters or fewer.`);
  return { title: title || undefined, body };
}

export function futureShowUntil(showUntil: number | undefined, now: number) {
  if (showUntil === undefined) return undefined;
  if (!Number.isSafeInteger(showUntil) || showUntil <= now) throw new ConvexError("Choose a Show until date that hasn't passed, or leave it blank.");
  return showUntil;
}

async function currentAnnouncement(ctx: MutationCtx, id: Id<"teamAnnouncements">, seasonId: Id<"seasons">) {
  const row = await ctx.db.get("teamAnnouncements", id);
  if (!row || row.archivedAt !== undefined) throw new ConvexError("This announcement was removed. Reload to see current announcements.");
  if (row.seasonId !== seasonId) throw new ConvexError("This announcement is from an earlier season. Reload to see this season's announcements.");
  return row;
}

export async function requirePinRoom(ctx: Ctx, seasonId: Id<"seasons">, targetAudience: Audience, excludeId?: Id<"teamAnnouncements">) {
  const pinned = await ctx.db.query("teamAnnouncements").withIndex("by_seasonId_and_pinned_and_pinnedAt", q => q.eq("seasonId", seasonId).eq("pinned", true)).take(PIN_WINDOW);
  for (const destination of DESTINATIONS) {
    if (!reaches(targetAudience, destination)) continue;
    if (pinned.filter(row => row._id !== excludeId && row.archivedAt === undefined && reaches(destinationOf(row), destination)).length >= PIN_LIMIT) {
      throw new ConvexError("Five announcements are already pinned. Unpin one first.");
    }
  }
}

/** What the audit trail keeps: the visible content and pin state, never account details. */
function auditView(row: Pick<Announcement, "audience" | "title" | "body" | "pinned" | "showUntil" | "urgent">) {
  return { audience: row.audience ?? "students", title: row.title ?? null, body: row.body, pinned: row.pinned, showUntil: row.showUntil ?? null, urgent: row.urgent ?? false };
}

/** Author names come from the account name. An account whose name is an email shows its role instead. */
function authorNames(ctx: Ctx) {
  const cache = new Map<Id<"appUsers">, Promise<string>>();
  return (row: Announcement) => {
    const fallback = row.authorRole === "coach" ? "Coach" : "Travel Lead";
    let name = cache.get(row.authorId);
    if (!name) {
      name = ctx.db.get("appUsers", row.authorId).then(author => author?.name.trim() ?? "");
      cache.set(row.authorId, name);
    }
    return name.then(value => value && !value.includes("@") ? value : fallback);
  };
}

/**
 * Pinned messages for Student Home, newest pin first. Expired messages are included; the browser hides them after showUntil.
 * With no active season, or for a Student not on this season's roster, there is nothing to show, so Home gets an empty list rather than an error.
 */
export const pinnedForHome = query({
  args: {},
  returns: v.array(pinnedAnnouncement),
  handler: async ctx => {
    const user = await viewer(ctx);
    const season = await ctx.db.query("seasons").withIndex("by_status", q => q.eq("status", "active")).unique();
    if (!season) return [];
    // A Student sees the messages only while on this season's roster; Parents and staff may preview.
    if (user.role === "student") {
      const student = await ctx.db.query("students").withIndex("by_seasonId_and_userId", q => q.eq("seasonId", season._id).eq("userId", user._id)).unique();
      if (!student?.active) return [];
    }
    const rows = await ctx.db.query("teamAnnouncements").withIndex("by_seasonId_and_pinned_and_pinnedAt", q => q.eq("seasonId", season._id).eq("pinned", true)).order("desc").take(PIN_WINDOW);
    const nameOf = authorNames(ctx);
    return await Promise.all(rows.filter(row => row.archivedAt === undefined && reaches(destinationOf(row), "students")).slice(0, PIN_LIMIT).map(async row => ({
      id: row._id, title: row.title ?? null, body: row.body, authorName: await nameOf(row), authorRole: row.authorRole,
      pinnedAt: row.pinnedAt ?? row.updatedAt, showUntil: row.showUntil ?? null, urgent: row.urgent ?? false,
    })));
  },
});

/** Parent messages require an active family link; staff may preview them. */
export const pinnedForParentHome = query({
  args: {}, returns: v.array(pinnedAnnouncement),
  handler: async ctx => {
    const user = await viewer(ctx);
    if (user.role === "student" || (user.role === "mentor" && !user.travelLead)) throw new ConvexError("Parent announcements are unavailable to this account.");
    const season = await ctx.db.query("seasons").withIndex("by_status", q => q.eq("status", "active")).unique();
    if (!season) return [];
    if (user.role === "parent") {
      const links = await ctx.db.query("familyLinks").withIndex("by_parentUserId", q => q.eq("parentUserId", user._id)).take(100);
      const active = await Promise.all(links.filter(link => link.active && link.seasonId === season._id).map(link => ctx.db.get(link.studentId)));
      if (!active.some(student => student?.active && student.seasonId === season._id)) throw new ConvexError("An active student link is required.");
    }
    const rows = await ctx.db.query("teamAnnouncements").withIndex("by_seasonId_and_pinned_and_pinnedAt", q => q.eq("seasonId", season._id).eq("pinned", true)).order("desc").take(PIN_WINDOW);
    const nameOf = authorNames(ctx);
    return Promise.all(rows.filter(row => row.archivedAt === undefined && reaches(destinationOf(row), "parents")).slice(0, PIN_LIMIT).map(async row => ({
      id: row._id, title: row.title ?? null, body: row.body, authorName: await nameOf(row), authorRole: row.authorRole,
      pinnedAt: row.pinnedAt ?? row.updatedAt, showUntil: row.showUntil ?? null, urgent: row.urgent ?? false,
    })));
  },
});

/** The management page: every pinned message plus the newest unpinned ones. */
export const listForStaff = query({
  args: {},
  returns: v.object({ pinned: v.array(staffAnnouncement), notPinned: v.array(staffAnnouncement), moreNotPinned: v.boolean(), pinLimit: v.number() }),
  handler: async ctx => staffAnnouncementsFor(ctx, await viewer(ctx)),
});

/** The management list for this actor (the signed-in viewer, or an assistant key's Coach). */
export async function staffAnnouncementsFor(ctx: QueryCtx, actor: AppUser) {
    const { season } = await managerFor(ctx, actor);
    const pinned = await ctx.db.query("teamAnnouncements").withIndex("by_seasonId_and_pinned_and_pinnedAt", q => q.eq("seasonId", season._id).eq("pinned", true)).order("desc").take(PIN_WINDOW);
    // Up to ten distinct rows may be pinned across the two destinations; include those plus twenty unpinned rows and a more-results sentinel.
    const recent = await ctx.db.query("teamAnnouncements").withIndex("by_seasonId_and_archivedAt_and_createdAt", q => q.eq("seasonId", season._id).eq("archivedAt", undefined)).order("desc").take(NOT_PINNED_LIMIT + PIN_WINDOW);
    const unpinned = recent.filter(row => !row.pinned);
    const nameOf = authorNames(ctx);
    const project = async (row: Announcement) => ({
      id: row._id, audience: row.audience ?? "students", title: row.title ?? null, body: row.body, authorName: await nameOf(row), authorRole: row.authorRole,
      pinned: row.pinned, pinnedAt: row.pinnedAt ?? null, showUntil: row.showUntil ?? null, urgent: row.urgent ?? false, createdAt: row.createdAt, updatedAt: row.updatedAt,
      // Staff see when an assistant connection wrote or last edited the announcement (the author is still the Coach). A later edit by a person clears it.
      ...await assistantStampFromAudit(ctx, "teamAnnouncements", row._id, { actions: ["createAnnouncement", "updateAnnouncement"] }),
    });
    return {
      pinned: await Promise.all(pinned.filter(row => row.archivedAt === undefined).map(project)),
      notPinned: await Promise.all(unpinned.slice(0, NOT_PINNED_LIMIT).map(project)),
      moreNotPinned: unpinned.length > NOT_PINNED_LIMIT,
      pinLimit: PIN_LIMIT,
    };
}

const createArgs = v.object({ title: v.optional(v.string()), body: v.string(), showUntil: v.optional(v.number()), pin: v.boolean(), audience: v.optional(audience), urgent: v.optional(v.boolean()) });
export type NewAnnouncement = Infer<typeof createArgs>;
export const create = mutation({
  args: createArgs.fields,
  returns: v.id("teamAnnouncements"),
  handler: async (ctx, args) => createAnnouncementFor(ctx, await viewer(ctx), args),
});

/** Post an announcement as this actor (the signed-in viewer, or an assistant key's Coach). */
export async function createAnnouncementFor(ctx: MutationCtx, author: AppUser, args: NewAnnouncement) {
    const { actor, role, season } = await managerFor(ctx, author);
    if (coachOnly(args.audience ?? "students") && role !== "coach") throw new ConvexError("Only a Coach can manage parent announcements.");
    if (args.urgent && role !== "coach") throw new ConvexError("Only a Coach can send an urgent announcement.");
    const now = Date.now();
    const content = cleanContent(args);
    const showUntil = futureShowUntil(args.showUntil, now);
    if (args.pin) await requirePinRoom(ctx, season._id, args.audience ?? "students");
    // Urgent is Coach-only (refused above), so a stored flag always means a Coach sent it urgently.
    const urgent = args.urgent === true ? true : undefined;
    const row = { seasonId: season._id, audience: args.audience, ...content, showUntil, urgent, authorId: actor._id, authorRole: role, pinned: args.pin, pinnedAt: args.pin ? now : undefined, createdAt: now, updatedAt: now };
    const id = await ctx.db.insert("teamAnnouncements", row);
    await audit(ctx, actor, "teamAnnouncements", id, "createAnnouncement", null, auditView(row));
    await ctx.scheduler.runAfter(0, notifyAudienceRef, { announcementId: id, urgent: urgent ?? false });
    return id;
}

/** Replaces the title, message and Show until date. The author and pin order stay the same. */
const updateArgs = v.object({ id: v.id("teamAnnouncements"), title: v.optional(v.string()), body: v.string(), showUntil: v.optional(v.number()), audience: v.optional(audience) });
export type AnnouncementUpdate = Infer<typeof updateArgs>;
export const update = mutation({
  args: updateArgs.fields,
  returns: v.null(),
  handler: async (ctx, args) => updateAnnouncementFor(ctx, await viewer(ctx), args),
});

/** Edit an announcement as this actor (the signed-in viewer, or an assistant key's Coach). */
export async function updateAnnouncementFor(ctx: MutationCtx, user: AppUser, args: AnnouncementUpdate): Promise<null> {
  {
    const { actor, season } = await managerFor(ctx, user);
    const row = await currentAnnouncement(ctx, args.id, season._id);
    if (row.urgent && actor.role !== "coach") throw new ConvexError(URGENT_COACH_ONLY);
    const targetAudience = args.audience ?? destinationOf(row);
    if ((coachOnly(destinationOf(row)) || coachOnly(targetAudience)) && actor.role !== "coach") throw new ConvexError("Only a Coach can manage parent announcements.");
    const now = Date.now();
    const content = cleanContent(args);
    // An unchanged date may already have passed; only a newly chosen date must be in the future.
    const showUntil = args.showUntil === row.showUntil ? row.showUntil : futureShowUntil(args.showUntil, now);
    if (content.title === row.title && content.body === row.body && showUntil === row.showUntil && targetAudience === destinationOf(row)) return null;
    if (row.pinned && targetAudience !== destinationOf(row)) await requirePinRoom(ctx, season._id, targetAudience, row._id);
    await ctx.db.patch("teamAnnouncements", row._id, { title: content.title, body: content.body, showUntil, audience: targetAudience, updatedAt: now });
    await audit(ctx, actor, "teamAnnouncements", row._id, "updateAnnouncement", auditView(row), auditView({ ...row, ...content, showUntil, audience: targetAudience }));
    return null;
  }
}

export const pin = mutation({
  args: { id: v.id("teamAnnouncements") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { actor, season } = await requireManager(ctx);
    const row = await currentAnnouncement(ctx, args.id, season._id);
    if (row.urgent && actor.role !== "coach") throw new ConvexError(URGENT_COACH_ONLY);
    if (coachOnly(destinationOf(row)) && actor.role !== "coach") throw new ConvexError("Only a Coach can manage parent announcements.");
    if (row.pinned) return null;
    await requirePinRoom(ctx, season._id, destinationOf(row));
    const now = Date.now();
    await ctx.db.patch("teamAnnouncements", row._id, { pinned: true, pinnedAt: now, updatedAt: now });
    await audit(ctx, actor, "teamAnnouncements", row._id, "pinAnnouncement", auditView(row), auditView({ ...row, pinned: true }));
    return null;
  },
});

export const unpin = mutation({
  args: { id: v.id("teamAnnouncements") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { actor, season } = await requireManager(ctx);
    const row = await currentAnnouncement(ctx, args.id, season._id);
    if (row.urgent && actor.role !== "coach") throw new ConvexError(URGENT_COACH_ONLY);
    if (coachOnly(destinationOf(row)) && actor.role !== "coach") throw new ConvexError("Only a Coach can manage parent announcements.");
    if (!row.pinned) return null;
    await ctx.db.patch("teamAnnouncements", row._id, { pinned: false, pinnedAt: undefined, updatedAt: Date.now() });
    await audit(ctx, actor, "teamAnnouncements", row._id, "unpinAnnouncement", auditView(row), auditView({ ...row, pinned: false }));
    return null;
  },
});

/** "Remove" on the staff page: hides the message everywhere and unpins it. The row stays for the audit trail. */
export const archive = mutation({
  args: { id: v.id("teamAnnouncements") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { actor, season } = await requireManager(ctx);
    const row = await currentAnnouncement(ctx, args.id, season._id);
    if (row.urgent && actor.role !== "coach") throw new ConvexError(URGENT_COACH_ONLY);
    if (coachOnly(destinationOf(row)) && actor.role !== "coach") throw new ConvexError("Only a Coach can manage parent announcements.");
    const now = Date.now();
    await ctx.db.patch("teamAnnouncements", row._id, { archivedAt: now, pinned: false, pinnedAt: undefined, updatedAt: now });
    await audit(ctx, actor, "teamAnnouncements", row._id, "archiveAnnouncement", auditView(row), { ...auditView({ ...row, pinned: false }), archived: true });
    return null;
  },
});

/** Pinned messages for staff Home (Coaches, Mentors, Travel Leads, and Parents in a staff session): Staff and Everyone rows. */
export const pinnedForStaffHome = query({
  args: {}, returns: v.array(pinnedAnnouncement),
  handler: async ctx => {
    const user = await viewer(ctx);
    if (user.role !== "coach" && user.role !== "mentor") throw new ConvexError("Staff announcements are unavailable to this account.");
    const season = await ctx.db.query("seasons").withIndex("by_status", q => q.eq("status", "active")).unique();
    if (!season) return [];
    const rows = await ctx.db.query("teamAnnouncements").withIndex("by_seasonId_and_pinned_and_pinnedAt", q => q.eq("seasonId", season._id).eq("pinned", true)).order("desc").take(PIN_WINDOW);
    const nameOf = authorNames(ctx);
    return Promise.all(rows.filter(row => row.archivedAt === undefined && reaches(destinationOf(row), "staff")).slice(0, PIN_LIMIT).map(async row => ({
      id: row._id, title: row.title ?? null, body: row.body, authorName: await nameOf(row), authorRole: row.authorRole,
      pinnedAt: row.pinnedAt ?? row.updatedAt, showUntil: row.showUntil ?? null, urgent: row.urgent ?? false,
    })));
  },
});

const MAX_ROSTER = 1000;
const notifyAudienceRef = makeFunctionReference<"mutation", { announcementId: Id<"teamAnnouncements">; urgent: boolean }, null>("announcements:notifyAudience");

/** Active Coaches, Mentors, and Parents with staff access (Mentor or Travel Lead). */
async function staffUserIds(ctx: MutationCtx) {
  const ids: Id<"appUsers">[] = [];
  for await (const user of ctx.db.query("appUsers").withIndex("by_role", q => q.eq("role", "coach"))) if (user.active) ids.push(user._id);
  for await (const user of ctx.db.query("appUsers").withIndex("by_role", q => q.eq("role", "mentor"))) if (user.active) ids.push(user._id);
  for (const access of ["mentor", "travelLead"] as const) {
    for await (const user of ctx.db.query("appUsers").withIndex("by_parentStaffAccess", q => q.eq("parentStaffAccess", access))) if (user.active && user.role === "parent") ids.push(user._id);
  }
  return ids;
}

/** Push + inbox for a new announcement's audience. Runs after create so the author's request stays small. */
export const notifyAudience = internalMutation({
  args: { announcementId: v.id("teamAnnouncements"), urgent: v.boolean() }, returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db.get("teamAnnouncements", args.announcementId);
    if (!row || row.archivedAt !== undefined) return null;
    const target = destinationOf(row);
    const userIds = new Set<Id<"appUsers">>();
    if (reaches(target, "students") || reaches(target, "parents")) {
      const students = await ctx.db.query("students").withIndex("by_seasonId_and_active", q => q.eq("seasonId", row.seasonId).eq("active", true)).take(MAX_ROSTER);
      const studentIds = students.map(student => student._id);
      if (reaches(target, "students")) for (const id of await studentUserIds(ctx, studentIds)) userIds.add(id);
      if (reaches(target, "parents")) for (const id of await parentUserIdsForStudents(ctx, studentIds)) userIds.add(id);
    }
    if (reaches(target, "staff")) for (const id of await staffUserIds(ctx)) userIds.add(id);
    userIds.delete(row.authorId);
    if (!userIds.size) return null;
    await notifyUsers(ctx, { userIds: [...userIds], category: "announcements", url: "/", urgent: args.urgent, dedupeKey: `announcement:${row._id}`, title: row.title ?? "New team announcement", body: row.body });
    return null;
  },
});
