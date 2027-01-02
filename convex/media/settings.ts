import { ConvexError, v, type Infer } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import { mutation, query, type QueryCtx } from "../_generated/server";
import { audit } from "../lib/access";
import { requireMediaRole, shownName } from "../lib/mediaAccess";
import { FLAGS_OFF } from "../lib/mediaPost";
import { mediaFlagsValidator, type MediaFlags } from "../lib/mediaValidators";

// The team's switches (IMPLEMENTATION.md 3.5, 4), one row. Admins only, and every change is audited. No row means paused with every flag off, so
// nothing is published until an Admin turns publishing on. Who may upload from a phone (`phoneUpload`) is a Coach's to change: nothing here touches it.

const settingsRow = (ctx: QueryCtx) => ctx.db.query("mediaSettings").withIndex("by_key", q => q.eq("key", "team")).unique();
type Switches = Pick<Doc<"mediaSettings">, "publishingPaused" | "metaAppLive" | "flags">;
const switchesOf = (row: Doc<"mediaSettings"> | null): Switches =>
  row ? { publishingPaused: row.publishingPaused, metaAppLive: row.metaAppLive, flags: row.flags } : { publishingPaused: true, metaAppLive: false, flags: FLAGS_OFF };

/** The gate of everything that publishes. It says nothing about Meta: `platformMayPublish` is asked as well. */
export const publishingPaused = async (ctx: QueryCtx): Promise<boolean> => switchesOf(await settingsRow(ctx)).publishingPaused;
export const publishingFlags = async (ctx: QueryCtx): Promise<MediaFlags> => switchesOf(await settingsRow(ctx)).flags;

const settingsView = v.object({
  publishingPaused: v.boolean(), metaAppLive: v.boolean(), flags: mediaFlagsValidator,
  /** Both null while nothing was ever changed. `updatedAt` goes back with the next change. */
  updatedAt: v.union(v.number(), v.null()), updatedByName: v.union(v.string(), v.null()),
});

export const get = query({
  args: {},
  returns: settingsView,
  handler: async (ctx): Promise<Infer<typeof settingsView>> => {
    await requireMediaRole(ctx, "admin");
    const row = await settingsRow(ctx);
    return { ...switchesOf(row), updatedAt: row?.updatedAt ?? null, updatedByName: row ? shownName(await ctx.db.get(row.updatedBy)) : null };
  },
});

/** One switch at a time. With `publishingPaused`, `on` means paused. */
const changeValidator = v.object({
  setting: v.union(v.literal("publishingPaused"), v.literal("metaAppLive"), v.literal("fbMultiPhoto"), v.literal("fbStories"), v.literal("fbMentionLinks")),
  on: v.boolean(),
});

function changed(before: Switches, { setting, on }: Infer<typeof changeValidator>): Switches {
  switch (setting) {
    case "publishingPaused": case "metaAppLive": return { ...before, [setting]: on };
    case "fbMultiPhoto": case "fbStories": case "fbMentionLinks": return { ...before, flags: { ...before.flags, [setting]: on } };
    default: { const unreachable: never = setting; throw new Error(`Unknown setting: ${String(unreachable)}`); }
  }
}

/** `expectedUpdatedAt` is what the screen last read from `get`, so of two Admins at once the second is refused. */
export const update = mutation({
  args: { change: changeValidator, expectedUpdatedAt: v.union(v.number(), v.null()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { user } = await requireMediaRole(ctx, "admin");
    const row = await settingsRow(ctx);
    if ((row?.updatedAt ?? null) !== args.expectedUpdatedAt) throw new ConvexError("These settings changed since you opened them. Reload the page, then make your change again.");
    const before = switchesOf(row);
    const after = changed(before, args.change);
    // Two changes within one millisecond must not look like one to the check above.
    const fields = { ...after, updatedBy: user._id, updatedAt: Math.max(Date.now(), (row?.updatedAt ?? 0) + 1) };
    const id = row?._id ?? await ctx.db.insert("mediaSettings", { key: "team", phoneUpload: "editors", ...fields });
    if (row) await ctx.db.patch(row._id, fields);
    await audit(ctx, user, "mediaSettings", id, "update", before, after);
    return null;
  },
});
