import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { viewer } from "./access";
import { usableParentName } from "./parentDisplayName";
import type { MediaRole } from "./mediaValidators";

type Ctx = QueryCtx | MutationCtx;
/** Reads the active season id (null when none). Private on purpose: no exported function takes a season from its caller, so a stale season cannot revive an expired grant. */
type SeasonReader = () => Promise<Id<"seasons"> | null>;

const RANK: Record<MediaRole, number> = { none: 0, editor: 1, reviewer: 2, admin: 3 };
function lowerOf(a: MediaRole, b: MediaRole): MediaRole { return RANK[a] <= RANK[b] ? a : b; }

/**
 * Resolves the Media role of a user from the STORED appUsers row, never viewer()/effectiveViewer() role (a Parent's
 * session role is "mentor" there). Returns "none" for anyone without a grant that is still valid.
 * Rules: IMPLEMENTATION.md 3.3. A missing active season makes Student and Parent grants "none" instead of throwing,
 * so a role lookup never fails just because the season is not set up.
 */
async function resolve(ctx: Ctx, userId: Id<"appUsers">, readSeason: SeasonReader): Promise<{ stored: Doc<"appUsers"> | null; role: MediaRole }> {
  const stored = await ctx.db.get(userId);
  if (!stored || !stored.active) return { stored, role: "none" };
  if (stored.role === "coach") return { stored, role: "admin" };
  const none = { stored, role: "none" as const };
  const row = await ctx.db.query("mediaAccess").withIndex("by_userId", q => q.eq("userId", userId)).unique();
  if (!row || row.role === "none") return none;
  // accounts.updateAdult sets archivedAt on deactivation and keeps it on reactivation, so a grant made before that never comes back.
  if (stored.archivedAt !== undefined && row.updatedAt <= stored.archivedAt) return none;
  // Adult grants are bound to the account's access settings: any updateAdult or staff-access change moves accessRevision (unset counts as 0, as in accounts.ts) and needs a new grant.
  const revisionMatches = row.grantedAtAccessRevision === (stored.accessRevision ?? 0);
  switch (stored.role) {
    case "mentor":
      return revisionMatches ? { stored, role: row.role } : none;
    case "student": {
      const seasonId = await readSeason();
      if (!seasonId || row.seasonId !== seasonId || !row.studentId) return none;
      const student = await ctx.db.get(row.studentId);
      if (!student || student.userId !== userId || !student.active || student.seasonId !== seasonId) return none;
      // Same rule as adults: deactivating the roster record keeps archivedAt, so an earlier grant does not return.
      if (student.archivedAt !== undefined && row.updatedAt <= student.archivedAt) return none;
      return { stored, role: lowerOf(row.role, "reviewer") };
    }
    case "parent": {
      if (!stored.parentStaffAccess || !revisionMatches) return none;
      const seasonId = await readSeason();
      if (!seasonId || row.seasonId !== seasonId) return none;
      return { stored, role: lowerOf(row.role, "reviewer") };
    }
    default: {
      const unreachable: never = stored.role;
      throw new Error(`Unknown account role: ${String(unreachable)}`);
    }
  }
}

/** The active season, or null when none is active (a role lookup must not fail because the season is not set up). */
async function activeSeasonId(ctx: Ctx): Promise<Id<"seasons"> | null> {
  return (await ctx.db.query("seasons").withIndex("by_status", q => q.eq("status", "active")).unique())?._id ?? null;
}

export async function mediaRoleOf(ctx: Ctx, userId: Id<"appUsers">): Promise<MediaRole> {
  return (await resolve(ctx, userId, () => activeSeasonId(ctx))).role;
}

/** Roles for a list of users (same rules and same implementation as mediaRoleOf), reading the active season once. Results are in the order of userIds. */
export async function mediaRolesForList(ctx: Ctx, userIds: Id<"appUsers">[]): Promise<MediaRole[]> {
  let season: Promise<Id<"seasons"> | null> | undefined;
  const readSeason: SeasonReader = () => (season ??= activeSeasonId(ctx));
  return Promise.all(userIds.map(async userId => (await resolve(ctx, userId, readSeason)).role));
}

/**
 * Every public Media function calls this first. viewer() proves who is signed in and active; only its _id is used.
 * The returned user is the STORED appUsers row.
 */
export async function requireMediaRole(ctx: Ctx, min: MediaRole): Promise<{ user: Doc<"appUsers">; role: MediaRole }> {
  const signedIn = await viewer(ctx);
  const { stored, role } = await resolve(ctx, signedIn._id, () => activeSeasonId(ctx));
  if (!stored || RANK[role] < RANK[min]) throw new ConvexError("You do not have access to this. Ask a Coach.");
  return { user: stored, role };
}

export type PhoneUploadSetting = "editors" | "reviewers" | "adults";

/**
 * Pure rule for mediaSettings.phoneUpload (IMPLEMENTATION.md 4, Q24). Later milestones (library.uploadPhoto, uploads.start) must
 * reuse this and not re-implement it. "none" never; "editors"/"reviewers" follow the Media role (a Student Editor can upload under "editors"); "adults" means
 * Coach, Mentor, or a Parent with staff access who holds a valid grant (a Parent without one resolves to "none" first), never a Student.
 */
export function canPhoneUpload(stored: Pick<Doc<"appUsers">, "role" | "parentStaffAccess">, mediaRole: MediaRole, setting: PhoneUploadSetting): boolean {
  if (mediaRole === "none") return false;
  switch (setting) {
    case "editors": return true;
    case "reviewers": return RANK[mediaRole] >= RANK.reviewer;
    case "adults": return stored.role === "coach" || stored.role === "mentor" || (stored.role === "parent" && stored.parentStaffAccess !== undefined);
    default: { const unreachable: never = setting; throw new Error(`Unknown phone upload setting: ${String(unreachable)}`); }
  }
}

/**
 * Pure rule for who may make a picture from an asset (IMPLEMENTATION.md 3.5, `library.uploadVariant`): their own, anything copied from the
 * team Drive (every Editor shares it), or any asset for a Reviewer and up.
 */
export function canUseAsset(userId: Id<"appUsers">, mediaRole: MediaRole, asset: Pick<Doc<"mediaAssets">, "createdBy" | "source">): boolean {
  if (mediaRole === "none") return false;
  return asset.createdBy === userId || asset.source === "drive" || RANK[mediaRole] >= RANK.reviewer;
}

/** A person's name as another Media user may read it. A stored name can be an email address (parentDisplayName.ts), which is never shown. */
export const shownName = (user: Pick<Doc<"appUsers">, "name" | "email"> | null): string => usableParentName(user?.name, user?.email) ?? "Name not set";

/**
 * Subteam label for a new post (IMPLEMENTATION.md 7). Later milestones (posts.create) must reuse this. Only a Student gets one,
 * from that Student's own record; a Parent or adult gets none, and never their child's subteam.
 */
export function authorTeamLabel(stored: Pick<Doc<"appUsers">, "_id" | "role">, student?: Pick<Doc<"students">, "userId" | "subteam"> | null): string | undefined {
  if (stored.role !== "student" || !student || student.userId !== stored._id) return undefined;
  return student.subteam.trim() || undefined;
}
