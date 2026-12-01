import { RateLimiter } from "@convex-dev/rate-limiter";
import { ConvexError, v } from "convex/values";
import { components, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, query } from "./_generated/server";
import { requireRole, viewer } from "./lib/access";
import { adminContactError } from "./lib/adminContact";
import { adultInviteBlock, BULK_EMAIL_SPACING_MS, createAdultInvitation, inviteSkipReasons } from "./lib/adultInvitations";
import { tokenHash } from "./lib/invitationIdentity";
import { parentInviteEmailConfiguration } from "./lib/parentInviteEmail";
import { checkAdultInviteRow, MAX_ADULT_INVITE_ROWS } from "../shared/adult-invite-rows";

/**
 * A Coach can send up to 100 invitations from files at once. Each one used up comes back gradually (about four an hour), so the full 100 is
 * available again after a day. This is a token bucket, not a fixed daily window. The single form is not counted.
 */
export const BULK_INVITES_PER_DAY = 100;
const limiter = new RateLimiter(components.rateLimiter, {
  adultBulkInvites: { kind: "token bucket", rate: BULK_INVITES_PER_DAY, period: 24 * 60 * 60_000, capacity: BULK_INVITES_PER_DAY },
});

// Coach-only upload of many Mentors and Travel Leads. Coaches are never created here; they are invited one at a time with `accounts.inviteAdult`.
const rowInput = v.object({ name: v.string(), email: v.string(), role: v.string(), financialEdit: v.boolean(), healthExport: v.boolean() });
const skipKind = v.union(v.literal("account"), v.literal("pending"), v.literal("recent"), v.literal("tooMany"));
const emailStatus = v.union(v.literal("queued"), v.literal("sent"), v.literal("failed"), v.literal("not_sent"));

/** What the review step shows for emails the upload would skip. The upload itself decides again when it runs. */
export const preview = query({
  args: { emails: v.array(v.string()), asOf: v.number() },
  returns: v.object({ emailReady: v.boolean(), rows: v.array(v.object({ email: v.string(), skip: v.union(skipKind, v.null()), reason: v.union(v.string(), v.null()) })) }),
  handler: async (ctx, args) => {
    const actor = await viewer(ctx); requireRole(actor, "coach");
    if (args.emails.length > MAX_ADULT_INVITE_ROWS) throw new ConvexError(`Upload at most ${MAX_ADULT_INVITE_ROWS} people at a time. Split the file, then try again.`);
    // A query can't read the clock, and `adultInviteBlock` is only a read; the page passes the time it reviewed the file.
    const rows = await Promise.all(args.emails.map(async raw => {
      const email = raw.trim().toLowerCase();
      const { block } = await adultInviteBlock(ctx, email, args.asOf, true);
      return { email: raw, skip: block?.kind ?? null, reason: block ? inviteSkipReasons[block.kind] : null };
    }));
    // Only whether invitation email is set up, never its settings, so the review step can say so before Send. `create` checks again.
    return { emailReady: parentInviteEmailConfiguration() !== null, rows };
  },
});

