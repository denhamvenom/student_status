import { ConvexError, v } from "convex/values";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import type { Doc, Id } from "../_generated/dataModel";
import { mutation, query, type QueryCtx } from "../_generated/server";
import { audit } from "../lib/access";
import { MAX_ORG_NAME, directorySearchText, isNumericId, isPlainLine, isTeamNumber, normalizeInstagramHandle } from "../lib/mediaFields";
import { requireMediaRole } from "../lib/mediaAccess";
import { directoryCategoryValidator, type MediaRole } from "../lib/mediaValidators";

// The tag directory: organizations only, never people (IMPLEMENTATION.md 3.5, L3). Everyone with Venom Media access reads; Reviewers and Admins
// (the Coach counts as Admin) change it. The role is checked on the server from the stored account (requireMediaRole), never from the screen.

const staleMessage = "This entry changed since you opened it. Reload the list, then try again.";
const notFoundMessage = "This entry was not found. Reload the list, then try again.";
const SEARCH_LIMIT = 25;
const MAX_FAVORITES = 100;
const MAX_PAGE = 50;

const rowValidator = v.object({
  _id: v.id("directoryOrgs"),
  category: directoryCategoryValidator,
  name: v.string(),
  instagramHandle: v.union(v.string(), v.null()),
  facebookPageName: v.union(v.string(), v.null()),
  frcTeamNumber: v.union(v.string(), v.null()),
  /** Only Reviewers and Admins see these two: they are for tagging, not for reading. Editors get null. */
  instagramUserId: v.union(v.string(), v.null()),
  facebookPageId: v.union(v.string(), v.null()),
  verified: v.boolean(),
  favorite: v.boolean(),
  revision: v.number(),
});

function project(org: Doc<"directoryOrgs">, role: MediaRole, favorites: ReadonlySet<Id<"directoryOrgs">>) {
  const maintains = role === "reviewer" || role === "admin";
  return {
    _id: org._id, category: org.category, name: org.name,
    instagramHandle: org.instagramHandle ?? null, facebookPageName: org.facebookPageName ?? null, frcTeamNumber: org.frcTeamNumber ?? null,
    instagramUserId: maintains ? (org.instagramUserId ?? null) : null, facebookPageId: maintains ? (org.facebookPageId ?? null) : null,
    verified: org.verifiedAt !== undefined, favorite: favorites.has(org._id), revision: org.revision,
  };
}

async function favoriteIds(ctx: QueryCtx, userId: Id<"appUsers">): Promise<Set<Id<"directoryOrgs">>> {
  const rows = await ctx.db.query("directoryFavorites").withIndex("by_userId_and_orgId", q => q.eq("userId", userId)).take(MAX_FAVORITES + 1);
  return new Set(rows.map(row => row.orgId));
}

