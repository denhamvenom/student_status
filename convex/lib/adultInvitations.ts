import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { audit, type AppUser } from "./access";
import { inviteTokenSecret, issueInviteToken, pendingTokenHash } from "./inviteToken";

const RESEND_COOLDOWN_MS = 60 * 60_000;
export const INVITATION_LIFETIME_MS = 7 * 86400000;
/** Resend allows only a few emails a second; a gap between queued emails keeps a large upload from being turned away. */
export const BULK_EMAIL_SPACING_MS = 600;

export const resendAvailableAt = (row: Doc<"adultInvitations">) => Math.max(row.emailQueuedAt ?? row.createdAt, row.emailSentAt ?? row.createdAt) + RESEND_COOLDOWN_MS;

export type InviteBlock = { kind: "account" | "pending" | "tooMany" | "recent"; message: string };
export const inviteBlockMessages = {
  account: "This email already has an account. Change its access in the account list instead.",
  pending: "This email already has an open invitation, so nothing was replaced. Revoke that invitation first if you want to send a new one.",
  tooMany: "This email has too many open invitations. Revoke them, then send a new one.",
  recent: "This invitation was sent less than one hour ago. Wait, then resend it.",
} as const;
/** The same four reasons in the short words the upload's review and results use. */
export const inviteSkipReasons = {
  account: "Already has an account",
  pending: "Already has an open invitation",
  tooMany: "Too many open invitations. Revoke them first.",
  recent: "Invited less than an hour ago",
} as const;

/**
 * Why a new invitation to this email can't be created right now, or null when it can, plus the open invitations a new one would replace.
 * The single form replaces an open invitation that is more than an hour old; an upload (`keepOpen`) never replaces one that hasn't expired.
 */
export async function adultInviteBlock(ctx: QueryCtx | MutationCtx, email: string, now: number, keepOpen: boolean): Promise<{ block: InviteBlock | null; prior: Doc<"adultInvitations">[] }> {
  const blocked = (kind: InviteBlock["kind"], prior: Doc<"adultInvitations">[] = []) => ({ block: { kind, message: inviteBlockMessages[kind] }, prior });
  const existing = await ctx.db.query("appUsers").withIndex("by_email", q => q.eq("email", email)).take(1);
  if (existing.length) return blocked("account");
  const prior = await ctx.db.query("adultInvitations").withIndex("by_email_and_status", q => q.eq("email", email).eq("status", "pending")).take(101);
  if (prior.length > 100) return blocked("tooMany", prior);
  if (keepOpen && prior.some(row => row.expiresAt > now)) return blocked("pending", prior);
  const latest = await ctx.db.query("adultInvitations").withIndex("by_email_and_createdAt", q => q.eq("email", email)).order("desc").first();
  if (latest && resendAvailableAt(latest) > now) return blocked("recent", prior);
  return { block: null, prior };
}

export type NewAdultInvitation = { email: string; name?: string; role: "coach" | "mentor"; travelLead: boolean; financialEdit: boolean; healthExport: boolean };

/** Creates one invitation, replaces the open ones it supersedes, writes the audit entry and queues the email. Shared by the single form and the upload. */
export async function createAdultInvitation(ctx: MutationCtx, actor: AppUser, input: NewAdultInvitation, prior: Doc<"adultInvitations">[], now: number, emailDelayMs = 0) {
  for (const row of prior) await ctx.db.patch(row._id, { status: "replaced" });
  const expiresAt = now + INVITATION_LIFETIME_MS;
  const grants = { role: input.role, travelLead: input.travelLead, financialEdit: input.financialEdit, healthExport: input.healthExport };
  const named = input.name ? { name: input.name } : {};
  const invitationId = await ctx.db.insert("adultInvitations", { email: input.email, ...named, ...grants, tokenHash: pendingTokenHash(), status: "pending", createdBy: actor._id, createdAt: now, expiresAt, emailStatus: "queued", emailQueuedAt: now, emailAttempt: 0 });
  // The derived link needs the row id, so the hash is written right after the insert (same transaction).
  const { stored, job } = await issueInviteToken(inviteTokenSecret(), "adult", invitationId, now);
  await ctx.db.patch(invitationId, stored);
  await audit(ctx, actor, "adultInvitations", invitationId, "create", null, { email: input.email, ...named, ...grants, expiresAt });
  await ctx.scheduler.runAfter(emailDelayMs, internal.adultInviteEmail.send, { inviteId: invitationId, ...job, attempt: 1 });
  await ctx.scheduler.runAfter(emailDelayMs + 20 * 60_000, internal.adultInviteEmail.markStalled, { inviteId: invitationId, hash: stored.tokenHash });
  return { invitationId, expiresAt };
}
