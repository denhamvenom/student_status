import { ConvexError, v } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import { mutation, query } from "../_generated/server";
import { audit } from "../lib/access";
import { MAX_HASHTAGS, MAX_TEMPLATE_NAME, captionProblem, isHashtagWord, isPlainLine } from "../lib/mediaFields";
import { requireMediaRole } from "../lib/mediaAccess";

// Caption templates (IMPLEMENTATION.md 3.5, 4). Everyone with Venom Media access reads them; Reviewers and Admins (the Coach counts as Admin)
// save and archive them, and every change is audited. Text is plain text and is never read as HTML or Markdown.

const staleMessage = "This template changed since you opened it. Reload the list, then try again.";
const notFoundMessage = "This template was not found. Reload the list, then try again.";
/** At most this many active templates, so the list is one bounded read. */
const MAX_TEMPLATES = 100;

const rowValidator = v.object({
  _id: v.id("captionTemplates"), name: v.string(), body: v.string(), facebook: v.union(v.string(), v.null()), hashtags: v.array(v.string()), archived: v.boolean(), revision: v.number(),
});

function project(template: Doc<"captionTemplates">) {
  return { _id: template._id, name: template.name, body: template.body, facebook: template.facebook ?? null, hashtags: template.hashtags, archived: template.archived, revision: template.revision };
}

const problemMessage = {
  empty: "Write the Instagram text.",
  tooLong: "That text is too long. Use up to 2,200 characters.",
  controlCharacters: "That text has characters that can’t be posted. Remove them, then try again.",
  unknownField: "Use Insert field to add event details.",
} as const;

export const list = query({
  args: {},
  returns: v.array(rowValidator),
  handler: async ctx => {
    await requireMediaRole(ctx, "editor");
    const rows = await ctx.db.query("captionTemplates").withIndex("by_archived_and_name", q => q.eq("archived", false)).take(MAX_TEMPLATES);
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

/** Add a template (no templateId) or change one (templateId and the revision the screen showed). */
export const save = mutation({
  args: { templateId: v.optional(v.id("captionTemplates")), expectedRevision: v.optional(v.number()), name: v.string(), body: v.string(), facebook: v.optional(v.string()), hashtags: v.array(v.string()) },
  returns: v.id("captionTemplates"),
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "reviewer");
    const name = args.name.trim();
    if (!name) throw new ConvexError("Give the template a name.");
    if (name.length > MAX_TEMPLATE_NAME || !isPlainLine(name)) throw new ConvexError(`Use a name of up to ${MAX_TEMPLATE_NAME} characters on one line.`);
    const bodyProblem = captionProblem(args.body, { allowEmpty: false });
    if (bodyProblem) throw new ConvexError(problemMessage[bodyProblem]);
    const facebookProblem = args.facebook === undefined ? null : captionProblem(args.facebook, { allowEmpty: true });
    if (facebookProblem) throw new ConvexError(problemMessage[facebookProblem]);
    if (args.hashtags.length > MAX_HASHTAGS) throw new ConvexError(`Use up to ${MAX_HASHTAGS} hashtags.`);
    // Stored without the #. The same word twice is one hashtag.
    if (!args.hashtags.every(isHashtagWord)) throw new ConvexError("Hashtags use letters, numbers and underscores, with no spaces.");
    const hashtags = args.hashtags.filter((tag, index) => args.hashtags.findIndex(other => other.toLowerCase() === tag.toLowerCase()) === index);
    const existing = args.templateId ? await ctx.db.get(args.templateId) : null;
    if (args.templateId) {
      if (!existing || existing.archived) throw new ConvexError(notFoundMessage);
      if (args.expectedRevision !== existing.revision) throw new ConvexError(staleMessage);
    }
    const sameName = await ctx.db.query("captionTemplates").withIndex("by_archived_and_name", q => q.eq("archived", false).eq("name", name)).take(2);
    if (sameName.some(template => template._id !== args.templateId)) throw new ConvexError(`A template named “${name}” already exists.`);
    const facebook = args.facebook?.trim() ? args.facebook.trim() : undefined;
    const fields = { name, body: args.body.trim(), ...(facebook !== undefined ? { facebook } : {}), hashtags, updatedBy: user._id, updatedAt: Date.now() };
    if (!existing) {
      const active = await ctx.db.query("captionTemplates").withIndex("by_archived_and_name", q => q.eq("archived", false)).take(MAX_TEMPLATES);
      if (active.length >= MAX_TEMPLATES) throw new ConvexError(`There are already ${MAX_TEMPLATES} templates. Archive one before adding another.`);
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

export const archive = mutation({
  args: { templateId: v.id("captionTemplates"), expectedRevision: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "reviewer");
    const template = await ctx.db.get(args.templateId);
    if (!template || template.archived) throw new ConvexError(notFoundMessage);
    if (template.revision !== args.expectedRevision) throw new ConvexError(staleMessage);
    await ctx.db.patch(template._id, { archived: true, revision: template.revision + 1, updatedBy: user._id, updatedAt: Date.now() });
    await audit(ctx, user, "captionTemplates", template._id, "archive", summary(template), summary({ ...template, archived: true, revision: template.revision + 1 }));
    return null;
  },
});
