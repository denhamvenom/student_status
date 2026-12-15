import { ConvexError, v } from "convex/values";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import type { Doc, Id } from "../_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import { audit } from "../lib/access";
import { HIDDEN_TEXT_MESSAGE, MAX_ORG_NAME, directorySearchText, hasHiddenNameCharacters, isNumericId, isPlainLine, isTeamNumber, nameKey, normalizeInstagramHandle, searchTerms, tidyName } from "../lib/mediaFields";
import { requireMediaRole } from "../lib/mediaAccess";
import { directoryCategoryValidator, type MediaRole } from "../lib/mediaValidators";

// The tag directory: organizations only, never people (IMPLEMENTATION.md 3.5, L3). Everyone with Venom Media access reads; Reviewers and Admins
// (the Coach counts as Admin) change it. The role is checked on the server from the stored account (requireMediaRole), never from the screen.

const staleMessage = "This entry changed since you opened it. Close it and open it again, then redo your change.";
const needsHandleMessage = "Add an Instagram handle or a Facebook Page name before verifying this entry.";
const notFoundMessage = "This entry is no longer in the directory. Close this to see the current list.";
const SEARCH_LIMIT = 25;
/** A person can star this many live entries. */
const MAX_FAVORITES = 100;
/**
 * Stars are kept when an entry is archived, so Undo brings them back. Reads of a person's stars stop here, which is
 * far above MAX_FAVORITES and so only matters to someone with a great many archived stars.
 */
const MAX_STORED_STARS = 300;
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

async function storedStars(ctx: QueryCtx, userId: Id<"appUsers">) {
  return ctx.db.query("directoryFavorites").withIndex("by_userId_and_orgId", q => q.eq("userId", userId)).take(MAX_STORED_STARS);
}

async function favoriteIds(ctx: QueryCtx, userId: Id<"appUsers">): Promise<Set<Id<"directoryOrgs">>> {
  return new Set((await storedStars(ctx, userId)).map(row => row.orgId));
}

