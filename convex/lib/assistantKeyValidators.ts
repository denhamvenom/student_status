import { v } from "convex/values";

export const assistantLevelValidator = v.union(v.literal("none"), v.literal("read"), v.literal("write"));
const assistantBaseScopes = {
  roster: assistantLevelValidator, first: assistantLevelValidator, events: assistantLevelValidator, attendance: assistantLevelValidator,
  permissions: assistantLevelValidator, rooms: assistantLevelValidator, fees: assistantLevelValidator, funds: assistantLevelValidator,
  health: assistantLevelValidator, announcements: assistantLevelValidator,
};
/**
 * Scopes as stored and as sent by a screen. Health is stored with the same validator; the server refuses "write" for it
 * (ASSISTANT_MAX_LEVEL). `volunteering` is optional because keys and connections made before that area existed have no such field;
 * a missing value reads as "none" (effectiveScopes in shared/assistant-keys.ts), so nothing existing gains access.
 */
export const assistantScopesValidator = v.object({ ...assistantBaseScopes, volunteering: v.optional(assistantLevelValidator) });
/** Scopes as the server returns them: always complete, a missing Volunteering level already turned into "none". */
export const assistantScopesOutValidator = v.object({ ...assistantBaseScopes, volunteering: assistantLevelValidator });
/** Confirmation modes a Coach can choose (owner decisions: December 2, 2026, no "none"; December 8, 2026, "assistant"). */
export const assistantModeValidator = v.union(v.literal("all"), v.literal("sensitive"), v.literal("assistant"));
/** What a stored key may hold: keys made before December 2, 2026 may still say "none", which is read as "all". */
export const assistantStoredModeValidator = v.union(v.literal("all"), v.literal("sensitive"), v.literal("assistant"), v.literal("none"));
/** How a change made through a key was approved (see ASSISTANT_APPROVAL_KINDS in shared/assistant-keys.ts). */
export const assistantApprovalValidator = v.union(v.literal("coach"), v.literal("assistant"), v.literal("auto"));
export const assistantExpiryValidator = v.union(v.literal("30d"), v.literal("90d"), v.literal("1y"));
/** Connected-app lifetimes (owner decision, December 3, 2026); renewKey accepts these for every key. */
export const assistantLifetimeValidator = v.union(v.literal("30d"), v.literal("60d"), v.literal("90d"), v.literal("1y"));
export const assistantRequestStatusValidator = v.union(v.literal("pending"), v.literal("approved"), v.literal("denied"), v.literal("expired"), v.literal("failed"), v.literal("done"));
/** On background job rows an assistant started: the worker marks its audit rows with the same key (assistantAudit.ts). */
export const assistantJobFields = { assistantKeyId: v.optional(v.id("assistantKeys")), assistantKeyName: v.optional(v.string()), assistantApproval: v.optional(assistantApprovalValidator) };
export const assistantCategoryValidator = v.union(
  v.literal("roster"), v.literal("first"), v.literal("events"), v.literal("attendance"), v.literal("permissions"),
  v.literal("rooms"), v.literal("fees"), v.literal("funds"), v.literal("health"), v.literal("announcements"), v.literal("volunteering"),
);
