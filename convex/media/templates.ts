import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { mutation, query, type MutationCtx } from "../_generated/server";
import { audit } from "../lib/access";
import { HIDDEN_TEXT_MESSAGE, MAX_CAPTION_LENGTH, MAX_HASHTAGS, MAX_TEMPLATE_NAME, captionLengthWithHashtags, captionProblem, countHashtags, hasHiddenNameCharacters, hasVisibleText, isHashtagWord, isPlainLine, nameKey, tidyName, type CaptionProblem } from "../lib/mediaFields";
import { requireMediaRole } from "../lib/mediaAccess";

// Caption templates (IMPLEMENTATION.md 3.5, 4). Everyone with Venom Media access reads them; Reviewers and Admins (the Coach counts as Admin)
// save, archive and restore them, and every change is audited. Text is plain text and is never read as HTML or Markdown.

const staleMessage = "This template changed since you opened it. Close it and open it again, then redo your change.";
const notFoundMessage = "This template is no longer available. Close this to see the current list.";
/** At most this many active templates, so the list is one bounded read. */
const MAX_TEMPLATES = 100;

const rowValidator = v.object({
  _id: v.id("captionTemplates"), name: v.string(), body: v.string(), facebook: v.union(v.string(), v.null()), hashtags: v.array(v.string()), archived: v.boolean(), revision: v.number(),
});

function project(template: Doc<"captionTemplates">) {
  return { _id: template._id, name: template.name, body: template.body, facebook: template.facebook ?? null, hashtags: template.hashtags, archived: template.archived, revision: template.revision };
}

const tooLong = (field: string) => `The ${field} is too long. Use up to 2,200 characters.`;
const problemMessage = (problem: CaptionProblem, field: string) => {
  switch (problem) {
    case "empty": return "Write the Instagram text.";
    case "tooLong": return tooLong(field);
    case "controlCharacters": return "That text has characters that can’t be posted. Remove them, then try again.";
    case "hiddenCharacters": return HIDDEN_TEXT_MESSAGE;
    case "unknownField": return "Use Insert field to add event details.";
  }
};

export const list = query({
  args: {},
  returns: v.array(rowValidator),
  handler: async ctx => {
    await requireMediaRole(ctx, "editor");
    const rows = await ctx.db.query("captionTemplates").withIndex("by_archived_and_nameKey", q => q.eq("archived", false)).take(MAX_TEMPLATES);
    return rows.map(project);
  },
});

/** One template by id, archived or not. Null when it does not exist. */
export const get = query({
  args: { templateId: v.id("captionTemplates") },
  returns: v.union(rowValidator, v.null()),
  handler: async (ctx, args) => {
    await requireMediaRole(ctx, "editor");
    const template = await ctx.db.get(args.templateId);
    return template ? project(template) : null;
  },
});

function summary(template: Pick<Doc<"captionTemplates">, "name" | "body" | "facebook" | "hashtags" | "archived" | "revision">) {
  return { name: template.name, body: template.body, facebook: template.facebook ?? null, hashtags: template.hashtags, archived: template.archived, revision: template.revision };
}

/** A name is used by one live template at a time (case and extra spaces do not make a new name). */
async function requireFreeName(ctx: MutationCtx, name: string, selfId: Id<"captionTemplates"> | undefined) {
  const key = nameKey(name);
  const same = await ctx.db.query("captionTemplates").withIndex("by_archived_and_nameKey", q => q.eq("archived", false).eq("nameKey", key)).take(2);
  if (same.some(template => template._id !== selfId)) throw new ConvexError(`A template named “${name}” already exists.`);
}

async function requireRoom(ctx: MutationCtx) {
  const active = await ctx.db.query("captionTemplates").withIndex("by_archived_and_nameKey", q => q.eq("archived", false)).take(MAX_TEMPLATES);
  if (active.length >= MAX_TEMPLATES) throw new ConvexError(`There are already ${MAX_TEMPLATES} templates. Archive one before adding another.`);
}

/**
 * Add a template (no templateId) or change one (templateId and the revision the screen showed).
 * The Instagram caption is the text plus the hashtags line, so the 30-hashtag and 2,200-character limits count both together; the Facebook text keeps its own length limit.
 * These limits are checked on the stored text, with fields unfilled. M6 (Compose) must check them again on the filled-in caption, where the event name and date are words.
 */