export const list = query({
  args: { category: v.optional(directoryCategoryValidator), paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(rowValidator),
  handler: async (ctx, args) => {
    const { user, role } = await requireMediaRole(ctx, "editor");
    const options = args.paginationOpts;
    if (!Number.isInteger(options.numItems) || options.numItems < 1 || options.numItems > MAX_PAGE) throw new ConvexError("The directory could not load. Reload the page and try again.");
    if (options.maximumRowsRead !== undefined && (!Number.isSafeInteger(options.maximumRowsRead) || options.maximumRowsRead < 1)) throw new ConvexError("The directory could not load. Reload the page and try again.");
    const bounded = { ...options, maximumRowsRead: Math.min(options.maximumRowsRead ?? MAX_PAGE + 1, MAX_PAGE + 1) };
    const category = args.category;
    const page = await (category
      ? ctx.db.query("directoryOrgs").withIndex("by_category_and_archived_and_name", q => q.eq("category", category).eq("archived", false))
      : ctx.db.query("directoryOrgs").withIndex("by_archived_and_name", q => q.eq("archived", false))
    ).paginate(bounded);
    const favorites = await favoriteIds(ctx, user._id);
    return { ...page, page: page.page.map(org => project(org, role, favorites)) };
  },
});

/** The caller's starred entries, first in the list. At most 100 (the star refuses a 101st). */
export const favorites = query({
  args: {},
  returns: v.array(rowValidator),
  handler: async ctx => {
    const { user, role } = await requireMediaRole(ctx, "editor");
    const rows = await ctx.db.query("directoryFavorites").withIndex("by_userId_and_orgId", q => q.eq("userId", user._id)).take(MAX_FAVORITES);
    const orgs = await Promise.all(rows.map(row => ctx.db.get(row.orgId)));
    const ids = new Set(rows.map(row => row.orgId));
    return orgs.flatMap(org => (org && !org.archived ? [project(org, role, ids)] : [])).sort((a, b) => a.name.localeCompare(b.name));
  },
});

/** One search over name, handle, Facebook Page and team number. At most 25 results, best match first. */
export const search = query({
  args: { text: v.string(), category: v.optional(directoryCategoryValidator) },
  returns: v.array(rowValidator),
  handler: async (ctx, args) => {
    const { user, role } = await requireMediaRole(ctx, "editor");
    const text = args.text.trim().replace(/^@+/, "").toLowerCase();
    if (!text || text.length > MAX_ORG_NAME) throw new ConvexError("Type a name, handle or team number to search.");
    const category = args.category;
    const found = await ctx.db.query("directoryOrgs").withSearchIndex("search_text", q => {
      const base = q.search("searchText", text).eq("archived", false);
      return category ? base.eq("category", category) : base;
    }).take(SEARCH_LIMIT);
    const favorites = await favoriteIds(ctx, user._id);
    return found.map(org => project(org, role, favorites));
  },
});

type Cleaned = { category: Doc<"directoryOrgs">["category"]; name: string; instagramHandle?: string; instagramUserId?: string; facebookPageName?: string; facebookPageId?: string; frcTeamNumber?: string };

function optionalText(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/** Parse each argument once into the stored shape, or refuse with a sentence that says what to change. */
function cleanOrg(args: { category: Cleaned["category"]; name: string; instagramHandle?: string | undefined; instagramUserId?: string | undefined; facebookPageName?: string | undefined; facebookPageId?: string | undefined; frcTeamNumber?: string | undefined }): Cleaned {
  const name = args.name.trim();
  if (!name) throw new ConvexError("Add a name.");
  if (name.length > MAX_ORG_NAME || !isPlainLine(name)) throw new ConvexError(`Use a name of up to ${MAX_ORG_NAME} characters on one line.`);
  const cleaned: Cleaned = { category: args.category, name };
  const handleText = optionalText(args.instagramHandle);
  if (handleText !== undefined) {
    const handle = normalizeInstagramHandle(handleText);
    if (!handle) throw new ConvexError("That Instagram handle does not look right. Use letters, numbers, periods and underscores.");
    cleaned.instagramHandle = handle;
  }
  const pageName = optionalText(args.facebookPageName);
  if (pageName !== undefined) {
    if (pageName.length > MAX_ORG_NAME || !isPlainLine(pageName)) throw new ConvexError(`Use a Facebook Page name of up to ${MAX_ORG_NAME} characters on one line.`);
    cleaned.facebookPageName = pageName;
  }
  const instagramUserId = optionalText(args.instagramUserId);
  if (instagramUserId !== undefined) {
    if (!isNumericId(instagramUserId)) throw new ConvexError("The Instagram account ID is a number of 5 to 25 digits.");
    cleaned.instagramUserId = instagramUserId;
  }
  const facebookPageId = optionalText(args.facebookPageId);
  if (facebookPageId !== undefined) {
    if (!isNumericId(facebookPageId)) throw new ConvexError("The Facebook Page ID is a number of 5 to 25 digits.");
    cleaned.facebookPageId = facebookPageId;
  }
  const team = optionalText(args.frcTeamNumber);
  if (team !== undefined) {
    if (!isTeamNumber(team)) throw new ConvexError("Use a team number of up to 5 digits.");
    cleaned.frcTeamNumber = team;
  }
  return cleaned;
}

function summary(org: Pick<Doc<"directoryOrgs">, "category" | "name" | "instagramHandle" | "instagramUserId" | "facebookPageName" | "facebookPageId" | "frcTeamNumber" | "verifiedAt" | "archived" | "revision">) {
  return { category: org.category, name: org.name, instagramHandle: org.instagramHandle ?? null, instagramUserId: org.instagramUserId ?? null, facebookPageName: org.facebookPageName ?? null, facebookPageId: org.facebookPageId ?? null, frcTeamNumber: org.frcTeamNumber ?? null, verified: org.verifiedAt !== undefined, archived: org.archived, revision: org.revision };
}

/** Add an entry (no orgId) or change one (orgId and the revision the screen showed). Changing a handle, Page name or ID clears verification. */
export const upsert = mutation({
  args: {
    orgId: v.optional(v.id("directoryOrgs")), expectedRevision: v.optional(v.number()),
    category: directoryCategoryValidator, name: v.string(),
    instagramHandle: v.optional(v.string()), instagramUserId: v.optional(v.string()), facebookPageName: v.optional(v.string()), facebookPageId: v.optional(v.string()), frcTeamNumber: v.optional(v.string()),
  },
  returns: v.id("directoryOrgs"),
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "reviewer");
    const cleaned = cleanOrg(args);
    const existing = args.orgId ? await ctx.db.get(args.orgId) : null;
    if (args.orgId) {
      if (!existing || existing.archived) throw new ConvexError(notFoundMessage);
      if (args.expectedRevision !== existing.revision) throw new ConvexError(staleMessage);
    }
    const sameName = await ctx.db.query("directoryOrgs").withIndex("by_archived_and_name", q => q.eq("archived", false).eq("name", cleaned.name)).take(2);
    if (sameName.some(org => org._id !== args.orgId)) throw new ConvexError(`An entry named “${cleaned.name}” is already in the directory.`);
    if (cleaned.instagramHandle) {
      const handle = cleaned.instagramHandle;
      const sameHandle = await ctx.db.query("directoryOrgs").withIndex("by_instagramHandle", q => q.eq("instagramHandle", handle)).take(5);
      if (sameHandle.some(org => !org.archived && org._id !== args.orgId)) throw new ConvexError(`Another entry already uses @${handle}.`);
    }
    const now = Date.now();
    const fields = { ...cleaned, searchText: directorySearchText(cleaned), updatedBy: user._id, updatedAt: now };
    if (!existing) {
      const id = await ctx.db.insert("directoryOrgs", { ...fields, archived: false, revision: 1 });
      const created = await ctx.db.get(id);
      await audit(ctx, user, "directoryOrgs", id, "create", null, created && summary(created));
      return id;
    }
    // The optional fields are written whole: one that was cleared on the screen is removed from the row.
    const identityChanged = existing.instagramHandle !== cleaned.instagramHandle || existing.instagramUserId !== cleaned.instagramUserId || existing.facebookPageName !== cleaned.facebookPageName || existing.facebookPageId !== cleaned.facebookPageId;
    const replacement: Omit<Doc<"directoryOrgs">, "_id" | "_creationTime"> = {
      ...fields, archived: false, revision: existing.revision + 1,
      ...(existing.verifiedAt !== undefined && !identityChanged && existing.verifiedBy ? { verifiedAt: existing.verifiedAt, verifiedBy: existing.verifiedBy } : {}),
    };
    await ctx.db.replace(existing._id, replacement);
    await audit(ctx, user, "directoryOrgs", existing._id, "update", summary(existing), summary({ ...replacement, verifiedAt: replacement.verifiedAt }));
    return existing._id;
  },
});