export const list = query({
  args: { category: v.optional(directoryCategoryValidator), paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(rowValidator),
  handler: async (ctx, args) => {
    const { user, role } = await requireMediaRole(ctx, "editor");
    // The options go to paginate() as they came (guidelines.md "Pagination"); only the page size is bounded here.
    if (!Number.isInteger(args.paginationOpts.numItems) || args.paginationOpts.numItems < 1 || args.paginationOpts.numItems > MAX_PAGE) throw new ConvexError("Directory could not load. Reload the page and try again.");
    const category = args.category;
    const page = await (category
      ? ctx.db.query("directoryOrgs").withIndex("by_category_and_archived_and_nameKey", q => q.eq("category", category).eq("archived", false))
      : ctx.db.query("directoryOrgs").withIndex("by_archived_and_nameKey", q => q.eq("archived", false))
    ).paginate(args.paginationOpts);
    const favorites = await favoriteIds(ctx, user._id);
    return { ...page, page: page.page.map(org => project(org, role, favorites)) };
  },
});

/** The caller's starred entries that are still in the directory, first in the list. At most 100 (the star refuses a 101st). */
export const favorites = query({
  args: {},
  returns: v.array(rowValidator),
  handler: async ctx => {
    const { user, role } = await requireMediaRole(ctx, "editor");
    const rows = await storedStars(ctx, user._id);
    const ids = new Set(rows.map(row => row.orgId));
    const orgs = await Promise.all(rows.map(row => ctx.db.get(row.orgId)));
    return orgs.flatMap(org => (org && !org.archived ? [project(org, role, ids)] : [])).sort((a, b) => a.name.localeCompare(b.name)).slice(0, MAX_FAVORITES);
  },
});

/** One search over name, handle, Facebook Page and team number. At most 25 results, best match first. */
export const search = query({
  args: { text: v.string(), category: v.optional(directoryCategoryValidator) },
  returns: v.array(rowValidator),
  handler: async (ctx, args) => {
    const { user, role } = await requireMediaRole(ctx, "editor");
    const text = searchTerms(args.text);
    // Text with nothing to search for (only @ and punctuation) finds nothing, rather than failing.
    if (!text) return [];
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

/** A one-line text field: hidden characters get their own sentence, then length and line breaks. */
function lineText(text: string, label: string): string {
  // Trimmed first, so a stray byte order mark at either end is dropped the same way here as in captions.
  const trimmed = text.trim();
  if (hasHiddenNameCharacters(trimmed)) throw new ConvexError(HIDDEN_TEXT_MESSAGE);
  const tidy = tidyName(trimmed);
  if (tidy.length > MAX_ORG_NAME || !isPlainLine(trimmed)) throw new ConvexError(`Use a ${label} of up to ${MAX_ORG_NAME} characters on one line.`);
  return tidy;
}

/** Parse each argument once into the stored shape, or refuse with a sentence that says what to change. */
function cleanOrg(args: { category: Cleaned["category"]; name: string; instagramHandle?: string | undefined; instagramUserId?: string | undefined; facebookPageName?: string | undefined; facebookPageId?: string | undefined; frcTeamNumber?: string | undefined }): Cleaned {
  if (!args.name.trim()) throw new ConvexError("Add a name.");
  const cleaned: Cleaned = { category: args.category, name: lineText(args.name, "name") };
  const handleText = optionalText(args.instagramHandle);
  if (handleText !== undefined) {
    if (hasHiddenNameCharacters(handleText)) throw new ConvexError(HIDDEN_TEXT_MESSAGE);
    const handle = normalizeInstagramHandle(handleText);
    if (!handle) throw new ConvexError("That Instagram handle does not look right. Use letters, numbers, periods and underscores.");
    cleaned.instagramHandle = handle;
  }
  const pageName = optionalText(args.facebookPageName);
  if (pageName !== undefined) cleaned.facebookPageName = lineText(pageName, "Facebook Page name");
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

/** A name, handle or ID is used by one live entry at a time. Archived entries do not count, so an archived one can be replaced and a restore can be refused. */
async function requireUnique(ctx: MutationCtx, entry: Pick<Cleaned, "name" | "instagramHandle" | "instagramUserId" | "facebookPageId">, selfId: Id<"directoryOrgs"> | undefined) {
  const others = <T extends { _id: Id<"directoryOrgs"> }>(rows: T[]) => rows.filter(row => row._id !== selfId);
  const key = nameKey(entry.name);
  if (others(await ctx.db.query("directoryOrgs").withIndex("by_archived_and_nameKey", q => q.eq("archived", false).eq("nameKey", key)).take(2)).length > 0) throw new ConvexError(`An entry named “${entry.name}” is already in the directory.`);
  const handle = entry.instagramHandle;
  if (handle && others(await ctx.db.query("directoryOrgs").withIndex("by_instagramHandle_and_archived", q => q.eq("instagramHandle", handle).eq("archived", false)).take(2)).length > 0) throw new ConvexError(`Another entry already uses @${handle}.`);
  const accountId = entry.instagramUserId;
  if (accountId && others(await ctx.db.query("directoryOrgs").withIndex("by_instagramUserId_and_archived", q => q.eq("instagramUserId", accountId).eq("archived", false)).take(2)).length > 0) throw new ConvexError("Another entry already uses that Instagram account ID.");
  const pageId = entry.facebookPageId;
  if (pageId && others(await ctx.db.query("directoryOrgs").withIndex("by_facebookPageId_and_archived", q => q.eq("facebookPageId", pageId).eq("archived", false)).take(2)).length > 0) throw new ConvexError("Another entry already uses that Facebook Page ID.");
}

function summary(org: Pick<Doc<"directoryOrgs">, "category" | "name" | "instagramHandle" | "instagramUserId" | "facebookPageName" | "facebookPageId" | "frcTeamNumber" | "verifiedAt" | "archived" | "revision">) {
  return { category: org.category, name: org.name, instagramHandle: org.instagramHandle ?? null, instagramUserId: org.instagramUserId ?? null, facebookPageName: org.facebookPageName ?? null, facebookPageId: org.facebookPageId ?? null, frcTeamNumber: org.frcTeamNumber ?? null, verified: org.verifiedAt !== undefined, archived: org.archived, revision: org.revision };
}

/**
 * Add an entry (no orgId) or change one (orgId and the revision the screen showed). Changing a handle, Page name or ID clears verification.
 * `verified` is optional: true saves and verifies in one step (it needs a handle or Page name, as `verify` does), false saves and takes the mark off.
 */
export const upsert = mutation({
  args: {
    orgId: v.optional(v.id("directoryOrgs")), expectedRevision: v.optional(v.number()),
    category: directoryCategoryValidator, name: v.string(),
    instagramHandle: v.optional(v.string()), instagramUserId: v.optional(v.string()), facebookPageName: v.optional(v.string()), facebookPageId: v.optional(v.string()), frcTeamNumber: v.optional(v.string()),
    verified: v.optional(v.boolean()),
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
    await requireUnique(ctx, cleaned, existing?._id);
    // `verified: true` says the handle and Page saved here are right, in the same step as the save, so nothing is ever verified that was not saved.
    if (args.verified === true && !cleaned.instagramHandle && !cleaned.facebookPageName) throw new ConvexError(needsHandleMessage);
    const now = Date.now();
    const fields = { ...cleaned, nameKey: nameKey(cleaned.name), searchText: directorySearchText(cleaned), updatedBy: user._id, updatedAt: now };
    const mark = { verifiedAt: now, verifiedBy: user._id };
    if (!existing) {
      const id = await ctx.db.insert("directoryOrgs", { ...fields, archived: false, revision: 1, ...(args.verified === true ? mark : {}) });
      const created = await ctx.db.get(id);
      // The trail reads in the order things happened: the entry is created (not yet verified), then verified.
      if (created) {
        const unverified = { ...created, verifiedAt: undefined };
        await audit(ctx, user, "directoryOrgs", id, "create", null, summary(unverified));
        if (args.verified === true) await audit(ctx, user, "directoryOrgs", id, "verify", summary(unverified), summary(created));
      }
      return id;
    }
    // The optional fields are written whole: one that was cleared on the screen is removed from the row.
    const identityChanged = existing.instagramHandle !== cleaned.instagramHandle || existing.instagramUserId !== cleaned.instagramUserId || existing.facebookPageName !== cleaned.facebookPageName || existing.facebookPageId !== cleaned.facebookPageId;
    // What the save alone does to the mark: it stays unless the handle, Page or an ID changed.
    const keepsMark = existing.verifiedAt !== undefined && !identityChanged && existing.verifiedBy !== undefined;
    const base: Omit<Doc<"directoryOrgs">, "_id" | "_creationTime"> = { ...fields, archived: false, revision: existing.revision + 1 };
    const afterSave = keepsMark ? { ...base, verifiedAt: existing.verifiedAt, verifiedBy: existing.verifiedBy } : base;
    // Then `verified` has its say: true puts the mark on (again), false takes it off, left out leaves what the save did.
    const replacement = args.verified === true ? { ...base, ...mark } : args.verified === false ? base : afterSave;
    await ctx.db.replace(existing._id, replacement);
    // Two rows when both happen, each from the state before it: the update (its mark as the save alone leaves it), then the change of mark.
    await audit(ctx, user, "directoryOrgs", existing._id, "update", summary(existing), summary(afterSave));
    if (args.verified === true) await audit(ctx, user, "directoryOrgs", existing._id, "verify", summary(afterSave), summary(replacement));
    else if (args.verified === false && afterSave.verifiedAt !== undefined) await audit(ctx, user, "directoryOrgs", existing._id, "unverify", summary(afterSave), summary(replacement));
    return existing._id;
  },
});

/** Hides an entry from every list and from tagging. Returns the new revision, which Undo (restore) needs. Reviewers and Admins only. */
export const archive = mutation({
  args: { orgId: v.id("directoryOrgs"), expectedRevision: v.number() },
  returns: v.number(),
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "reviewer");
    const org = await ctx.db.get(args.orgId);
    if (!org || org.archived) throw new ConvexError(notFoundMessage);
    if (org.revision !== args.expectedRevision) throw new ConvexError(staleMessage);
    const revision = org.revision + 1;
    await ctx.db.patch(org._id, { archived: true, revision, updatedBy: user._id, updatedAt: Date.now() });
    await audit(ctx, user, "directoryOrgs", org._id, "archive", summary(org), summary({ ...org, archived: true, revision }));
    return revision;
  },
});

/**
 * Brings an archived entry back (Undo for Archive), at any time. Its name, handle and IDs are checked again against the live entries, because
 * another entry may have taken them since. Verification and stars are kept as they were. Reviewers and Admins only.
 */
export const restore = mutation({
  args: { orgId: v.id("directoryOrgs"), expectedRevision: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "reviewer");
    const org = await ctx.db.get(args.orgId);
    if (!org) throw new ConvexError(notFoundMessage);
    if (!org.archived) throw new ConvexError("This entry is already in the directory.");
    if (org.revision !== args.expectedRevision) throw new ConvexError(staleMessage);
    await requireUnique(ctx, { name: org.name, instagramHandle: org.instagramHandle, instagramUserId: org.instagramUserId, facebookPageId: org.facebookPageId }, org._id);
    const revision = org.revision + 1;
    await ctx.db.patch(org._id, { archived: false, revision, updatedBy: user._id, updatedAt: Date.now() });
    await audit(ctx, user, "directoryOrgs", org._id, "restore", summary(org), summary({ ...org, archived: false, revision }));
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
    if (args.verified && !org.instagramHandle && !org.facebookPageName) throw new ConvexError(needsHandleMessage);
    const revision = org.revision + 1;
    const now = Date.now();
    if (args.verified) await ctx.db.patch(org._id, { verifiedAt: now, verifiedBy: user._id, revision, updatedBy: user._id, updatedAt: now });
    else await ctx.db.patch(org._id, { verifiedAt: undefined, verifiedBy: undefined, revision, updatedBy: user._id, updatedAt: now });
    await audit(ctx, user, "directoryOrgs", org._id, args.verified ? "verify" : "unverify", summary(org), summary({ ...org, verifiedAt: args.verified ? now : undefined, revision }));
    return null;
  },
});

/** Stars or unstars an entry for the caller only. Returns whether it is starred now. Removing a star always works, even on an archived entry. */
export const toggleFavorite = mutation({
  args: { orgId: v.id("directoryOrgs") },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "editor");
    const mine = await ctx.db.query("directoryFavorites").withIndex("by_userId_and_orgId", q => q.eq("userId", user._id).eq("orgId", args.orgId)).take(2);
    if (mine.length > 0) {
      await Promise.all(mine.map(row => ctx.db.delete(row._id)));
      return false;
    }
    const org = await ctx.db.get(args.orgId);
    if (!org || org.archived) throw new ConvexError(notFoundMessage);
    // The limit counts stars on entries that are still in the directory; stars on archived ones wait for Undo and do not use it up.
    const stars = await storedStars(ctx, user._id);
    const entries = await Promise.all(stars.map(star => ctx.db.get(star.orgId)));
    const live = entries.filter(entry => entry && !entry.archived).length;
    if (live >= MAX_FAVORITES || stars.length >= MAX_STORED_STARS) throw new ConvexError(`You can star up to ${MAX_FAVORITES} entries. Remove a star first.`);
    await ctx.db.insert("directoryFavorites", { userId: user._id, orgId: args.orgId });
    return true;
  },
});