export const save = mutation({
  args: { templateId: v.optional(v.id("captionTemplates")), expectedRevision: v.optional(v.number()), name: v.string(), body: v.string(), facebook: v.optional(v.string()), hashtags: v.array(v.string()) },
  returns: v.id("captionTemplates"),
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "reviewer");
    if (!args.name.trim()) throw new ConvexError("Give the template a name.");
    // Trimmed first, as everywhere else, so a stray byte order mark at either end is dropped rather than refused.
    const trimmedName = args.name.trim();
    if (hasHiddenNameCharacters(trimmedName)) throw new ConvexError(HIDDEN_TEXT_MESSAGE);
    const name = tidyName(trimmedName);
    if (name.length > MAX_TEMPLATE_NAME || !isPlainLine(trimmedName)) throw new ConvexError(`Use a name of up to ${MAX_TEMPLATE_NAME} characters on one line.`);
    const bodyProblem = captionProblem(args.body, { allowEmpty: false });
    if (bodyProblem) throw new ConvexError(problemMessage(bodyProblem, "Instagram text"));
    const facebookProblem = args.facebook === undefined ? null : captionProblem(args.facebook, { allowEmpty: true });
    if (facebookProblem) throw new ConvexError(problemMessage(facebookProblem, "Facebook text"));
    // Stored without the #. The same word twice is one hashtag.
    if (!args.hashtags.every(isHashtagWord)) throw new ConvexError("Each hashtag can use only letters, numbers and underscores.");
    const hashtags = args.hashtags.filter((tag, index) => args.hashtags.findIndex(other => other.toLowerCase() === tag.toLowerCase()) === index);
    if (countHashtags(args.body, hashtags) > MAX_HASHTAGS) throw new ConvexError(`Use up to ${MAX_HASHTAGS} hashtags, counting the ones in the text.`);
    if (captionLengthWithHashtags(args.body, hashtags) > MAX_CAPTION_LENGTH) throw new ConvexError(tooLong("Instagram text and hashtags"));
    const existing = args.templateId ? await ctx.db.get(args.templateId) : null;
    if (args.templateId) {
      if (!existing || existing.archived) throw new ConvexError(notFoundMessage);
      if (args.expectedRevision !== existing.revision) throw new ConvexError(staleMessage);
    }
    await requireFreeName(ctx, name, existing?._id);
    const facebook = args.facebook !== undefined && hasVisibleText(args.facebook) ? args.facebook.trim() : undefined;
    const fields = { name, nameKey: nameKey(name), body: args.body.trim(), ...(facebook !== undefined ? { facebook } : {}), hashtags, updatedBy: user._id, updatedAt: Date.now() };
    if (!existing) {
      await requireRoom(ctx);
      const id = await ctx.db.insert("captionTemplates", { ...fields, archived: false, revision: 1 });
      await audit(ctx, user, "captionTemplates", id, "create", null, summary({ ...fields, facebook, archived: false, revision: 1 }));
      return id;
    }
    // Written whole, so a Facebook text that was cleared on the screen is removed from the row.
    await ctx.db.replace(existing._id, { ...fields, archived: false, revision: existing.revision + 1 });
    await audit(ctx, user, "captionTemplates", existing._id, "update", summary(existing), summary({ ...fields, facebook, archived: false, revision: existing.revision + 1 }));
    return existing._id;
  },
});

/** Hides a template from the list. Returns the new revision, which Undo (restore) needs. */
export const archive = mutation({
  args: { templateId: v.id("captionTemplates"), expectedRevision: v.number() },
  returns: v.number(),
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "reviewer");
    const template = await ctx.db.get(args.templateId);
    if (!template || template.archived) throw new ConvexError(notFoundMessage);
    if (template.revision !== args.expectedRevision) throw new ConvexError(staleMessage);
    const revision = template.revision + 1;
    await ctx.db.patch(template._id, { archived: true, revision, updatedBy: user._id, updatedAt: Date.now() });
    await audit(ctx, user, "captionTemplates", template._id, "archive", summary(template), summary({ ...template, archived: true, revision }));
    return revision;
  },
});

/** Brings an archived template back (Undo for Archive), at any time, if its name is still free and there is room among the 100 active templates. */
export const restore = mutation({
  args: { templateId: v.id("captionTemplates"), expectedRevision: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "reviewer");
    const template = await ctx.db.get(args.templateId);
    if (!template) throw new ConvexError(notFoundMessage);
    if (!template.archived) throw new ConvexError("This template is already in the list.");
    if (template.revision !== args.expectedRevision) throw new ConvexError(staleMessage);
    await requireFreeName(ctx, template.name, template._id);
    await requireRoom(ctx);
    const revision = template.revision + 1;
    await ctx.db.patch(template._id, { archived: false, revision, updatedBy: user._id, updatedAt: Date.now() });
    await audit(ctx, user, "captionTemplates", template._id, "restore", summary(template), summary({ ...template, archived: false, revision }));
    return null;
  },
});
