import aggregate from "@convex-dev/aggregate/convex.config.js";
import { defineApp } from "convex/server";
import { v } from "convex/values";
import rateLimiter from "@convex-dev/rate-limiter/convex.config.js";

const app = defineApp({ env: {
  SITE_URL: v.optional(v.string()),
  SIGN_IN_MAINTENANCE_COACH_EMAIL: v.optional(v.string()),
  PERMISSION_REAL_SIGNING_ENABLED: v.optional(v.string()),
  PERMISSION_REAL_SIGNING_CLOUD_URL: v.optional(v.string()),
  PRODUCTION_BOOTSTRAP_ENABLED: v.optional(v.string()),
  PRODUCTION_BOOTSTRAP_CLOUD_URL: v.optional(v.string()),
  SYNTHETIC_REHEARSAL_CLEANUP_ENABLED: v.optional(v.string()),
  SYNTHETIC_REHEARSAL_CLEANUP_CLOUD_URL: v.optional(v.string()),
  TIMECLOCK_CALENDAR_ID: v.optional(v.string()),
  TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_EMAIL: v.optional(v.string()),
  TIMECLOCK_CALENDAR_SERVICE_ACCOUNT_PRIVATE_KEY: v.optional(v.string()),
  STUDENT_STATUS_CALENDAR_WRITE_ENABLED: v.optional(v.string()),
  GOOGLE_SHEETS_SERVICE_ACCOUNT_EMAIL: v.optional(v.string()),
  GOOGLE_SHEETS_SERVICE_ACCOUNT_PRIVATE_KEY: v.optional(v.string()),
  GOOGLE_SHEETS_EXPORT_ENABLED: v.optional(v.string()),
  TIMECLOCK_OPERATOR_PIN: v.optional(v.string()),
  TIMECLOCK_SITE_URL: v.optional(v.string()),
  /** Venom Media site origin. Unset means Venom Media is disabled and its origin is rejected as a sign-in redirect. */
  MEDIA_SITE_URL: v.optional(v.string()),
  /** Venom Media video storage (IMPLEMENTATION.md 4, 6.7). Any value unset, or MEDIA_R2_CLOUD_URL not equal to this deployment's CONVEX_CLOUD_URL, means every R2 call refuses. */
  MEDIA_R2_ACCOUNT_ID: v.optional(v.string()),
  MEDIA_R2_BUCKET: v.optional(v.string()),
  MEDIA_R2_ACCESS_KEY_ID: v.optional(v.string()),
  MEDIA_R2_SECRET_ACCESS_KEY: v.optional(v.string()),
  MEDIA_R2_CLOUD_URL: v.optional(v.string()),
  /**
   * Venom Media team Shared Drive (IMPLEMENTATION.md 4, 6.2): read-only, its own service account. Unset means Drive is off: so does any value
   * unset or malformed, a scope that is not "test" or "team", and scope "team" while MEDIA_DRIVE_TEAM_CLOUD_URL is not this deployment's CONVEX_CLOUD_URL.
   */
  MEDIA_DRIVE_ID: v.optional(v.string()),
  MEDIA_DRIVE_SA_EMAIL: v.optional(v.string()),
  MEDIA_DRIVE_SA_KEY: v.optional(v.string()),
  MEDIA_DRIVE_TEST_FOLDER_ID: v.optional(v.string()),
  MEDIA_DRIVE_SCOPE: v.optional(v.string()),
  MEDIA_DRIVE_TEAM_CLOUD_URL: v.optional(v.string()),
  /**
   * Venom Media Meta accounts (IMPLEMENTATION.md 4, 5.1): the Facebook Page, the Instagram account, the system user's token and the app secret.
   * Any of the four unset or malformed means Meta is not set up. Publishing also needs MEDIA_PUBLISH_CLOUD_URL to equal this deployment's CONVEX_CLOUD_URL.
   */
  MEDIA_FB_PAGE_ID: v.optional(v.string()),
  MEDIA_IG_USER_ID: v.optional(v.string()),
  META_SYSTEM_USER_TOKEN: v.optional(v.string()),
  META_APP_SECRET: v.optional(v.string()),
  MEDIA_PUBLISH_CLOUD_URL: v.optional(v.string()),
  PARENT_INVITE_EMAIL_ENABLED: v.optional(v.string()),
  RESEND_API_KEY: v.optional(v.string()),
  PARENT_INVITE_EMAIL_FROM: v.optional(v.string()),
  PARENT_INVITE_EMAIL_REPLY_TO: v.optional(v.string()),
  PARENT_INVITE_APP_ORIGIN: v.optional(v.string()),
  // Optional: without it invite links fall back to random tokens (convex/lib/inviteToken.ts).
  INVITE_TOKEN_SECRET: v.optional(v.string()),
  ZEFFY_API_KEY: v.optional(v.string()),
  DEVELOPER_SIGN_IN_ENABLED: v.optional(v.string()),
  DEVELOPER_SIGN_IN_KEY: v.optional(v.string()),
  VAPID_PUBLIC_KEY: v.optional(v.string()),
  VAPID_PRIVATE_KEY: v.optional(v.string()),
  VAPID_SUBJECT: v.optional(v.string()),
  /** "true" turns assistant keys on for this deployment; anything else turns every key, key creation and approval off. */
  ASSISTANT_KEYS_ENABLED: v.optional(v.string()),
} });
app.use(rateLimiter);
app.use(aggregate, { name: "reportAggregates" });
export default app;