export const create = mutation({
  args: { rows: v.array(rowInput), idempotencyKey: v.string() },
  returns: v.object({ batchId: v.id("adultInviteBatches"), created: v.number(), skipped: v.number() }),
  handler: async (ctx, args) => {
    const actor = await viewer(ctx); requireRole(actor, "coach");
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(args.idempotencyKey)) throw new ConvexError("This upload couldn't be submitted. Reload the page, then upload the file again.");
    if (args.rows.length < 1 || args.rows.length > MAX_ADULT_INVITE_ROWS) throw new ConvexError(`Upload between 1 and ${MAX_ADULT_INVITE_ROWS} people at a time. Split the file, then try again.`);
    const rows = args.rows.map(row => {
      const checked = checkAdultInviteRow(row);
      if (checked.problem || !checked.role) throw new ConvexError(`${checked.email ? `${checked.email}: ` : ""}${checked.problem ?? "Choose Mentor or Travel Lead as the role."}`);
      return { name: checked.name, email: checked.email, travelLead: checked.role === "travelLead", financialEdit: row.financialEdit, healthExport: row.healthExport };
    });
    const seen = new Set<string>();
    for (const row of rows) {
      if (seen.has(row.email)) throw new ConvexError(`${row.email} appears more than once in this upload. Remove the extra row, then try again.`);
      seen.add(row.email);
    }
    const requestHash = await tokenHash(JSON.stringify(rows));
    const previous = await ctx.db.query("adultInviteBatches").withIndex("by_createdBy_and_idempotencyKey", q => q.eq("createdBy", actor._id).eq("idempotencyKey", args.idempotencyKey)).unique();
    if (previous) {
      if (previous.requestHash !== requestHash) throw new ConvexError("These invitations were already sent. Reload the page and check the Invitations list.");
      return { batchId: previous._id, created: previous.createdCount, skipped: previous.skippedCount };
    }
    if (!parentInviteEmailConfiguration()) throw adminContactError("inviteEmailNotConfigured", "Invitation email isn't set up yet, so nothing was sent. Ask the person who set up Venom Status for your team to turn it on.");
    const now = Date.now();
    type Outcome = { email: string; outcome: "created" | "skipped"; reason?: string; invitationId?: Id<"adultInvitations"> };
    const outcomes = new Map<string, Outcome>();
    const open: Array<{ row: (typeof rows)[number]; prior: Doc<"adultInvitations">[] }> = [];
    for (const row of rows) {
      const { block, prior } = await adultInviteBlock(ctx, row.email, now, true);
      if (block) outcomes.set(row.email, { email: row.email, outcome: "skipped", reason: inviteSkipReasons[block.kind] });
      else open.push({ row, prior });
    }
    // Only invitations that will really be created use up the day's allowance; a refused upload writes nothing.
    const allowance = open.length ? await limiter.limit(ctx, "adultBulkInvites", { key: actor._id, count: open.length }) : null;
    if (allowance && !allowance.ok) {
      const hours = allowance.retryAfter ? Math.max(1, Math.ceil(allowance.retryAfter / 3_600_000)) : null;
      const when = hours ? `You can send this many in about ${hours} hour${hours === 1 ? "" : "s"}.` : "Try again later.";
      throw new ConvexError(`You can send up to ${BULK_INVITES_PER_DAY} invitations from files at once, and the allowance refills gradually over a day. This upload would go over it. ${when} You can also send fewer now, or invite people one at a time with the form on this page.`);
    }
    let created = 0;
    for (const { row, prior } of open) {
      const { invitationId } = await createAdultInvitation(ctx, actor, { email: row.email, name: row.name || undefined, role: "mentor", travelLead: row.travelLead, financialEdit: row.financialEdit, healthExport: row.healthExport }, prior, now, created * BULK_EMAIL_SPACING_MS);
      outcomes.set(row.email, { email: row.email, outcome: "created", invitationId });
      created++;
    }
    const results = rows.map(row => outcomes.get(row.email)!); // in the order of the file
    const skipped = results.length - created;
    const batchId = await ctx.db.insert("adultInviteBatches", { createdBy: actor._id, createdAt: now, idempotencyKey: args.idempotencyKey, requestHash, createdCount: created, skippedCount: skipped, rows: results });
    return { batchId, created, skipped };
  },
});

/** The results step: each row of the Coach's own upload with the current state of its invitation email. */
export const result = query({
  args: { batchId: v.id("adultInviteBatches") },
  returns: v.union(v.null(), v.object({ created: v.number(), skipped: v.number(), rows: v.array(v.object({ email: v.string(), outcome: v.union(v.literal("created"), v.literal("skipped")), reason: v.union(v.string(), v.null()), emailStatus: v.union(emailStatus, v.null()) })) })),
  handler: async (ctx, args) => {
    const actor = await viewer(ctx); requireRole(actor, "coach");
    const batch = await ctx.db.get(args.batchId);
    if (!batch || batch.createdBy !== actor._id) return null;
    const rows = await Promise.all(batch.rows.map(async row => {
      const invitation = row.invitationId ? await ctx.db.get(row.invitationId) : null;
      return { email: row.email, outcome: row.outcome, reason: row.reason ?? null, emailStatus: invitation ? invitation.emailStatus ?? "not_sent" as const : null };
    }));
    return { created: batch.createdCount, skipped: batch.skippedCount, rows };
  },
});

const BATCH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const BATCH_PURGE_PAGE = 100;

/** Daily retention sweep: upload records hold email addresses (skipped people too), so they are deleted 30 days after creation, in bounded pages, rescheduling itself while more remain. The invitations themselves are not touched. */
export const purgeOldBatches = internalMutation({
  args: {}, returns: v.null(),
  handler: async ctx => {
    const old = await ctx.db.query("adultInviteBatches").withIndex("by_creation_time", q => q.lt("_creationTime", Date.now() - BATCH_RETENTION_MS)).take(BATCH_PURGE_PAGE);
    for (const row of old) await ctx.db.delete(row._id);
    if (old.length === BATCH_PURGE_PAGE) await ctx.scheduler.runAfter(0, internal.adultBulkInvites.purgeOldBatches, {});
    return null;
  },
});