/** Hides an entry from every list and from tagging. Reviewers and Admins only. */
export const archive = mutation({
  args: { orgId: v.id("directoryOrgs"), expectedRevision: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "reviewer");
    const org = await ctx.db.get(args.orgId);
    if (!org || org.archived) throw new ConvexError(notFoundMessage);
    if (org.revision !== args.expectedRevision) throw new ConvexError(staleMessage);
    await ctx.db.patch(org._id, { archived: true, revision: org.revision + 1, updatedBy: user._id, updatedAt: Date.now() });
    await audit(ctx, user, "directoryOrgs", org._id, "archive", summary(org), summary({ ...org, archived: true, revision: org.revision + 1 }));
    return null;
  },
});

/**
 * A Reviewer or Admin says the handle and Page on this entry are right. Only a verified entry can become an Instagram tag, a collaborator
 * or a Facebook mention (verifiedTagTarget). `verified: false` takes the mark off.
 */
export const verify = mutation({
  args: { orgId: v.id("directoryOrgs"), expectedRevision: v.number(), verified: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "reviewer");
    const org = await ctx.db.get(args.orgId);
    if (!org || org.archived) throw new ConvexError(notFoundMessage);
    if (org.revision !== args.expectedRevision) throw new ConvexError(staleMessage);
    if (args.verified && !org.instagramHandle && !org.facebookPageName) throw new ConvexError("Add an Instagram handle or a Facebook Page name before verifying this entry.");
    const revision = org.revision + 1;
    const now = Date.now();
    if (args.verified) await ctx.db.patch(org._id, { verifiedAt: now, verifiedBy: user._id, revision, updatedBy: user._id, updatedAt: now });
    else await ctx.db.patch(org._id, { verifiedAt: undefined, verifiedBy: undefined, revision, updatedBy: user._id, updatedAt: now });
    await audit(ctx, user, "directoryOrgs", org._id, args.verified ? "verify" : "unverify", summary(org), summary({ ...org, verifiedAt: args.verified ? now : undefined, revision }));
    return null;
  },
});

/** Stars or unstars an entry for the caller only. Returns whether it is starred now. */
export const toggleFavorite = mutation({
  args: { orgId: v.id("directoryOrgs") },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "editor");
    const org = await ctx.db.get(args.orgId);
    if (!org || org.archived) throw new ConvexError(notFoundMessage);
    const mine = await ctx.db.query("directoryFavorites").withIndex("by_userId_and_orgId", q => q.eq("userId", user._id).eq("orgId", args.orgId)).take(2);
    if (mine.length > 0) {
      await Promise.all(mine.map(row => ctx.db.delete(row._id)));
      return false;
    }
    const count = await ctx.db.query("directoryFavorites").withIndex("by_userId_and_orgId", q => q.eq("userId", user._id)).take(MAX_FAVORITES);
    if (count.length >= MAX_FAVORITES) throw new ConvexError(`You can star up to ${MAX_FAVORITES} entries. Remove a star first.`);
    await ctx.db.insert("directoryFavorites", { userId: user._id, orgId: args.orgId });
    return true;
  },
});
