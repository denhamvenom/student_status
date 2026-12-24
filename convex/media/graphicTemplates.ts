import { RateLimiter } from "@convex-dev/rate-limiter";
import { ConvexError, v } from "convex/values";
import { components } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import { audit } from "../lib/access";
import { layersProblem } from "../lib/graphicLayers";
import { requireMediaRole } from "../lib/mediaAccess";
import { HIDDEN_TEXT_MESSAGE, MAX_TEMPLATE_NAME, hasHiddenNameCharacters, isPlainLine, nameKey, tidyName } from "../lib/mediaFields";
import { HOUR_MS } from "../lib/mediaUpload";
import { graphicAspectValidator, graphicLayerValidator, type GraphicLayer } from "../lib/mediaValidators";

// Graphic templates (IMPLEMENTATION.md 3.5, 4), in the manner of the caption templates in templates.ts. Everyone with Venom Media access reads them;
// Reviewers and Admins save, archive and restore them, audited. A save adds a version row and never changes an old one, so a graphic made
// from a version can always be traced to it. The starter templates ship in the app and are not here.

const justChangedMessage = "This template changed a moment ago. Try again.";
/** At most this many active templates, so the list is one bounded read. */
const MAX_TEMPLATES = 60;
/** Old versions are never deleted, so the number of saves is what limits their growth. */
const limiter = new RateLimiter(components.rateLimiter, { mediaGraphicTemplateSaves: { kind: "fixed window", rate: 60, period: HOUR_MS } });

const rowValidator = v.object({
  _id: v.id("graphicTemplates"), name: v.string(), aspect: graphicAspectValidator, archived: v.boolean(), revision: v.number(), updatedAt: v.number(),
  versionId: v.id("graphicTemplateVersions"), version: v.number(), layers: v.array(graphicLayerValidator),
});

async function currentVersion(ctx: QueryCtx, template: Doc<"graphicTemplates">): Promise<Doc<"graphicTemplateVersions">> {
  const version = template.currentVersionId ? await ctx.db.get(template.currentVersionId) : null;
  if (!version) throw new Error(`Graphic template ${template._id} has no version.`); // `save` writes both in one transaction
  return version;
}
async function project(ctx: QueryCtx, template: Doc<"graphicTemplates">) {
  const version = await currentVersion(ctx, template);
  return {
    _id: template._id, name: template.name, aspect: template.aspect, archived: template.archived, revision: template.revision, updatedAt: template.updatedAt,
    versionId: version._id, version: version.version, layers: version.layers,
  };
}

export const list = query({
  args: {},
  returns: v.array(rowValidator),
  handler: async ctx => {
    await requireMediaRole(ctx, "editor");
    const rows = await ctx.db.query("graphicTemplates").withIndex("by_archived_and_nameKey", q => q.eq("archived", false)).take(MAX_TEMPLATES);
    return await Promise.all(rows.map(row => project(ctx, row)));
  },
});

/** One template by id, archived or not. Null when it does not exist. */
export const get = query({
  args: { templateId: v.id("graphicTemplates") },
  returns: v.union(rowValidator, v.null()),
  handler: async (ctx, args) => {
    await requireMediaRole(ctx, "editor");
    const template = await ctx.db.get(args.templateId);
    return template ? await project(ctx, template) : null;
  },
});

/** The words on the layers stay in the version rows; the trail says which version it was. */
function summary(template: Pick<Doc<"graphicTemplates">, "name" | "aspect" | "archived" | "revision">, version: { version: number; layers: number }) {
  return { name: template.name, aspect: template.aspect, archived: template.archived, revision: template.revision, version: version.version, layers: version.layers };
}
const versionSummary = (row: Doc<"graphicTemplateVersions">) => ({ version: row.version, layers: row.layers.length });

/** A name is used by one live template at a time (case and extra spaces do not make a new name). */
async function requireFreeName(ctx: MutationCtx, name: string, selfId: Id<"graphicTemplates"> | undefined, takenMessage: string) {
  const key = nameKey(name);
  const same = await ctx.db.query("graphicTemplates").withIndex("by_archived_and_nameKey", q => q.eq("archived", false).eq("nameKey", key)).take(2);
  if (same.some(template => template._id !== selfId)) throw new ConvexError(takenMessage);
}

async function requireRoom(ctx: MutationCtx) {
  const active = await ctx.db.query("graphicTemplates").withIndex("by_archived_and_nameKey", q => q.eq("archived", false)).take(MAX_TEMPLATES);
  if (active.length >= MAX_TEMPLATES) throw new ConvexError(`There are already ${MAX_TEMPLATES} templates. Archive one before adding another.`);
}

