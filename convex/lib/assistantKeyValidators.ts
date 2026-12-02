import { v } from "convex/values";

export const assistantLevelValidator = v.union(v.literal("none"), v.literal("read"), v.literal("write"));
/** Health is stored with the same validator; the server refuses "write" for it (ASSISTANT_MAX_LEVEL). */
export const assistantScopesValidator = v.object({
  roster: assistantLevelValidator, first: assistantLevelValidator, events: assistantLevelValidator, attendance: assistantLevelValidator,
  permissions: assistantLevelValidator, rooms: assistantLevelValidator, fees: assistantLevelValidator, funds: assistantLevelValidator,
  health: assistantLevelValidator, announcements: assistantLevelValidator,
});
export const assistantModeValidator = v.union(v.literal("all"), v.literal("sensitive"), v.literal("none"));
export const assistantExpiryValidator = v.union(v.literal("30d"), v.literal("90d"), v.literal("1y"));
export const assistantRequestStatusValidator = v.union(v.literal("pending"), v.literal("approved"), v.literal("denied"), v.literal("expired"), v.literal("failed"));
export const assistantCategoryValidator = v.union(
  v.literal("roster"), v.literal("first"), v.literal("events"), v.literal("attendance"), v.literal("permissions"),
  v.literal("rooms"), v.literal("fees"), v.literal("funds"), v.literal("health"), v.literal("announcements"),
);