/** A template is for everyone, so it holds only pictures every Editor can use: ready photos from the team Drive. */
async function requireSharedPictures(ctx: MutationCtx, layers: readonly GraphicLayer[]) {
  for (const layer of layers) {
    if ((layer.kind !== "photo" && layer.kind !== "cutout") || layer.assetId === undefined) continue;
    const asset = await ctx.db.get(layer.assetId);
    if (!asset || asset.source !== "drive" || asset.kind !== "image" || asset.state !== "ready") throw new ConvexError(`The photo on the layer “${layer.name}” can’t be saved in a template. Choose one from the team Drive.`);
    if (layer.kind === "cutout" && asset.mimeType !== "image/png") throw new ConvexError("Use a PNG with a transparent background for a cut-out.");
  }
}

/** Add a template (no templateId) or change one (templateId and the revision the screen showed). */
export const save = mutation({
  args: { templateId: v.optional(v.id("graphicTemplates")), expectedRevision: v.optional(v.number()), name: v.string(), aspect: graphicAspectValidator, layers: v.array(graphicLayerValidator) },
  returns: v.object({ templateId: v.id("graphicTemplates"), versionId: v.id("graphicTemplateVersions"), revision: v.number() }),
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "reviewer");
    const trimmedName = args.name.trim();
    if (!trimmedName) throw new ConvexError("Give the template a name.");
    if (hasHiddenNameCharacters(trimmedName)) throw new ConvexError(HIDDEN_TEXT_MESSAGE);
    const name = tidyName(trimmedName);
    if (name.length > MAX_TEMPLATE_NAME || !isPlainLine(trimmedName)) throw new ConvexError(`Use a name of up to ${MAX_TEMPLATE_NAME} characters on one line.`);
    const problem = layersProblem(args.layers);
    if (problem) throw new ConvexError(problem);
    const existing = args.templateId ? await ctx.db.get(args.templateId) : null;
    if (args.templateId) {
      if (!existing || existing.archived) throw new ConvexError("This template was archived. Use Save as new template to keep your changes.");
      if (args.expectedRevision !== existing.revision) throw new ConvexError("This template changed since you opened it. Use Save as new template to keep your changes.");
    }
    await requireFreeName(ctx, name, existing?._id, `A template named “${name}” already exists. Use another name.`);
    await requireSharedPictures(ctx, args.layers);
    const now = Date.now();
    const revision = (existing?.revision ?? 0) + 1;
    const fields = { name, nameKey: nameKey(name), aspect: args.aspect, archived: false, revision, updatedBy: user._id, updatedAt: now };
    const before = existing ? await currentVersion(ctx, existing) : null;
    if (!existing) await requireRoom(ctx);
    if (!(await limiter.limit(ctx, "mediaGraphicTemplateSaves", { key: user._id })).ok) throw new ConvexError("You’ve reached your hourly limit for saving templates. Try again in an hour.");
    const templateId = existing?._id ?? await ctx.db.insert("graphicTemplates", fields);
    const version = (before?.version ?? 0) + 1;
    const versionId = await ctx.db.insert("graphicTemplateVersions", { templateId, version, layers: args.layers, createdBy: user._id, createdAt: now });
    await ctx.db.patch(templateId, { ...fields, currentVersionId: versionId });
    await audit(ctx, user, "graphicTemplates", templateId, existing ? "update" : "create", existing && before ? summary(existing, versionSummary(before)) : null, summary(fields, { version, layers: args.layers.length }));
    return { templateId, versionId, revision };
  },
});

/** Hides a template from the list. Returns the new revision, which Undo (restore) needs. */
export const archive = mutation({
  args: { templateId: v.id("graphicTemplates"), expectedRevision: v.number() },
  returns: v.number(),
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "reviewer");
    const template = await ctx.db.get(args.templateId);
    if (!template || template.archived) throw new ConvexError("That template was already archived.");
    if (template.revision !== args.expectedRevision) throw new ConvexError(justChangedMessage);
    const revision = template.revision + 1;
    const version = versionSummary(await currentVersion(ctx, template));
    await ctx.db.patch(template._id, { archived: true, revision, updatedBy: user._id, updatedAt: Date.now() });
    await audit(ctx, user, "graphicTemplates", template._id, "archive", summary(template, version), summary({ ...template, archived: true, revision }, version));
    return revision;
  },
});

/** Brings an archived template back (Undo for Archive), at any time, if its name is still free and there is room. */
export const restore = mutation({
  args: { templateId: v.id("graphicTemplates"), expectedRevision: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "reviewer");
    const template = await ctx.db.get(args.templateId);
    if (!template) throw new ConvexError("That template is no longer available.");
    if (!template.archived) throw new ConvexError("This template is already in the list.");
    if (template.revision !== args.expectedRevision) throw new ConvexError(justChangedMessage);
    await requireFreeName(ctx, template.name, template._id, `Another template is now named “${template.name}”. Archive that one first, then restore this one.`);
    await requireRoom(ctx);
    const revision = template.revision + 1;
    const version = versionSummary(await currentVersion(ctx, template));
    await ctx.db.patch(template._id, { archived: false, revision, updatedBy: user._id, updatedAt: Date.now() });
    await audit(ctx, user, "graphicTemplates", template._id, "restore", summary(template, version), summary({ ...template, archived: false, revision }, version));
    return null;
  },
});
