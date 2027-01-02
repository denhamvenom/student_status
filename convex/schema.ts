import { authTables } from "@convex-dev/auth/server";
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { retentionTables } from "./retentionSchema";
import { notificationCategoryValidator } from "./lib/notificationCategories";
import { consentProfileV2Validator } from "./consentProfileV2Schema";
import { adminContactTopicValidator } from "./lib/adminContact";
import { answerValue, questionKind } from "./lib/eventSignupExtras";
import { sheetFileKind, sheetFolder } from "./lib/sheetKinds";
import {
  directoryCategoryValidator, driveIndexErrorCodeValidator, graphicAspectValidator, graphicLayerValidator, mediaAssetErrorCodeValidator, mediaAssetStateValidator, mediaFlagsValidator, mediaVariantTargetValidator, mediaMimeTypeValidator, mediaRoleValidator,
  mediaNoticeKindValidator, metaCodeValidator, socialStatusValidator, postDecisionValidator, postHeldReasonValidator, postItemValidator, postPlatformValidator, postSnapshotValidator, postStatusValidator, postTagValidator,
  postTargetKindValidator, postTargetStatusValidator, postTypeValidator, publishErrorValidator, uploadSessionStateValidator,
} from "./lib/mediaValidators";
import { assistantApprovalValidator, assistantJobFields, assistantRequestStatusValidator, assistantScopesValidator, assistantStoredModeValidator } from "./lib/assistantKeyValidators";

const role = v.union(v.literal("coach"), v.literal("mentor"), v.literal("parent"), v.literal("student"));
const category = v.union(v.literal("Boys"), v.literal("Girls"));
const permissionField = v.union(v.literal("general"), v.literal("emergencyName"), v.literal("emergencyPhone"), v.literal("allergies"), v.literal("medications"), v.literal("medicationChoices"));
const audienceKindValidator = v.union(v.literal("everyone"), v.literal("subteams"), v.literal("students"), v.literal("mentorsOnly"));
const locationTypeValidator = v.union(v.literal("inPerson"), v.literal("virtual"));
const eventTypeValidator = v.union(v.literal("Competition"), v.literal("Outreach"), v.literal("Team"), v.literal("Fundraiser"));
const signupModeValidator = v.union(v.literal("assigned"), v.literal("open"), v.literal("approval"));
const assignmentScopeValidator = v.union(v.literal("selected"), v.literal("travelTeam"), v.literal("wholeTeam"));
/** The event fields a series copies onto every occurrence (same validators as the events table). */
const seriesTemplateValidator = v.object({
  type: eventTypeValidator, destination: v.string(), travel: v.string(), transportEnabled: v.optional(v.boolean()), overnight: v.boolean(), roomingEnabled: v.boolean(),
  feeCents: v.number(), signupMode: signupModeValidator, assignmentScope: v.optional(assignmentScopeValidator), capacity: v.optional(v.number()),
  allowWithdrawal: v.boolean(), permissionRequired: v.boolean(), firstRequired: v.boolean(), mediaSupportRequested: v.optional(v.boolean()), isOutreach: v.optional(v.boolean()), onsite: v.optional(v.boolean()),
  shiftsEnabled: v.optional(v.boolean()), maxShiftsPerStudent: v.optional(v.number()), minShiftsPerStudent: v.optional(v.number()),
  audienceKind: v.optional(audienceKindValidator), audienceSubteams: v.optional(v.array(v.string())), mandatory: v.optional(v.boolean()), locationType: v.optional(locationTypeValidator),
});
const report = v.object({ state: v.union(v.literal("unknown"), v.literal("none"), v.literal("reported")), text: v.optional(v.string()) });

export default defineSchema({
  operatingRoles: defineTable({ sessionId: v.id("authSessions"), userId: v.id("appUsers"), role: v.union(v.literal("parent"), v.literal("mentor"), v.literal("travelLead")), accessRevision: v.number() }).index("by_sessionId", ["sessionId"]),
  zeffySettings: defineTable({ key: v.literal("team"), enabled: v.boolean(), actorId: v.id("appUsers"), updatedAt: v.number(), lastRunAt: v.optional(v.number()), lastSuccessfulAt: v.optional(v.number()), lastRunStatus: v.optional(v.union(v.literal("complete"), v.literal("failed"))), lastError: v.optional(v.string()), lastSummary: v.optional(v.object({ credited: v.number(), unchanged: v.number(), review: v.number() })), runningRunId: v.optional(v.id("zeffyRuns")) }).index("by_key", ["key"]),
  zeffyRuns: defineTable({ actorId: v.id("appUsers"), state: v.union(v.literal("running"), v.literal("complete"), v.literal("failed")), startedAt: v.number(), completedAt: v.optional(v.number()), credited: v.number(), unchanged: v.number(), review: v.number(), error: v.optional(v.string()) }).index("by_startedAt", ["startedAt"]),
  zeffyCampaignMappings: defineTable({ campaignId: v.string(), canonicalUrl: v.string(), studentId: v.id("students"), seasonId: v.id("seasons"), linkRevision: v.number(), firstSeenAt: v.number(), lastSeenAt: v.number() }).index("by_campaignId", ["campaignId"]).index("by_canonicalUrl", ["canonicalUrl"]).index("by_studentId_and_seasonId", ["studentId", "seasonId"]),
  zeffyPayments: defineTable({ paymentId: v.string(), campaignId: v.string(), studentId: v.id("students"), seasonId: v.id("seasons"), amountCents: v.number(), occurredAt: v.number(), ledgerEntryId: v.id("ledgerEntries"), postedAt: v.number() }).index("by_paymentId", ["paymentId"]).index("by_studentId_and_seasonId", ["studentId", "seasonId"]),
  /** Compact copy of what zeffyPayments holds (payment id, amount, page), split into fixed buckets so a sync reads a few documents instead of one per payment. Only a skip hint: applyPayment still refuses duplicates. A payment with an open payment review item is left out so the next check revisits it. */
  zeffyPaymentDigests: defineTable({ bucket: v.number(), entries: v.array(v.object({ paymentId: v.string(), amountCents: v.number(), campaignId: v.string() })) }).index("by_bucket", ["bucket"]),
  zeffyExceptions: defineTable({ key: v.string(), code: v.string(), message: v.string(), campaignId: v.optional(v.string()), paymentId: v.optional(v.string()), studentId: v.optional(v.id("students")), firstSeenAt: v.number(), lastSeenAt: v.number(), occurrences: v.number() }).index("by_key", ["key"]).index("by_lastSeenAt", ["lastSeenAt"]),
  bulkInviteCodeReservations: defineTable({ codeHash: v.string() }).index("by_codeHash", ["codeHash"]),
  bulkInviteConnectionRequests: defineTable({
    authUserId: v.id("users"), inviteId: v.id("bulkStudentInvites"), codeHash: v.string(),
    studentId: v.id("students"), seasonId: v.id("seasons"), googleName: v.string(), googleEmail: v.string(),
    status: v.union(v.literal("pending"), v.literal("approved"), v.literal("declined")),
    createdAt: v.number(), decidedAt: v.optional(v.number()), decidedBy: v.optional(v.id("appUsers")),
  }).index("by_authUserId", ["authUserId"])
    .index("by_authUserId_and_status", ["authUserId", "status"])
    .index("by_authUserId_and_inviteId_and_codeHash", ["authUserId", "inviteId", "codeHash"])
    .index("by_seasonId_and_status", ["seasonId", "status"]),
  ...authTables,
  ...retentionTables,
  historicalCorrectionSessions: defineTable({ seasonId: v.id("seasons"), actorId: v.id("appUsers"), reason: v.string(), openedAt: v.number(), expiresAt: v.number(), closedAt: v.optional(v.number()) }).index("by_actorId_and_seasonId", ["actorId", "seasonId"]),
  financialOperationJobs: defineTable({ requiredFinancialProjectionVersion: v.optional(v.literal(4)), ...assistantJobFields,
    historicalCorrectionSessionId: v.optional(v.id("historicalCorrectionSessions")), sourceEntryId: v.optional(v.id("ledgerEntries")), targetReceivedCents: v.optional(v.number()), originalReceivedCents: v.optional(v.number()),
    kind: v.union(v.literal("payout"), v.literal("transfer"), v.literal("withdrawal"), v.literal("chargeCorrection"), v.literal("paymentCorrection"), v.literal("teamTransfer")), studentId: v.id("students"),
    recipientStudentId: v.optional(v.id("students")), actorId: v.id("appUsers"), generation: v.number(), recipientGeneration: v.optional(v.number()),
    state: v.union(v.literal("running"), v.literal("failed"), v.literal("complete")), step: v.number(), amountCents: v.number(), committedCents: v.number(),
    idempotencyKey: v.string(), operationId: v.optional(v.id("financeOperations")), withdrawalRequestId: v.optional(v.id("withdrawalRequests")),
    eventId: v.optional(v.id("events")), decision: v.optional(v.union(v.literal("retain"), v.literal("full"), v.literal("partial"))),
    returnCents: v.optional(v.number()), cancelUnpaidMain: v.optional(v.boolean()), chargeCursor: v.union(v.string(), v.null()), reason: v.string(),
    method: v.optional(v.union(v.literal("cash"), v.literal("check"), v.literal("other"))), reference: v.optional(v.string()),
    feeBulkJobId: v.optional(v.id("feeBulkJobs")), occurredAt: v.optional(v.number()), updatedAt: v.number(), lastError: v.optional(v.string()),
    originalActorId: v.optional(v.id("appUsers")), operationHash: v.optional(v.string()), chargeId: v.optional(v.id("charges")), chargeRevisionId: v.optional(v.id("chargeRevisions")),
    correctionKind: v.optional(v.union(v.literal("adjustment"), v.literal("cancellation"))), targetEffectiveCents: v.optional(v.number()), originalEffectiveCents: v.optional(v.number()),
    originalAppliedCents: v.optional(v.number()), releaseRequiredCents: v.optional(v.number()), chargeBeforeJson: v.optional(v.string()), destination: v.optional(v.literal("team")),
  }).index("by_originalActorId_and_idempotencyKey", ["originalActorId", "idempotencyKey"]).index("by_chargeId_and_updatedAt", ["chargeId", "updatedAt"]).index("by_studentId_and_state", ["studentId", "state"]).index("by_idempotencyKey", ["idempotencyKey"]),
  financialWithdrawalCharges: defineTable({
    jobId: v.id("financialOperationJobs"), chargeId: v.id("charges"), refundCents: v.number(), returnedCents: v.number(),
    cancelUnpaidCents: v.number(), state: v.union(v.literal("pending"), v.literal("complete")),
  }).index("by_jobId", ["jobId"]),
  fundraisers: defineTable({
    seasonId: v.id("seasons"), name: v.string(), nameKey: v.string(), teamBps: v.number(), studentBps: v.number(),
    state: v.union(v.literal("draft"), v.literal("posting"), v.literal("posted"), v.literal("held"), v.literal("failed"), v.literal("closed")),
    revision: v.number(), createdBy: v.id("appUsers"), createdAt: v.number(), updatedAt: v.number(),
    postingJobId: v.optional(v.id("fundraiserPostingJobs")), creationIdempotencyKey: v.string(), creationHash: v.string(),
    // Running total of the fundraiser's active team money lines (cents); written in the same mutation as every line change.
    teamOnlyCents: v.optional(v.number()),
  }).index("by_seasonId_and_state", ["seasonId", "state"]).index("by_seasonId_and_nameKey", ["seasonId", "nameKey"])
    .index("by_seasonId_and_updatedAt", ["seasonId", "updatedAt"])
    .index("by_createdBy_and_creationIdempotencyKey", ["createdBy", "creationIdempotencyKey"]),
  // Team money: sponsor, mentor or other money that belongs to the team and never to a student. Removed lines stay as history.
  fundraiserTeamLines: defineTable({
    fundraiserId: v.id("fundraisers"), seasonId: v.id("seasons"), label: v.string(), amountCents: v.number(), note: v.optional(v.string()),
    reason: v.string(), recordedBy: v.id("appUsers"), recordedAt: v.number(), idempotencyKey: v.string(), viaAssistantKeyName: v.optional(v.string()),
    // The connection that added the line (never sent to a client): only that same connection may remove it. Lines added before this existed have none.
    viaAssistantKeyId: v.optional(v.id("assistantKeys")),
    removedAt: v.optional(v.number()), removedBy: v.optional(v.id("appUsers")), removeReason: v.optional(v.string()),
  }).index("by_fundraiserId", ["fundraiserId"]).index("by_seasonId", ["seasonId"]),
  fundraiserStudentTotals: defineTable({
    fundraiserId: v.id("fundraisers"), seasonId: v.id("seasons"), studentId: v.id("students"),
    grossCents: v.number(), teamCents: v.number(), travelCreditCents: v.number(), revision: v.number(),
    latestRevisionId: v.id("fundraiserAmountRevisions"), updatedAt: v.number(),
  }).index("by_fundraiserId_and_studentId", ["fundraiserId", "studentId"])
    .index("by_seasonId_and_studentId", ["seasonId", "studentId"]),
  fundraiserAmountRevisions: defineTable({
    fundraiserId: v.id("fundraisers"), seasonId: v.id("seasons"), studentId: v.id("students"),
    previousGrossCents: v.number(), grossCents: v.number(), previousTeamCents: v.number(), teamCents: v.number(),
    previousTravelCreditCents: v.number(), travelCreditCents: v.number(), teamBps: v.number(), studentBps: v.number(),
    recordedBy: v.id("appUsers"), recordedAt: v.number(), reason: v.string(),
    jobId: v.id("fundraiserPostingJobs"), rowId: v.id("fundraiserPostingRows"), awardSourceEntryId: v.optional(v.id("ledgerEntries")),
  }).index("by_fundraiserId_and_studentId", ["fundraiserId", "studentId"])
    .index("by_studentId_and_recordedAt", ["studentId", "recordedAt"]).index("by_jobId", ["jobId"]),
  fundraiserPostingJobs: defineTable({ requiredFinancialProjectionVersion: v.optional(v.literal(4)), ...assistantJobFields,
    fundraiserId: v.id("fundraisers"), actorId: v.id("appUsers"), originalActorId: v.id("appUsers"),
    state: v.union(v.literal("running"), v.literal("held"), v.literal("failed"), v.literal("complete")),
    cursor: v.union(v.string(), v.null()), processed: v.number(), committed: v.number(), held: v.number(),
    idempotencyKey: v.string(), operationHash: v.string(), reason: v.string(), createdAt: v.number(), updatedAt: v.number(),
    lastError: v.optional(v.string()),
  }).index("by_fundraiserId", ["fundraiserId"]).index("by_actorId_and_idempotencyKey", ["actorId", "idempotencyKey"])
    .index("by_originalActorId_and_idempotencyKey", ["originalActorId", "idempotencyKey"]),
  fundraiserPostingRows: defineTable({
    jobId: v.id("fundraiserPostingJobs"), studentId: v.id("students"), grossCents: v.number(),
    expectedRowRevision: v.number(), expectedFinancialRevision: v.number(),
    state: v.union(v.literal("pending"), v.literal("committed"), v.literal("held"), v.literal("failed")),
    revisionId: v.optional(v.id("fundraiserAmountRevisions")),
    pendingRevisionId: v.optional(v.id("fundraiserAmountRevisions")), reversedCents: v.optional(v.number()),
    holdCode: v.optional(v.union(v.literal("spentOrTransferred"), v.literal("financialStateChanged"), v.literal("projectionUnavailable"))),
    message: v.optional(v.string()),
  }).index("by_jobId", ["jobId"]).index("by_jobId_and_studentId", ["jobId", "studentId"]),
  financialAccounts: defineTable({ personalAppliedCents: v.optional(v.number()), fundraisingAppliedCents: v.optional(v.number()), allocationSourceVersion: v.optional(v.literal(1)),
    studentId: v.id("students"), seasonId: v.id("seasons"),
    state: v.union(v.literal("uninitialized"), v.literal("rebuilding"), v.literal("ready"), v.literal("failed"), v.literal("allocating"), v.literal("posting")),
    generation: v.number(), revision: v.number(),
    phase: v.union(v.literal("sources"), v.literal("movements"), v.literal("charges"), v.literal("raised"), v.literal("verify")),
    cursor: v.union(v.string(), v.null()), processed: v.number(), updatedAt: v.number(), lastError: v.optional(v.string()),
    chargedCents: v.number(), paidCents: v.number(), personalAvailableCents: v.number(), fundraisingAvailableCents: v.number(),
    travelShareCents: v.number(), transferredInCents: v.number(), knownRaisedCents: v.number(), unknownGrossSourceCount: v.number(),
    ledgerCount: v.number(), sourceCount: v.number(), chargeCount: v.number(), lastLedgerAt: v.union(v.number(), v.null()),
    lastFinancialChangeAt: v.optional(v.union(v.number(), v.null())),
    allocationJobId: v.optional(v.id("financialAllocationJobs")),
    operationJobId: v.optional(v.id("financialOperationJobs")),
    rebuildActorId: v.optional(v.id("appUsers")),
    fundraiserJobId: v.optional(v.id("fundraiserPostingJobs")), fundraiserRowId: v.optional(v.id("fundraiserPostingRows")),
  }).index("by_studentId", ["studentId"]).index("by_seasonId_and_state", ["seasonId", "state"]),
  financialSources: defineTable({
    studentId: v.id("students"), seasonId: v.id("seasons"), generation: v.number(), sourceEntryId: v.id("ledgerEntries"),
    kind: v.union(v.literal("payment"), v.literal("fundraiser")), rootOriginEntryId: v.id("ledgerEntries"),
    receivedCents: v.number(), availableCents: v.number(), appliedCents: v.optional(v.number()), revision: v.number(), status: v.union(v.literal("available"), v.literal("exhausted")),
    sourceCreatedAt: v.number(), createdAt: v.number(),
    fundraiserId: v.optional(v.id("fundraisers")), fundraiserRevisionId: v.optional(v.id("fundraiserAmountRevisions")),
  }).index("by_studentId_and_generation_and_sourceEntryId", ["studentId", "generation", "sourceEntryId"])
    .index("by_studentId_and_generation_and_kind_and_status", ["studentId", "generation", "kind", "status"])
    .index("by_studentId_and_generation_and_fundraiserId_and_status", ["studentId", "generation", "fundraiserId", "status"])
    .index("by_studentId_and_generation_and_sourceCreatedAt", ["studentId", "generation", "sourceCreatedAt"])
    .index("by_studentId_and_generation_and_status_and_sourceCreatedAt", ["studentId", "generation", "status", "sourceCreatedAt"])
    .index("by_studentId_and_generation", ["studentId", "generation"]),
  financialAllocations: defineTable({
    studentId: v.id("students"), generation: v.number(), chargeId: v.id("charges"), sourceEntryId: v.id("ledgerEntries"),
    sourceKind: v.union(v.literal("payment"), v.literal("fundraiser")), appliedCents: v.number(), revision: v.number(),
    status: v.union(v.literal("applied"), v.literal("returned")),
  }).index("by_studentId_and_generation_and_chargeId", ["studentId", "generation", "chargeId"])
    .index("by_studentId_and_generation_and_sourceEntryId", ["studentId", "generation", "sourceEntryId"])
    .index("by_studentId_and_generation_and_sourceEntryId_and_status", ["studentId", "generation", "sourceEntryId", "status"])
    .index("by_studentId_and_generation_and_chargeId_and_sourceEntryId", ["studentId", "generation", "chargeId", "sourceEntryId"])
    .index("by_studentId_and_generation_and_chargeId_and_status", ["studentId", "generation", "chargeId", "status"]),
  financialChargeAllocations: defineTable({ personalAppliedCents: v.optional(v.number()), fundraisingAppliedCents: v.optional(v.number()), allocationSourceVersion: v.optional(v.literal(1)),
    studentId: v.id("students"), generation: v.number(), chargeId: v.id("charges"), appliedCents: v.number(), verified: v.boolean(),
  }).index("by_studentId_and_generation_and_chargeId", ["studentId", "generation", "chargeId"])
    .index("by_studentId_and_generation_and_verified", ["studentId", "generation", "verified"]),
  financialAllocationJobs: defineTable({ requiredFinancialProjectionVersion: v.optional(v.literal(4)),
    studentId: v.id("students"), actorId: v.id("appUsers"), generation: v.number(),
    state: v.union(v.literal("running"), v.literal("failed"), v.literal("complete")), chargeCursor: v.union(v.string(), v.null()),
    step: v.number(), processed: v.number(), idempotencyPrefix: v.string(), excludedEventId: v.optional(v.id("events")),
    maintenanceOriginId: v.optional(v.union(v.id("feeBulkJobs"), v.id("feePriorityJobs"), v.id("financialOperationJobs"), v.id("fundraiserPostingJobs"), v.id("eventEnrollmentJobs"), v.id("seasonTransitionPlans"))), updatedAt: v.number(), lastError: v.optional(v.string()),
  }).index("by_studentId_and_state", ["studentId", "state"]),
  appUsers: defineTable({ parentStaffAccess: v.optional(v.union(v.literal("mentor"), v.literal("travelLead"))), staffSetupCompletedAt: v.optional(v.number()), staffSetupDismissedAt: v.optional(v.number()), profileRevision: v.optional(v.number()), authUserId: v.id("users"), email: v.string(), name: v.string(), role, travelLead: v.boolean(), financialEdit: v.boolean(), healthExport: v.optional(v.boolean()), phone: v.optional(v.string()), shirtSize: v.optional(v.string()), emergencyName: v.optional(v.string()), emergencyRelationship: v.optional(v.string()), emergencyPhone: v.optional(v.string()), archivedAt: v.optional(v.number()), accessRevision: v.optional(v.number()), active: v.boolean(), theme: v.optional(v.union(v.literal("light"), v.literal("dark"), v.literal("system"))), subteams: v.optional(v.array(v.string())) })
    .index("by_authUserId", ["authUserId"]).index("by_email", ["email"]).index("by_role", ["role"]).index("by_active_and_archivedAt", ["active", "archivedAt"]).index("by_parentStaffAccess", ["parentStaffAccess"]),
  adultInviteBatches: defineTable({ createdBy: v.id("appUsers"), createdAt: v.number(), idempotencyKey: v.string(), requestHash: v.string(), createdCount: v.number(), skippedCount: v.number(), rows: v.array(v.object({ email: v.string(), outcome: v.union(v.literal("created"), v.literal("skipped")), reason: v.optional(v.string()), invitationId: v.optional(v.id("adultInvitations")) })) }).index("by_createdBy_and_idempotencyKey", ["createdBy", "idempotencyKey"]),
  adultInvitations: defineTable({ tokenNonce: v.optional(v.string()), name: v.optional(v.string()), emailStatus: v.optional(v.union(v.literal("queued"), v.literal("sent"), v.literal("failed"), v.literal("not_sent"))), emailError: v.optional(v.string()), emailAttempt: v.optional(v.number()), emailQueuedAt: v.optional(v.number()), emailSentAt: v.optional(v.number()), email: v.string(), role: v.union(v.literal("coach"), v.literal("mentor")), travelLead: v.boolean(), financialEdit: v.boolean(), healthExport: v.boolean(), tokenHash: v.string(), status: v.union(v.literal("pending"), v.literal("accepted"), v.literal("revoked"), v.literal("replaced")), createdBy: v.id("appUsers"), createdAt: v.number(), expiresAt: v.number(), acceptedBy: v.optional(v.id("appUsers")), acceptedAt: v.optional(v.number()) }).index("by_email_and_createdAt", ["email", "createdAt"]).index("by_tokenHash", ["tokenHash"]).index("by_email_and_status", ["email", "status"]),
  adminContactRequests: defineTable({ requestedBy: v.id("appUsers"), requesterName: v.optional(v.string()), requesterEmail: v.optional(v.string()), topic: adminContactTopicValidator, details: v.optional(v.string()), createdAt: v.number(), emailStatus: v.union(v.literal("queued"), v.literal("sent"), v.literal("notSent"), v.literal("failed")), emailAttempt: v.optional(v.number()), emailSentAt: v.optional(v.number()) }).index("by_requestedBy_and_createdAt", ["requestedBy", "createdAt"]),
  profileCorrectionRequests: defineTable({ seasonId: v.optional(v.id("seasons")), studentId: v.id("students"), field: v.union(v.literal("roomCategory"), v.literal("legalName"), v.literal("account")), requestedBy: v.id("appUsers"), requestedAt: v.number(), note: v.string(), status: v.union(v.literal("pending"), v.literal("approved"), v.literal("denied")), decidedBy: v.optional(v.id("appUsers")), decidedAt: v.optional(v.number()), reason: v.optional(v.string()) }).index("by_studentId", ["studentId"]).index("by_status", ["status"]).index("by_seasonId_and_status", ["seasonId", "status"]).index("by_studentId_and_field_and_status", ["studentId", "field", "status"]),
  seasons: defineTable({ name: v.string(), year: v.number(), status: v.union(v.literal("active"), v.literal("archived"), v.literal("draft")), startsAt: v.number(), endsAt: v.optional(v.number()), permissionVersion: v.string(), activePermissionVersionId: v.optional(v.id("permissionVersions")), permissionSigningPaused: v.optional(v.boolean()), permissionSigningChangedBy: v.optional(v.id("appUsers")), permissionSigningChangedAt: v.optional(v.number()), createdBy: v.id("appUsers"), buildHoursTarget: v.optional(v.number()) })
    .index("by_status", ["status"]).index("by_year", ["year"]).index("by_name", ["name"]),
  setupDrafts: defineTable({studentId: v.id("students"), seasonId: v.id("seasons"), grade: v.optional(v.string()), dateOfBirth: v.optional(v.string()), guardian: v.optional(v.object({name:v.string(),relationship:v.string(),phone:v.string(),email:v.string()})), emergency: v.optional(v.object({name:v.string(),relationship:v.string(),phone:v.string()})), allergies: v.optional(consentProfileV2Validator.fields.allergies), prescriptions: v.optional(consentProfileV2Validator.fields.prescriptions), insurance: v.optional(consentProfileV2Validator.fields.insurance), physician: v.optional(consentProfileV2Validator.fields.physician), updatedBy: v.id("appUsers"), updatedAt: v.number()}).index("by_studentId", ["studentId"]),
  firstInvitationSettings: defineTable({seasonId:v.id("seasons"),url:v.string(),qrStorageId:v.optional(v.id("_storage")),revision:v.number(),updatedBy:v.id("appUsers"),updatedAt:v.number()}).index("by_seasonId",["seasonId"]),
  firstRegistrationStates: defineTable({studentId:v.id("students"),seasonId:v.id("seasons"),status:v.union(v.literal("awaitingVerification"),v.literal("verified"),v.literal("needsCompletion")),revision:v.number(),reportedBy:v.optional(v.id("appUsers")),reportedAt:v.optional(v.number()),verifiedBy:v.optional(v.id("appUsers")),verifiedAt:v.optional(v.number()),teamAccepted:v.boolean(),consentRelease:v.boolean(),reopenedBy:v.optional(v.id("appUsers")),reopenedAt:v.optional(v.number()),reopenReason:v.optional(v.string())}).index("by_studentId",["studentId"]),
  seasonTransitionPlans: defineTable({
    sourceSeasonId: v.id("seasons"), targetName: v.string(), targetCompetitionYear: v.number(),
    targetStartDate: v.string(), targetEndDate: v.string(),
    state: v.union(v.literal("draft"), v.literal("reviewing"), v.literal("draining"), v.literal("applying"), v.literal("verifying"), v.literal("failed"), v.literal("complete"), v.literal("cancelled")),
    open: v.boolean(), revision: v.number(), createdBy: v.id("appUsers"), updatedBy: v.id("appUsers"),
    createdAt: v.number(), updatedAt: v.number(), idempotencyKey: v.string(), requestHash: v.string(),
    confirmedAt: v.optional(v.number()), stage: v.optional(v.string()), cursor: v.optional(v.union(v.string(), v.null())), subjectStudentId: v.optional(v.id("students")), subjectCursor: v.optional(v.union(v.string(), v.null())), processed: v.optional(v.number()), copyPermissionWording: v.optional(v.boolean()), resetReviewed: v.optional(v.boolean()), confirmationName: v.optional(v.string()), targetSeasonId: v.optional(v.id("seasons")), lastError: v.optional(v.string()),
  }).index("by_sourceSeasonId_and_open", ["sourceSeasonId", "open"])
    .index("by_createdBy_and_idempotencyKey", ["createdBy", "idempotencyKey"]),
  seasonTransitionRosterDecisions: defineTable({
    planId: v.id("seasonTransitionPlans"), sourceStudentId: v.id("students"), choice: v.union(v.literal("return"), v.literal("depart")),
    targetStudentId: v.optional(v.id("students")), appliedAt: v.optional(v.number()), studentFingerprint: v.string(), revision: v.number(), decidedBy: v.id("appUsers"), decidedAt: v.number(),
  }).index("by_planId_and_sourceStudentId", ["planId", "sourceStudentId"])
    .index("by_planId_and_choice", ["planId", "choice"]),
  seasonTransitionStudentReviews: defineTable({
    planId: v.id("seasonTransitionPlans"), sourceStudentId: v.id("students"), rosterRevision: v.number(),
    studentFingerprint: v.string(), accountFingerprint: v.string(),
    copyGuardianContact: v.boolean(), copySubteam: v.boolean(), copyParentLinks: v.boolean(),
    accountAction: v.union(v.literal("keepActive"), v.literal("archive")), reason: v.string(),
    revision: v.number(), reviewedBy: v.id("appUsers"), reviewedAt: v.number(),
  }).index("by_planId_and_sourceStudentId", ["planId", "sourceStudentId"]),
  seasonTransitionChargeDecisions: defineTable({
    planId: v.id("seasonTransitionPlans"), sourceStudentId: v.id("students"), chargeId: v.id("charges"),
    appliedAt: v.optional(v.number()), outgoingEntryId: v.optional(v.id("ledgerEntries")), incomingEntryId: v.optional(v.id("ledgerEntries")), targetChargeId: v.optional(v.id("charges")), choice: v.union(v.literal("carry"), v.literal("writeOff")), outstandingCents: v.number(),
    chargeRevision: v.number(), financialGeneration: v.number(), financialRevision: v.number(),
    reason: v.string(), revision: v.number(), decidedBy: v.id("appUsers"), decidedAt: v.number(),
  }).index("by_planId_and_chargeId", ["planId", "chargeId"])
    .index("by_planId_and_sourceStudentId", ["planId", "sourceStudentId"]),
  seasonTransitionSourceDecisions: defineTable({
    planId: v.id("seasonTransitionPlans"), sourceStudentId: v.id("students"), sourceEntryId: v.id("ledgerEntries"),
    appliedAt: v.optional(v.number()), outgoingEntryId: v.optional(v.id("ledgerEntries")), incomingEntryId: v.optional(v.id("ledgerEntries")), kind: v.union(v.literal("payment"), v.literal("fundraiser")),
    choice: v.union(v.literal("carry"), v.literal("hold"), v.literal("team")), amountCents: v.number(),
    sourceRevision: v.number(), financialGeneration: v.number(), financialRevision: v.number(),
    reason: v.string(), revision: v.number(), decidedBy: v.id("appUsers"), decidedAt: v.number(),
  }).index("by_planId_and_sourceEntryId", ["planId", "sourceEntryId"])
    .index("by_planId_and_sourceStudentId", ["planId", "sourceStudentId"]),
  students: defineTable({ fundraiserUrl: v.optional(v.string()), fundraiserLinkRevision: v.optional(v.number()), fundraiserLinkKey: v.optional(v.string()), seasonId: v.id("seasons"), userId: v.optional(v.id("appUsers")), profileCompletedAt: v.optional(v.number()), profileRevision: v.optional(v.number()), consentProfileV2: v.optional(consentProfileV2Validator), consentProfileV2CompletedAt: v.optional(v.number()), consentProfileV2ConfirmedBy: v.optional(v.id("appUsers")), guardianName: v.optional(v.string()), guardianRelationship: v.optional(v.string()), guardianPhone: v.optional(v.string()), guardianEmail: v.optional(v.string()), archivedAt: v.optional(v.number()), legalName: v.string(), preferredName: v.string(), firstName: v.optional(v.string()), lastName: v.optional(v.string()), structuredNameReviewed: v.optional(v.boolean()), email: v.string(), subteam: v.string(), active: v.boolean(), travelTeam: v.boolean(), shirtSize: v.optional(v.string()), roomCategory: v.optional(category), roomCategoryLocked: v.boolean(), emergencyName: v.optional(v.string()), emergencyRelationship: v.optional(v.string()), emergencyPhone: v.optional(v.string()), allergies: report, medications: report, otcAuthorization: v.optional(v.union(v.literal("yes"), v.literal("contact"), v.literal("no"))), secondarySubteam: v.optional(v.string()), leadership: v.optional(v.boolean()) })
    .index("by_seasonId_and_active", ["seasonId", "active"]).index("by_seasonId_and_active_and_userId", ["seasonId", "active", "userId"]).index("by_seasonId", ["seasonId"]).index("by_userId", ["userId"]).index("by_seasonId_and_userId", ["seasonId", "userId"]).index("by_seasonId_and_email", ["seasonId", "email"]).index("by_active_and_archivedAt", ["active", "archivedAt"]).index("by_fundraiserLinkKey_and_fundraiserUrl", ["fundraiserLinkKey", "fundraiserUrl"]),
  bulkInviteBatches: defineTable({ seasonId: v.id("seasons"), createdBy: v.id("appUsers"), createdAt: v.number(), expiresAt: v.optional(v.number()), idempotencyKey: v.string(), requestHash: v.string(), inviteCount: v.number(), pendingCount: v.number(), connectedCount: v.number(), createdCount: v.number(), linkedCount: v.number(), skippedCount: v.number() })
    .index("by_createdBy_and_idempotencyKey", ["createdBy", "idempotencyKey"]).index("by_seasonId_and_createdAt", ["seasonId", "createdAt"]),
  bulkStudentInvites: defineTable({ batchId: v.id("bulkInviteBatches"), seasonId: v.id("seasons"), studentId: v.id("students"), code: v.string(), codeHash: v.string(), status: v.union(v.literal("pending"), v.literal("redeemed"), v.literal("revoked"), v.literal("replaced")), createdBy: v.id("appUsers"), createdAt: v.number(), expiresAt: v.optional(v.number()), redeemedBy: v.optional(v.id("appUsers")), redeemedAt: v.optional(v.number()) })
    .index("by_batchId", ["batchId"]).index("by_codeHash", ["codeHash"]).index("by_studentId_and_status", ["studentId", "status"]),
  familyLinks: defineTable({ parentUserId: v.id("appUsers"), studentId: v.id("students"), seasonId: v.optional(v.id("seasons")), active: v.boolean(), createdBy: v.id("appUsers"), revokedAt: v.optional(v.number()), revokedBy: v.optional(v.id("appUsers")) })
    .index("by_parentUserId", ["parentUserId"]).index("by_studentId", ["studentId"]).index("by_parentUserId_and_studentId", ["parentUserId", "studentId"])
    .index("by_parentUserId_and_seasonId_and_active", ["parentUserId", "seasonId", "active"]),
  familyLinkSeasonBackfill: defineTable({
    key: v.literal("team"), state: v.union(v.literal("pending"), v.literal("running"), v.literal("failed"), v.literal("complete")),
    phase: v.union(v.literal("backfill"), v.literal("verify")), cursor: v.union(v.string(), v.null()),
    scanned: v.number(), unresolved: v.number(), generation: v.number(), startedBy: v.id("appUsers"),
    updatedAt: v.number(), lastError: v.optional(v.string()),
  }).index("by_key", ["key"]),
  financeExportJobs: defineTable({
    createdBy: v.id("appUsers"), seasonId: v.id("seasons"), scope: v.union(v.literal("allActive"), v.literal("selected")),
    state: v.union(v.literal("preparing"), v.literal("ready"), v.literal("failed"), v.literal("expired")),
    createdAt: v.number(), expiresAt: v.number(), completedAt: v.optional(v.number()), cursor: v.union(v.string(), v.null()),
    memberCount: v.number(), scopeHash: v.string(), idempotencyKey: v.string(), requestHash: v.string(), lastError: v.optional(v.string()),
  }).index("by_createdBy_and_idempotencyKey", ["createdBy", "idempotencyKey"]),
  financeExportMembers: defineTable({
    jobId: v.id("financeExportJobs"), studentId: v.id("students"), generation: v.optional(v.number()),
    financialRevision: v.optional(v.number()), chargeCount: v.optional(v.number()), collectedAt: v.optional(v.number()),
  }).index("by_jobId", ["jobId"]).index("by_jobId_and_studentId", ["jobId", "studentId"]),
  parentInvitationSettings: defineTable({ key: v.literal("team"), enabled: v.boolean(), updatedBy: v.id("appUsers"), updatedAt: v.number() })
    .index("by_key", ["key"]),
  parentInvitations: defineTable({ studentId: v.id("students"), parentEmail: v.string(), tokenHash: v.string(), tokenNonce: v.optional(v.string()), loginVersion: v.optional(v.literal(1)), loginExpiresAt: v.optional(v.number()), loginUsedAt: v.optional(v.number()), status: v.union(v.literal("pending"), v.literal("accepted"), v.literal("revoked"), v.literal("replaced")), emailStatus: v.optional(v.union(v.literal("not_sent"), v.literal("queued"), v.literal("sent"), v.literal("failed"))), emailError: v.optional(v.string()), emailSentAt: v.optional(v.number()), emailAttempt: v.optional(v.number()), createdBy: v.id("appUsers"), createdAt: v.number(), expiresAt: v.number(), acceptedBy: v.optional(v.id("appUsers")), acceptedAt: v.optional(v.number()), relationship: v.optional(v.string()), attestationVersion: v.optional(v.string()), attestationText: v.optional(v.string()), attestedAt: v.optional(v.number()) })
    .index("by_tokenHash", ["tokenHash"]).index("by_studentId", ["studentId"]).index("by_studentId_and_status", ["studentId", "status"]).index("by_studentId_and_parentEmail", ["studentId", "parentEmail"]).index("by_studentId_and_parentEmail_and_status", ["studentId", "parentEmail", "status"]).index("by_parentEmail_and_status", ["parentEmail", "status"]),
  adultEmailIdentities: defineTable({ authUserId: v.id("users"), email: v.string(), createdAt: v.number() }).index("by_authUserId", ["authUserId"]),
  parentEmailIdentities: defineTable({ authUserId: v.id("users"), email: v.string(), createdAt: v.number() }).index("by_authUserId", ["authUserId"]).index("by_email", ["email"]),
  parentEmailCodes: defineTable({ email: v.string(), codeHash: v.string(), nonce: v.string(), inviteId: v.optional(v.id("parentInvitations")), adultInviteId: v.optional(v.id("adultInvitations")), expiresAt: v.number(), attempts: v.number(), usedAt: v.optional(v.number()), createdAt: v.number() }).index("by_email_and_createdAt", ["email", "createdAt"]),
  joinRequests: defineTable({ authUserId: v.id("users"), email: v.string(), firstName: v.string(), lastName: v.string(), seasonId: v.id("seasons"), status: v.union(v.literal("pending"), v.literal("approved"), v.literal("declined")), createdAt: v.number(), decidedAt: v.optional(v.number()), decidedBy: v.optional(v.id("appUsers")) })
    .index("by_authUserId", ["authUserId"]).index("by_status", ["status"]),
  joinCodes: defineTable({ seasonId: v.id("seasons"), code: v.string(), expiresAt: v.number(), revoked: v.boolean(), createdBy: v.id("appUsers") })
    .index("by_code", ["code"]).index("by_seasonId", ["seasonId"]),
  joinAttempts: defineTable({ authUserId: v.id("users"), failed: v.number(), lockedUntil: v.number() })
    .index("by_authUserId", ["authUserId"]),
events: defineTable({ seasonId: v.id("seasons"), name: v.string(), type: v.union(v.literal("Competition"), v.literal("Outreach"), v.literal("Team"), v.literal("Fundraiser")), startsAt: v.number(), endsAt: v.number(), destination: v.string(), travel: v.string(), transportEnabled: v.optional(v.boolean()), busSeats: v.optional(v.number()), additionalAdults: v.optional(v.number()), trailerRequired: v.optional(v.boolean()), overnight: v.boolean(), roomingEnabled: v.boolean(), roomDeadline: v.optional(v.number()), feeCents: v.number(), signupMode: v.union(v.literal("assigned"), v.literal("open"), v.literal("approval")), assignmentScope: v.optional(v.union(v.literal("selected"), v.literal("travelTeam"), v.literal("wholeTeam"))), wholeTeamParticipantCount: v.optional(v.number()), enrollmentState: v.optional(v.union(v.literal("running"), v.literal("failed"), v.literal("complete"), v.literal("cancelled"))), enrollmentJobId: v.optional(v.id("eventEnrollmentJobs")), capacity: v.optional(v.number()), signupClosesAt: v.optional(v.number()), allowWithdrawal: v.boolean(), permissionRequired: v.boolean(), firstRequired: v.boolean(), archived: v.boolean(), mediaSupportRequested: v.optional(v.boolean()), isOutreach: v.optional(v.boolean()), onsite: v.optional(v.boolean()), cancelled: v.optional(v.boolean()), calendarEventId: v.optional(v.string()), calendarChoice: v.optional(v.union(v.literal("create"), v.literal("link"))), calendarSyncState: v.optional(v.union(v.literal("pending"), v.literal("synced"), v.literal("failed"), v.literal("conflict"))), calendarSyncError: v.optional(v.string()), calendarEtag: v.optional(v.string()), calendarRevision: v.optional(v.number()), calendarActorId: v.optional(v.id("appUsers")), calendarAllDayStartDate: v.optional(v.string()), calendarAllDayEndDate: v.optional(v.string()), calendarRecurring: v.optional(v.boolean()), calendarReconcileOnRetry: v.optional(v.boolean()), calendarProviderUpdatedAt: v.optional(v.number()), calendarLinkReplaceable: v.optional(v.boolean()), calendarCreatedByMentor: v.optional(v.boolean()), shiftsEnabled: v.optional(v.boolean()), maxShiftsPerStudent: v.optional(v.number()), minShiftsPerStudent: v.optional(v.number()), audienceKind: v.optional(audienceKindValidator), audienceSubteams: v.optional(v.array(v.string())), mandatory: v.optional(v.boolean()), locationType: v.optional(locationTypeValidator), seriesId: v.optional(v.id("eventSeries")), seriesOccurrenceKey: v.optional(v.string()), seriesDetached: v.optional(v.boolean()), createdBy: v.optional(v.id("appUsers")), countsRequired: v.optional(v.boolean()),
    // Made by starting an unscheduled meeting on VenomTime (lib/createEventCore.ts createTabletEvent). Never set for any other event.
    importedFrom: v.optional(v.literal("tablet")) })
    .index("by_archived_and_endsAt", ["archived", "endsAt"]).index("by_seasonId_and_archived_and_endsAt", ["seasonId", "archived", "endsAt"]).index("by_seasonId_and_archived_and_startsAt", ["seasonId", "archived", "startsAt"]).index("by_seasonId_and_archived_and_seriesId_and_startsAt", ["seasonId", "archived", "seriesId", "startsAt"]).index("by_seasonId_and_enrollmentState", ["seasonId", "enrollmentState"]).index("by_seasonId_and_startsAt", ["seasonId", "startsAt"]).index("by_seasonId_and_assignmentScope", ["seasonId", "assignmentScope"]).index("by_seasonId_and_assignmentScope_and_archived_and_startsAt", ["seasonId", "assignmentScope", "archived", "startsAt"]).index("by_calendarEventId", ["calendarEventId"]).index("by_seriesId_and_seriesOccurrenceKey", ["seriesId", "seriesOccurrenceKey"]).index("by_seasonId_and_audienceKind_and_archived_and_startsAt", ["seasonId", "audienceKind", "archived", "startsAt"]).index("by_seasonId_audienceKind_signupMode_archived_startsAt", ["seasonId", "audienceKind", "signupMode", "archived", "startsAt"]).index("by_createdBy_and_endsAt", ["createdBy", "endsAt"]).index("by_seasonId_and_calendarSyncState_and_archived_and_startsAt", ["seasonId", "calendarSyncState", "archived", "startsAt"])
    .index("by_seasonId_and_archived_and_signupClosesAt", ["seasonId", "archived", "signupClosesAt"]).index("by_seasonId_and_archived_and_roomDeadline", ["seasonId", "archived", "roomDeadline"]),
  eventSeries: defineTable({
    seasonId: v.id("seasons"), createdBy: v.id("appUsers"), createdAt: v.number(), name: v.string(),
    status: v.union(v.literal("active"), v.literal("ended"), v.literal("cancelled"), v.literal("needsReview"), v.literal("conflict")),
    origin: v.union(v.literal("created"), v.literal("adopted")), template: seriesTemplateValidator,
    localStartTime: v.string(), durationMinutes: v.number(), weekdays: v.array(v.number()), intervalWeeks: v.number(), startDate: v.string(),
    untilDate: v.optional(v.string()), count: v.optional(v.number()), timeZone: v.string(), generatedThrough: v.optional(v.number()),
    predecessorSeriesId: v.optional(v.id("eventSeries")), templateRevision: v.number(), mentorInviteIds: v.optional(v.array(v.id("appUsers"))),
    // Listed students for a specific-students audience, and Mentors invited because of the audience subteams (copied to each occurrence).
    audienceStudentIds: v.optional(v.array(v.id("students"))), subteamMentorInviteIds: v.optional(v.array(v.id("appUsers"))),
    calendarMasterId: v.optional(v.string()), calendarEtag: v.optional(v.string()), calendarRecurrence: v.optional(v.array(v.string())),
    calendarSyncState: v.optional(v.union(v.literal("pending"), v.literal("synced"), v.literal("failed"), v.literal("conflict"))), calendarError: v.optional(v.string()),
    calendarRevision: v.optional(v.number()), calendarProviderUpdatedAt: v.optional(v.number()),
    /** A Coach's Required choice for its meetings (lib/requiredChoice.ts), in date order: each covers meetings from fromKey ("" = the first). */
    requiredChoices: v.optional(v.array(v.object({ fromKey: v.string(), required: v.boolean() }))),
  }).index("by_seasonId_and_status", ["seasonId", "status"]).index("by_status_and_generatedThrough", ["status", "generatedThrough"]).index("by_calendarMasterId", ["calendarMasterId"]).index("by_createdBy_and_status", ["createdBy", "status"]),
  /** One Coach change of Required for several meetings (requiredMeetings.ts). `pending`: the meetings still to do. */
  requiredChoiceJobs: defineTable({
    ...assistantJobFields, groupKey: v.string(), seasonId: v.id("seasons"), actorId: v.id("appUsers"), required: v.boolean(), scope: v.union(v.literal("thisAndLater"), v.literal("series")),
    state: v.union(v.literal("running"), v.literal("failed"), v.literal("complete")), pending: v.array(v.id("events")), total: v.number(), changed: v.number(), skipped: v.number(),
    lastError: v.optional(v.string()), startedAt: v.number(), updatedAt: v.number(),
  }).index("by_seasonId_and_state", ["seasonId", "state"]).index("by_groupKey_and_state", ["groupKey", "state"]),
  eventSeriesCalendarClaims: defineTable({ calendarMasterId: v.string(), seriesId: v.id("eventSeries") }).index("by_calendarMasterId", ["calendarMasterId"]).index("by_seriesId", ["seriesId"]),
  // Mentor sign-up answers (canDriveStudents when the event has travel, needsHotelRoom when it is overnight) and, for a series
  // meeting, the series sign-up that put the Mentor on it (seriesSignupId).
  eventMentorInvites: defineTable({ eventId: v.id("events"), mentorUserId: v.id("appUsers"), source: v.union(v.literal("individual"), v.literal("subteam"), v.literal("self")), status: v.union(v.literal("invited"), v.literal("accepted"), v.literal("declined")), invitedBy: v.id("appUsers"), createdAt: v.number(), respondedAt: v.optional(v.number()), canDriveStudents: v.optional(v.boolean()), needsHotelRoom: v.optional(v.boolean()), answeredAt: v.optional(v.number()), seriesSignupId: v.optional(v.id("mentorSeriesSignups")),
    // The event's endsAt, copied here so Mentor Home reads only invites for events that have not ended (efficiency P2-2). Kept in step by
    // eventArchive.scheduleEventArchive (every writer of an event's end calls it); rows from before it existed have none.
    eventEndsAt: v.optional(v.number()) })
    .index("by_eventId", ["eventId"]).index("by_eventId_and_mentorUserId", ["eventId", "mentorUserId"]).index("by_mentorUserId_and_status", ["mentorUserId", "status"])
    .index("by_mentorUserId_and_status_and_eventEndsAt", ["mentorUserId", "status", "eventEndsAt"])
    // Finds rows with no value yet (eventEndsAt undefined sorts first): eventArchive.sweep probes it, stampInviteEnds fills them in.
    .index("by_eventEndsAt", ["eventEndsAt"]),
  // One Mentor's sign-up for a repeating series: every meeting ("all"), just the chosen ones ("one"), or the next `count`
  // meetings ("next"). coveredKeys: occurrence keys a one/next sign-up covers; skippedKeys: meetings the Mentor skipped.
  mentorSeriesSignups: defineTable({
    seriesId: v.id("eventSeries"), mentorUserId: v.id("appUsers"), status: v.union(v.literal("active"), v.literal("left")),
    scope: v.union(v.literal("all"), v.literal("one"), v.literal("next")), count: v.optional(v.number()), coveredKeys: v.array(v.string()), skippedKeys: v.array(v.string()),
    canDriveStudents: v.optional(v.boolean()), needsHotelRoom: v.optional(v.boolean()), createdAt: v.number(), updatedAt: v.number(),
  }).index("by_seriesId_and_status", ["seriesId", "status"]).index("by_mentorUserId_and_status", ["mentorUserId", "status"]).index("by_seriesId_and_mentorUserId", ["seriesId", "mentorUserId"]),
  eventAudienceStudents: defineTable({ eventId: v.id("events"), studentId: v.id("students") }).index("by_eventId", ["eventId"]).index("by_eventId_and_studentId", ["eventId", "studentId"]),
  // Signup questions and shifts. A question with answers is archived instead of deleted; waitlisted signups hold no shift places.
  eventQuestions: defineTable({ eventId: v.id("events"), order: v.number(), kind: questionKind, prompt: v.string(), options: v.optional(v.array(v.string())), required: v.boolean(), archived: v.optional(v.boolean()) })
    .index("by_eventId_and_order", ["eventId", "order"]),
  eventQuestionAnswers: defineTable({ eventId: v.id("events"), studentId: v.id("students"), questionId: v.id("eventQuestions"), value: answerValue, answeredBy: v.id("appUsers"), updatedAt: v.number() })
    .index("by_eventId_and_studentId", ["eventId", "studentId"]).index("by_questionId", ["questionId"]).index("by_eventId_and_studentId_and_questionId", ["eventId", "studentId", "questionId"]),
  eventShifts: defineTable({ eventId: v.id("events"), label: v.optional(v.string()), startsAt: v.number(), endsAt: v.number(), capacity: v.optional(v.number()), archived: v.optional(v.boolean()) })
    .index("by_eventId_and_startsAt", ["eventId", "startsAt"]),
  shiftSignups: defineTable({ eventId: v.id("events"), shiftId: v.id("eventShifts"), studentId: v.id("students"), createdAt: v.number() })
    .index("by_shiftId", ["shiftId"]).index("by_eventId_and_studentId", ["eventId", "studentId"]).index("by_shiftId_and_studentId", ["shiftId", "studentId"]),
  // Parent volunteering. A job is a Volunteer list (standalone) or a job on an event; each job has dated slots with a number of
  // spots; a signup is one Parent in one slot. Separate from eventShifts/shiftSignups, which are student requirements.
  volunteerJobs: defineTable({
    seasonId: v.id("seasons"), kind: v.union(v.literal("list"), v.literal("eventJob")), eventId: v.optional(v.id("events")),
    title: v.string(), note: v.optional(v.string()), place: v.optional(v.string()),
    /** Spots (families or people) per slot. */
    capacity: v.number(),
    /** Lists only: how the slots were made, kept so the screen can describe the list. */
    repeat: v.optional(v.union(v.literal("weekly"), v.literal("chosenDays"))), weekdays: v.optional(v.array(v.number())),
    startDate: v.optional(v.string()), endDate: v.optional(v.string()), startTime: v.optional(v.string()), endTime: v.optional(v.string()),
    createdBy: v.id("appUsers"), createdAt: v.number(), updatedAt: v.optional(v.number()), removedAt: v.optional(v.number()), removedBy: v.optional(v.id("appUsers")),
  }).index("by_seasonId_and_kind_and_removedAt", ["seasonId", "kind", "removedAt"]).index("by_eventId_and_removedAt", ["eventId", "removedAt"]),
  volunteerSlots: defineTable({
    jobId: v.id("volunteerJobs"), seasonId: v.id("seasons"), eventId: v.optional(v.id("events")),
    /** "week" and "day" belong to lists, "time" and "event" to event jobs. An "event" slot has no times of its own: it follows the event's start and end, read when needed. */
    kind: v.union(v.literal("week"), v.literal("day"), v.literal("time"), v.literal("event")),
    startsAt: v.optional(v.number()), endsAt: v.optional(v.number()), allDay: v.boolean(),
    capacity: v.number(),
    /** Number of signups, kept in step by lib/volunteerData.ts so counts never scan signups. */
    filled: v.number(),
    removedAt: v.optional(v.number()), removedBy: v.optional(v.id("appUsers")),
  }).index("by_jobId_and_removedAt", ["jobId", "removedAt"]).index("by_removedAt_and_startsAt", ["removedAt", "startsAt"])
    // Slots with times of their own that have not ended, without reading past ones (efficiency P2-3). "event" slots have no endsAt: they follow their event.
    .index("by_seasonId_and_removedAt_and_endsAt", ["seasonId", "removedAt", "endsAt"]),
  volunteerSignups: defineTable({
    slotId: v.id("volunteerSlots"), jobId: v.id("volunteerJobs"), userId: v.id("appUsers"), createdAt: v.number(),
    /** Set when a Coach or Travel Lead added this Parent by hand. */
    addedBy: v.optional(v.id("appUsers")), reminderSentAt: v.optional(v.number()),
  }).index("by_slotId", ["slotId"]).index("by_slotId_and_userId", ["slotId", "userId"]).index("by_userId_and_createdAt", ["userId", "createdAt"]),
  eventEnrollmentMembers: defineTable({ jobId: v.id("eventEnrollmentJobs"), studentId: v.id("students") }).index("by_jobId", ["jobId"]),
  eventCalendarClaims: defineTable({ calendarEventId: v.string(), eventId: v.id("events") }).index("by_calendarEventId", ["calendarEventId"]).index("by_eventId", ["eventId"]),
  eventEnrollmentJobs: defineTable({ requiredFinancialProjectionVersion: v.optional(v.literal(4)), ...assistantJobFields, eventId: v.id("events"), actorId: v.id("appUsers"), state: v.union(v.literal("running"), v.literal("failed"), v.literal("complete"), v.literal("cancelled")), cursor: v.union(v.string(), v.null()), processed: v.number(), lastError: v.optional(v.string()), startedAt: v.number(), updatedAt: v.number() }).index("by_eventId", ["eventId"]),
  studentFinanceSummaries: defineTable({ personalAppliedCents: v.optional(v.number()), fundraisingAppliedCents: v.optional(v.number()), financialGeneration: v.optional(v.number()), financialRevision: v.optional(v.number()), studentId: v.id("students"), seasonId: v.id("seasons"), chargedCents: v.number(), paidCents: v.number(), dueCents: v.number(), personalAvailableCents: v.number(), fundraisingAvailableCents: v.number(), travelBalanceCents: v.number(), travelShareCents: v.number(), transferredInCents: v.number(), updatedAt: v.union(v.number(), v.null()), knownRaisedCents: v.optional(v.number()), raisedComplete: v.optional(v.boolean()), version: v.union(v.literal(1), v.literal(2), v.literal(3), v.literal(4)) }).index("by_studentId", ["studentId"]).index("by_seasonId", ["seasonId"]),
  financeChangeEvents: defineTable({ feeDefinitionId: v.optional(v.id("feeDefinitions")), seasonId: v.id("seasons"), studentId: v.optional(v.id("students")), chargeId: v.optional(v.id("charges")), actorId: v.id("appUsers"), sourceKind: v.optional(v.union(v.literal("payment"), v.literal("fundraiser"))), occurredAt: v.number(), kind: v.string(), state: v.union(v.literal("committed"), v.literal("progress")), meaning: v.union(v.literal("receipt"), v.literal("obligation"), v.literal("applied"), v.literal("personalAvailable"), v.literal("fundraisingAvailable"), v.literal("grossRaised"), v.literal("priority")), beforeCents: v.union(v.number(), v.null()), afterCents: v.union(v.number(), v.null()), deltaCents: v.union(v.number(), v.null()), reason: v.string(), sourceType: v.union(v.literal("ledger"), v.literal("chargeRevision"), v.literal("fundraiserRevision"), v.literal("financeOperation"), v.literal("feePriorityJob")), sourceId: v.string(), sourceKey: v.string(), historical: v.boolean() }).index("by_seasonId_and_occurredAt", ["seasonId", "occurredAt"]).index("by_sourceKey", ["sourceKey"]),
  // Edit payment (owner decision November 9, 2026): one row per edit, with who, when, why and the before/after details.
  paymentEdits: defineTable({ seasonId: v.id("seasons"), sourceEntryId: v.id("ledgerEntries"), actorId: v.id("appUsers"), at: v.number(), reason: v.string(), summary: v.string(), idempotencyKey: v.string(),
    before: v.object({ studentId: v.id("students"), amountCents: v.number(), method: v.union(v.literal("cash"), v.literal("check"), v.literal("other"), v.null()), reference: v.union(v.string(), v.null()) }),
    after: v.object({ studentId: v.id("students"), amountCents: v.number(), method: v.union(v.literal("cash"), v.literal("check"), v.literal("other"), v.null()), reference: v.union(v.string(), v.null()) }),
    movedEntryId: v.optional(v.id("ledgerEntries")), correctionJobId: v.optional(v.id("financialOperationJobs")) })
    .index("by_sourceEntryId_and_at", ["sourceEntryId", "at"]).index("by_movedEntryId", ["movedEntryId"]).index("by_actorId_and_idempotencyKey", ["actorId", "idempotencyKey"]),
  financeChangeBackfills: defineTable({ seasonId: v.id("seasons"), actorId: v.id("appUsers"), state: v.union(v.literal("running"), v.literal("failed"), v.literal("complete")), phase: v.union(v.literal("ledger"), v.literal("fundraisers"), v.literal("revisions"), v.literal("operations"), v.literal("priorities")), cursor: v.union(v.string(), v.null()), processed: v.number(), startedAt: v.number(), completedAt: v.optional(v.number()), updatedAt: v.number(), lastError: v.optional(v.string()) }).index("by_seasonId", ["seasonId"]),
  // A Whole Team / subteam events sync that gave up part-way: what stopped, where, and a plain-language reason (convex/membershipSync.ts).
  membershipSyncStops: defineTable({ studentId: v.id("students"), kind: v.union(v.literal("wholeTeam"), v.literal("subteams")), actorId: v.id("appUsers"), after: v.object({ startsAt: v.number(), creationTime: v.number() }), notifiedSeriesIds: v.array(v.id("eventSeries")), attempts: v.number(), reason: v.string(), technicalDetail: v.optional(v.string()), state: v.union(v.literal("stopped"), v.literal("resumed")), stoppedAt: v.number(), resumedAt: v.optional(v.number()) }).index("by_studentId_and_kind", ["studentId", "kind"]).index("by_state_and_stoppedAt", ["state", "stoppedAt"]),
  financeSummaryBackfills: defineTable({ actorId: v.optional(v.id("appUsers")), seasonId: v.id("seasons"), state: v.union(v.literal("running"), v.literal("failed"), v.literal("complete")), cursor: v.union(v.string(), v.null()), processed: v.number(), updatedAt: v.number(), lastError: v.optional(v.string()) }).index("by_seasonId", ["seasonId"]),
  participants: defineTable({ eventId: v.id("events"), studentId: v.id("students"), status: v.union(v.literal("pending"), v.literal("confirmed"), v.literal("waitlist"), v.literal("withdrawn")), independentTravel: v.optional(v.boolean()), declinedAt: v.optional(v.number()), declinedBy: v.optional(v.id("appUsers")), createdAt: v.number(), updatedAt: v.number() })
    .index("by_eventId", ["eventId"]).index("by_eventId_and_status", ["eventId", "status"]).index("by_studentId", ["studentId"]).index("by_eventId_and_studentId", ["eventId", "studentId"]),
  // kind: "info" is a note only (never a task, never counts toward ready); missing or "checkoff" is checked off by a Coach or Travel Lead.
  requirements: defineTable({ eventId: v.id("events"), key: v.string(), label: v.string(), instructions: v.optional(v.string()), url: v.optional(v.string()), dueAt: v.optional(v.number()), kind: v.optional(v.union(v.literal("info"), v.literal("checkoff"))) })
    .index("by_eventId", ["eventId"]).index("by_eventId_and_key", ["eventId", "key"]).index("by_dueAt", ["dueAt"]),
  requirementCompletions: defineTable({ eventId: v.id("events"), studentId: v.id("students"), key: v.string(), completedBy: v.id("appUsers"), completedAt: v.number() })
    .index("by_eventId_and_studentId", ["eventId", "studentId"]).index("by_eventId_and_studentId_and_key", ["eventId", "studentId", "key"]),
  charges: defineTable({ dueAt: v.optional(v.number()), originChargeId: v.optional(v.id("charges")), seasonTransitionPlanId: v.optional(v.id("seasonTransitionPlans")), adjustedCents: v.optional(v.number()), revision: v.optional(v.number()), feeDefinitionId: v.optional(v.id("feeDefinitions")), studentId: v.id("students"), eventId: v.optional(v.id("events")), label: v.string(), category: v.optional(v.union(v.literal("main"), v.literal("extra"))), cancelledCents: v.optional(v.number()), outstanding: v.optional(v.boolean()), amountCents: v.number(), appliedCents: v.number(), priority: v.number(), createdBy: v.id("appUsers"), createdAt: v.number() })
    .index("by_studentId_and_originChargeId", ["studentId", "originChargeId"]).index("by_studentId_and_priority", ["studentId", "priority"]).index("by_studentId_and_outstanding_and_priority", ["studentId", "outstanding", "priority"]).index("by_eventId_and_studentId", ["eventId", "studentId"]).index("by_feeDefinitionId_and_studentId", ["feeDefinitionId", "studentId"]).index("by_feeDefinitionId", ["feeDefinitionId"]),
  feePaymentBatches: defineTable({ seasonId: v.id("seasons"), feeDefinitionId: v.id("feeDefinitions"), exportId: v.string(), manifestHash: v.string(), rows: v.array(v.object({ rowKey: v.string(), studentId: v.id("students"), chargeId: v.id("charges"), amountCents: v.number(), expectedChargeRevision: v.number(), expectedFinancialGeneration: v.number(), expectedFinancialRevision: v.number() })), method: v.union(v.literal("cash"), v.literal("check"), v.literal("other")), reference: v.string(), occurredAt: v.number(), createdBy: v.id("appUsers"), createdAt: v.number() }).index("by_seasonId_and_exportId", ["seasonId", "exportId"]),
  feePaymentRows: defineTable({ batchId: v.id("feePaymentBatches"), rowKey: v.string(), receiptId: v.id("ledgerEntries"), allocationId: v.id("ledgerEntries"), recordedBy: v.id("appUsers"), recordedAt: v.number() }).index("by_batchId_and_rowKey", ["batchId", "rowKey"]),
  seasonFinanceControls: defineTable({ seasonId: v.id("seasons"), revision: v.number(), state: v.union(v.literal("ready"), v.literal("draining"), v.literal("applying"), v.literal("failed")), priorityJobId: v.optional(v.id("feePriorityJobs")), mappingJobId: v.optional(v.id("feeMappingJobs")), bulkJobId: v.optional(v.id("feeBulkJobs")), mappingInitialized: v.optional(v.boolean()), orderReady: v.optional(v.boolean()), unmappedCount: v.optional(v.number()), updatedAt: v.number() }).index("by_seasonId", ["seasonId"]),
  feePriorityJobs: defineTable({ requiredFinancialProjectionVersion: v.optional(v.literal(4)), seasonId: v.id("seasons"), originalActorId: v.id("appUsers"), actorId: v.id("appUsers"), idempotencyKey: v.string(), operationHash: v.string(), reason: v.string(), state: v.union(v.literal("draining"), v.literal("applying"), v.literal("failed"), v.literal("complete")), step: v.number(), cursor: v.union(v.string(), v.null()), phase: v.union(v.literal("drain"), v.literal("firstFee"), v.literal("secondFee"), v.literal("verify"), v.literal("allocateFirst"), v.literal("allocateSecond")), firstFeeId: v.id("feeDefinitions"), secondFeeId: v.id("feeDefinitions"), firstPriority: v.number(), secondPriority: v.number(), firstRevision: v.number(), secondRevision: v.number(), processed: v.number(), createdAt: v.number(), updatedAt: v.number(), lastError: v.optional(v.string()) }).index("by_originalActorId_and_idempotencyKey", ["originalActorId", "idempotencyKey"]).index("by_seasonId_and_state", ["seasonId", "state"]),
  feeMappingJobs: defineTable({ requiredFinancialProjectionVersion: v.optional(v.literal(4)), seasonId: v.id("seasons"), originalActorId: v.id("appUsers"), actorId: v.id("appUsers"), mode: v.union(v.literal("prove"), v.literal("review")), state: v.union(v.literal("draining"), v.literal("applying"), v.literal("failed"), v.literal("complete"), v.literal("cancelled")), phase: v.union(v.literal("drain"), v.literal("events"), v.literal("scan"), v.literal("review"), v.literal("planRanks"), v.literal("applyRanks"), v.literal("propagate"), v.literal("verify")), step: v.number(), cursor: v.union(v.string(), v.null()), nextRank: v.number(), processed: v.number(), mapped: v.number(), unmapped: v.number(), feeDefinitionId: v.optional(v.id("feeDefinitions")), idempotencyKey: v.string(), operationHash: v.string(), reason: v.string(), createdAt: v.number(), updatedAt: v.number(), lastError: v.optional(v.string()) }).index("by_originalActorId_and_idempotencyKey", ["originalActorId", "idempotencyKey"]).index("by_seasonId_and_state", ["seasonId", "state"]),
  feeMappingRows: defineTable({ jobId: v.id("feeMappingJobs"), chargeId: v.id("charges"), expectedChargeRevision: v.number(), state: v.union(v.literal("pending"), v.literal("mapped")) }).index("by_jobId", ["jobId"]).index("by_jobId_and_chargeId", ["jobId", "chargeId"]),
  feeUnmappedCharges: defineTable({ seasonId: v.id("seasons"), chargeId: v.id("charges"), state: v.union(v.literal("unmapped"), v.literal("mapped")), observedAt: v.number(), mappedBy: v.optional(v.id("appUsers")), mappedAt: v.optional(v.number()), feeDefinitionId: v.optional(v.id("feeDefinitions")), reason: v.optional(v.string()) }).index("by_seasonId_and_state", ["seasonId", "state"]).index("by_chargeId", ["chargeId"]),
  feeBulkJobs: defineTable({ requiredFinancialProjectionVersion: v.optional(v.literal(4)), seasonId: v.id("seasons"), feeDefinitionId: v.id("feeDefinitions"), originalActorId: v.id("appUsers"), actorId: v.id("appUsers"), kind: v.union(v.literal("create"), v.literal("edit"), v.literal("cancel")), scope: v.union(v.literal("allActive"), v.literal("selected"), v.literal("confirmedEvent"), v.literal("existingCharges")), scopeEventId: v.optional(v.id("events")), targetAmountCents: v.number(), definitionBeforeJson: v.union(v.string(), v.null()), snapshotHash: v.string(), snapshotCount: v.number(), snapshotComplete: v.boolean(), expectedDefinitionRevision: v.number(), reviewOrderRevision: v.optional(v.number()), state: v.union(v.literal("preparing"), v.literal("prepared"), v.literal("cancelled"), v.literal("superseded"), v.literal("draining"), v.literal("applying"), v.literal("held"), v.literal("failed"), v.literal("complete")), phase: v.union(v.literal("drain"), v.literal("snapshot"), v.literal("apply"), v.literal("verify"), v.literal("supersede")), step: v.number(), cursor: v.union(v.string(), v.null()), processed: v.number(), committed: v.number(), held: v.number(), priorHeldJobId: v.optional(v.id("feeBulkJobs")), priorHeldRows: v.optional(v.number()), supersededByJobId: v.optional(v.id("feeBulkJobs")), supersededRows: v.number(), idempotencyKey: v.string(), operationHash: v.string(), reason: v.string(), createdAt: v.number(), updatedAt: v.number(), lastError: v.optional(v.string()) }).index("by_originalActorId_and_idempotencyKey", ["originalActorId", "idempotencyKey"]).index("by_seasonId_and_state", ["seasonId", "state"]).index("by_feeDefinitionId", ["feeDefinitionId"]),
  feeBulkRows: defineTable({ jobId: v.id("feeBulkJobs"), beforeEffectiveCents: v.optional(v.number()), beforeAppliedCents: v.optional(v.number()), targetAmountCents: v.number(), expectedGeneration: v.optional(v.number()), originalExpectedFinancialRevision: v.optional(v.number()), originalExpectedChargeRevision: v.optional(v.number()), studentId: v.id("students"), chargeId: v.optional(v.id("charges")), expectedChargeRevision: v.optional(v.number()), expectedFinancialRevision: v.optional(v.number()), state: v.union(v.literal("pending"), v.literal("waiting"), v.literal("committed"), v.literal("held"), v.literal("superseded")), correctionJobId: v.optional(v.id("financialOperationJobs")), allocationJobId: v.optional(v.id("financialAllocationJobs")), message: v.optional(v.string()) }).index("by_jobId", ["jobId"]).index("by_jobId_and_studentId", ["jobId", "studentId"]).index("by_jobId_and_chargeId", ["jobId", "chargeId"]).index("by_jobId_and_state", ["jobId", "state"]),
  feeBulkStudentFences: defineTable({ jobId: v.id("feeBulkJobs"), studentId: v.id("students"), generation: v.number(), expectedFinancialRevision: v.number() }).index("by_jobId_and_studentId", ["jobId", "studentId"]),
  feeDefinitions: defineTable({ dueAt: v.optional(v.number()), originKey: v.optional(v.string()), originProof: v.optional(v.union(v.literal("eventMain"), v.literal("manual"), v.literal("custom"))), latestJobId: v.optional(v.id("feeBulkJobs")), pendingPriority: v.optional(v.number()), seasonId: v.id("seasons"), kind: v.union(v.literal("eventMain"), v.literal("eventExtra"), v.literal("custom")), label: v.string(), eventId: v.optional(v.id("events")), defaultAmountCents: v.number(), priority: v.number(), revision: v.number(), state: v.union(v.literal("active"), v.literal("cancelled")), createdBy: v.id("appUsers"), createdAt: v.number(), updatedAt: v.number() }).index("by_seasonId_and_priority", ["seasonId", "priority"]).index("by_eventId_and_kind", ["eventId", "kind"]).index("by_seasonId", ["seasonId"]).index("by_seasonId_and_originKey", ["seasonId", "originKey"]),
  chargeRevisions: defineTable({ chargeId: v.id("charges"), studentId: v.id("students"), seasonId: v.id("seasons"), kind: v.union(v.literal("adjustment"), v.literal("cancellation"), v.literal("priority")), beforeAdjustedCents: v.number(), afterAdjustedCents: v.number(), beforeCancelledCents: v.number(), afterCancelledCents: v.number(), beforeEffectiveCents: v.number(), afterEffectiveCents: v.number(), beforeAppliedCents: v.number(), afterAppliedCents: v.number(), beforePriority: v.number(), afterPriority: v.number(), requestedTargetCents: v.optional(v.number()), releasedCents: v.number(), createdBy: v.id("appUsers"), processedBy: v.id("appUsers"), recordedAt: v.number(), reason: v.string(), idempotencyKey: v.string(), operationHash: v.string(), jobId: v.optional(v.id("financialOperationJobs")) }).index("by_chargeId_and_recordedAt", ["chargeId", "recordedAt"]).index("by_createdBy_and_idempotencyKey", ["createdBy", "idempotencyKey"]),
  ledgerEntries: defineTable({ zeffyPaymentId: v.optional(v.string()), seasonTransitionPlanId: v.optional(v.id("seasonTransitionPlans")), studentId: v.id("students"), chargeId: v.optional(v.id("charges")), eventId: v.optional(v.id("events")), kind: v.union(v.literal("charge"), v.literal("payment"), v.literal("paymentCorrection"), v.literal("fundraiser"), v.literal("allocation"), v.literal("adjustment"), v.literal("deallocation"), v.literal("cancellation"), v.literal("payout"), v.literal("transferOut"), v.literal("awardReversal")), fundraiserId: v.optional(v.id("fundraisers")), fundraiserRevisionId: v.optional(v.id("fundraiserAmountRevisions")), destination: v.optional(v.literal("team")), counterpartyStudentId: v.optional(v.id("students")), originEntryId: v.optional(v.id("ledgerEntries")), method: v.optional(v.union(v.literal("cash"), v.literal("check"), v.literal("other"))), reference: v.optional(v.string()), occurredAt: v.optional(v.number()), operationId: v.optional(v.id("financeOperations")), sourceEntryId: v.optional(v.id("ledgerEntries")), sourceKind: v.optional(v.union(v.literal("payment"), v.literal("fundraiser"))), amountCents: v.number(), previousCents: v.number(), newCents: v.number(), reason: v.optional(v.string()), recordedBy: v.id("appUsers"), recordedAt: v.number(), idempotencyKey: v.string() })
    .index("by_studentId", ["studentId"]).index("by_studentId_and_recordedAt", ["studentId", "recordedAt"]).index("by_studentId_and_kind", ["studentId", "kind"]).index("by_studentId_and_originEntryId", ["studentId", "originEntryId"]).index("by_studentId_and_seasonTransitionPlanId", ["studentId", "seasonTransitionPlanId"]).index("by_idempotencyKey", ["idempotencyKey"]),
  financeOperations: defineTable({ state: v.optional(v.union(v.literal("running"), v.literal("failed"), v.literal("complete"))), jobId: v.optional(v.id("financialOperationJobs")), committedCents: v.optional(v.number()), kind: v.union(v.literal("payout"), v.literal("transfer"), v.literal("teamTransfer")), destination: v.optional(v.literal("team")), studentId: v.id("students"), recipientStudentId: v.optional(v.id("students")), amountCents: v.number(), reason: v.string(), method: v.optional(v.union(v.literal("cash"), v.literal("check"), v.literal("other"))), reference: v.optional(v.string()), occurredAt: v.optional(v.number()), recordedBy: v.id("appUsers"), recordedAt: v.number(), idempotencyKey: v.string() }).index("by_idempotencyKey", ["idempotencyKey"]),
  // `source` "editStudents": a Coach removed the student with Edit students (eventAudienceEdit, owner decision 2026-12-01); set only by withdrawals.startEditStudentsRemoval.
  withdrawalRequests: defineTable({ source: v.optional(v.literal("editStudents")), eventId: v.id("events"), studentId: v.id("students"), participantId: v.id("participants"), jobId: v.optional(v.id("financialOperationJobs")), wholeTeamLeave: v.optional(v.boolean()), status: v.union(v.literal("pending"), v.literal("processing"), v.literal("approved"), v.literal("denied")), requestedBy: v.id("appUsers"), requestedAt: v.number(), decidedBy: v.optional(v.id("appUsers")), decidedAt: v.optional(v.number()), decision: v.optional(v.union(v.literal("full"), v.literal("retain"), v.literal("partial"), v.literal("deny"))), returnCents: v.optional(v.number()), retainedCents: v.optional(v.number()), cancelUnpaidMain: v.optional(v.boolean()), reason: v.optional(v.string()), idempotencyKey: v.string(),
    // Owner decision 2026-11-06: an approved withdrawal can be reversed by a Coach (putBackOnEvent) or, for an automatic one, by the student (undoWithdrawal).
    // priorParticipation is stored on automatic withdrawals so an undo restores the earlier status, never a higher one.
    priorParticipation: v.optional(v.union(v.literal("pending"), v.literal("confirmed"), v.literal("waitlist"))), reinstatedAt: v.optional(v.number()), reinstatedBy: v.optional(v.id("appUsers")), reinstatedByStudent: v.optional(v.boolean()) })
    .index("by_eventId_and_studentId", ["eventId", "studentId"]).index("by_status", ["status"]).index("by_idempotencyKey", ["idempotencyKey"]),
  wholeTeamLeaveNotices: defineTable({ seasonId: v.id("seasons"), eventId: v.id("events"), studentId: v.id("students"), participantId: v.id("participants"), leftAt: v.number(), dismissedAt: v.optional(v.number()), dismissedBy: v.optional(v.id("appUsers")) })
    .index("by_seasonId_and_dismissedAt", ["seasonId", "dismissedAt"]).index("by_eventId_and_dismissedAt", ["eventId", "dismissedAt"]).index("by_participantId", ["participantId"]),
  permissionSubmissions: defineTable({ studentId: v.id("students"), seasonId: v.id("seasons"), signedBy: v.optional(v.id("appUsers")), typedName: v.string(), wordingVersion: v.string(), eventIds: v.array(v.id("events")), answersJson: v.string(), signedAt: v.number(),
    versionId: v.optional(v.id("permissionVersions")), draftId: v.optional(v.id("permissionDrafts")), source: v.optional(v.union(v.literal("electronic"), v.literal("paper"))), synthetic: v.optional(v.boolean()), snapshotFormat: v.optional(v.union(v.literal(1), v.literal(2))), snapshotJson: v.optional(v.string()), snapshotHash: v.optional(v.string()), reviewedPdfId: v.optional(v.id("_storage")), reviewedPdfSha256: v.optional(v.string()), signedPdfId: v.optional(v.id("_storage")), signedPdfSha256: v.optional(v.string()), recordedBy: v.optional(v.id("appUsers")), signerName: v.optional(v.string()), signerEmail: v.optional(v.string()), supersedesSubmissionId: v.optional(v.id("permissionSubmissions")), idempotencyKey: v.optional(v.string()), operationHash: v.optional(v.string()), paperReference: v.optional(v.string()), paperSignedAt: v.optional(v.number()), paperAttestation: v.optional(v.boolean()) })
    .index("by_studentId_and_signedAt", ["studentId", "signedAt"]).index("by_draftId", ["draftId"]).index("by_recordedBy_and_idempotencyKey", ["recordedBy", "idempotencyKey"]),
  permissionReviews: defineTable({ snapshotHash: v.optional(v.string()), submissionId: v.id("permissionSubmissions"), status: v.union(v.literal("accepted"), v.literal("correction")), note: v.optional(v.string()), reviewedBy: v.id("appUsers"), reviewedAt: v.number(), field: v.optional(permissionField), controlledCoverage: v.optional(v.array(v.object({ eventId: v.id("events"), priorRevision: v.number() }))), idempotencyKey: v.optional(v.string()), operationHash: v.optional(v.string()) })
    .index("by_submissionId", ["submissionId"]).index("by_reviewedBy_and_idempotencyKey", ["reviewedBy", "idempotencyKey"]),
  permissionVersions: defineTable({ seasonId: v.id("seasons"), version: v.string(), title: v.string(), wording: v.string(), schoolName: v.string(), teamName: v.string(), formFormat: v.optional(v.literal(2)), medications: v.array(v.object({ key: v.union(v.literal("pain"), v.literal("allergy"), v.literal("cold")), label: v.string(), productsText: v.string(), exceptionsText: v.string() })), administrationText: v.string(), acknowledgmentText: v.string(), createdBy: v.id("appUsers"), createdAt: v.number(), approvedBy: v.optional(v.id("appUsers")), approvedAt: v.optional(v.number()) }).index("by_seasonId_and_version", ["seasonId", "version"]),
  syntheticConsentSubjects: defineTable({ studentId: v.id("students"), parentId: v.optional(v.id("appUsers")), enabled: v.boolean(), createdBy: v.id("appUsers"), createdAt: v.number() }).index("by_studentId_and_parentId", ["studentId", "parentId"]),
  permissionDrafts: defineTable({ studentId: v.id("students"), seasonId: v.id("seasons"), parentId: v.id("appUsers"), versionId: v.id("permissionVersions"), snapshotJson: v.string(), snapshotHash: v.string(), snapshotFormat: v.optional(v.literal(2)), reviewedPdfId: v.optional(v.id("_storage")), reviewedPdfSha256: v.optional(v.string()), profileRevision: v.number(), eventFingerprint: v.string(), expectedCoverage: v.array(v.object({ eventId: v.id("events"), revision: v.number() })), createdAt: v.number(), expiresAt: v.number(), usedSubmissionId: v.optional(v.id("permissionSubmissions")) }).index("by_studentId_and_parentId", ["studentId", "parentId"]),
  permissionCoverage: defineTable({ sealedSnapshotFormat: v.optional(v.union(v.literal(1), v.literal(2))), sealedSnapshotHash: v.optional(v.string()), synthetic: v.optional(v.boolean()), source: v.optional(v.union(v.literal("electronic"), v.literal("paper"))), seasonId: v.id("seasons"), studentId: v.id("students"), eventId: v.id("events"), state: v.union(v.literal("required"), v.literal("pending"), v.literal("accepted"), v.literal("correction")), revision: v.number(), updatedAt: v.number(), updatedBy: v.id("appUsers"), latestSubmissionId: v.optional(v.id("permissionSubmissions")), versionId: v.optional(v.id("permissionVersions")), latestReviewId: v.optional(v.id("permissionReviews")), signatureRequestedAt: v.optional(v.number()), resetNoticeDue: v.optional(v.boolean()), reason: v.optional(v.string()), correctionField: v.optional(permissionField) }).index("by_studentId_and_eventId", ["studentId", "eventId"]).index("by_seasonId_and_eventId", ["seasonId", "eventId"]).index("by_latestSubmissionId", ["latestSubmissionId"]),
  permissionSignatureRequests: defineTable({ studentId: v.id("students"), seasonId: v.id("seasons"), eventIds: v.array(v.id("events")), requestedBy: v.id("appUsers"), requestedAt: v.number(), reason: v.string(), priorCoverage: v.array(v.object({ eventId: v.id("events"), revision: v.number(), submissionId: v.optional(v.id("permissionSubmissions")) })) }).index("by_studentId", ["studentId"]),
  attendanceMeetings: defineTable({ seasonId: v.id("seasons"), kind: v.union(v.literal("Tuesday"), v.literal("Thursday"), v.literal("Outreach")), startsAt: v.number(), cancelled: v.boolean(), eventId: v.optional(v.id("events")) })
    .index("by_seasonId_and_startsAt", ["seasonId", "startsAt"]),
  attendanceRecords: defineTable({ meetingId: v.id("attendanceMeetings"), studentId: v.id("students"), present: v.boolean(), recordedBy: v.id("appUsers") })
    .index("by_meetingId_and_studentId", ["meetingId", "studentId"]).index("by_studentId", ["studentId"]),
  attendanceReportBackfills: defineTable({ seasonId: v.id("seasons"), state: v.union(v.literal("running"), v.literal("failed"), v.literal("complete")), cursor: v.union(v.string(), v.null()), processed: v.number(), updatedAt: v.number(), lastError: v.optional(v.string()) }).index("by_seasonId", ["seasonId"]),
  timeclockAttendanceSummaries: defineTable({ required: v.optional(v.boolean()), buildDay: v.optional(v.union(v.literal("weekday"), v.literal("saturday"), v.literal("sunday"), v.null())), outreach: v.optional(v.boolean()), occurrenceTitle: v.optional(v.string()), sessionId: v.id("timeclockSessions"), studentId: v.id("students"), seasonId: v.id("seasons"), scheduledStart: v.number(), weekday: v.union(v.literal("Tuesday"), v.literal("Thursday"), v.literal("other")), totalMs: v.number(), earlyMs: v.number(), scheduledMs: v.number(), extendedMs: v.number(), longestScheduledMs: v.number(), qualifies: v.boolean(), sessionRevision: v.number(), reportGeneration: v.number(), sessionState: v.union(v.literal("closed"), v.literal("cancelled")), needsReview: v.boolean(), updatedAt: v.number(), version: v.literal(1) }).index("by_sessionId_and_studentId", ["sessionId", "studentId"]).index("by_studentId_and_scheduledStart", ["studentId", "scheduledStart"]).index("by_seasonId", ["seasonId"]),
  timeclockSessionReportStates: defineTable({ qualifiedStudentIds: v.optional(v.array(v.id("students"))), build: v.optional(v.boolean()), required: v.optional(v.boolean()), buildDay: v.optional(v.union(v.literal("weekday"), v.literal("saturday"), v.literal("sunday"), v.null())), outreach: v.optional(v.boolean()), occurrenceTitle: v.optional(v.string()), sessionId: v.id("timeclockSessions"), seasonId: v.id("seasons"), scheduledStart: v.number(), weekday: v.union(v.literal("Tuesday"), v.literal("Thursday"), v.literal("other")), sessionState: v.union(v.literal("open"), v.literal("closed"), v.literal("cancelled")), needsReview: v.boolean(), sessionRevision: v.number(), reportGeneration: v.number(), state: v.union(v.literal("rebuilding"), v.literal("ready"), v.literal("failed")), phase: v.union(v.literal("originals"), v.literal("corrections"), v.literal("verify")), cursor: v.union(v.string(), v.null()), processed: v.number(), updatedAt: v.number(), lastError: v.optional(v.string()) }).index("by_sessionId", ["sessionId"]).index("by_seasonId_and_buildDay", ["seasonId", "buildDay"]).index("by_seasonId_and_outreach", ["seasonId", "outreach"]).index("by_seasonId_and_required", ["seasonId", "required"]).index("by_seasonId_and_build", ["seasonId", "build"]).index("by_seasonId_and_build_and_scheduledStart", ["seasonId", "build", "scheduledStart"]).index("by_seasonId_and_outreach_and_required_and_scheduledStart", ["seasonId", "outreach", "required", "scheduledStart"]).index("by_seasonId_and_state", ["seasonId", "state"]).index("by_seasonId_and_updatedAt", ["seasonId", "updatedAt"]),
  timeclockAttendanceReportMembers: defineTable({ sessionId: v.id("timeclockSessions"), studentId: v.id("students"), reportGeneration: v.number(), projectedGeneration: v.optional(v.number()) }).index("by_sessionId_and_studentId", ["sessionId", "studentId"]).index("by_sessionId_and_reportGeneration", ["sessionId", "reportGeneration"]),
  // Per-student clocked time at held sessions (closed, reviewed, more than zero), in total and by Chicago week (Monday key, oldest first): the Attendance
  // spreadsheet's hours. One entry per week of the season with clocked time. Kept by projectAttendanceMember; see convex/lib/attendanceTotals.ts.
  // Any future deletion of a student or of attendance records must delete this row too.
  attendanceStudentTotals: defineTable({ seasonId: v.id("seasons"), studentId: v.id("students"), totalMs: v.number(), weeks: v.array(v.object({ week: v.string(), ms: v.number() })) }).index("by_seasonId_and_studentId", ["seasonId", "studentId"]),
  // One row ("v1"): the fill of attendanceStudentTotals. "running": not every student is filled, so nothing reads the totals. "checking": the weekly comparison
  // with the summaries; the totals stay in use. corrected: students whose stored totals were different in this pass (after the first fill it should be 0).
  attendanceStudentTotalsBackfills: defineTable({ key: v.literal("v1"), state: v.union(v.literal("running"), v.literal("checking"), v.literal("complete")), cursor: v.union(v.string(), v.null()), processed: v.number(), corrected: v.number(), updatedAt: v.number() }).index("by_key", ["key"]),
  sheetExportSettings: defineTable({ driveId: v.string(), generalFolderId: v.string(), moneyFolderId: v.string(), healthFolderId: v.string(), eventsFolderId: v.optional(v.string()), archiveFolderId: v.optional(v.string()), setBy: v.id("appUsers"), setAt: v.number() }),
  sheetExportFiles: defineTable({ seasonId: v.id("seasons"), kind: sheetFileKind, eventId: v.optional(v.id("events")), folder: sheetFolder, folderId: v.string(), name: v.string(), spreadsheetId: v.string(), tabs: v.array(v.object({ title: v.string(), sheetId: v.number() })), fingerprint: v.optional(v.string()), updatedAt: v.optional(v.number()), checkedAt: v.optional(v.number()), frozen: v.boolean(), recreatedAt: v.optional(v.number()), recreatedWhy: v.optional(v.union(v.literal("missing"), v.literal("moved"))), lastError: v.optional(v.string()), archivedAt: v.optional(v.number()), archiveFolderId: v.optional(v.string()) }).index("by_seasonId_and_kind_and_eventId", ["seasonId", "kind", "eventId"]).index("by_seasonId_and_kind_and_updatedAt", ["seasonId", "kind", "updatedAt"]),
  // One row per season archived into <folder>/Archive/<season name> (owner decision Nov 12, 2026: inside each folder, so sharing never changes); files
  // moved one per step. archiveFolders: the <folder>/Archive/<season name> folder found or made under each live folder (parentId), reused by later steps.
  // folderIds: older single-Archive layout, no longer written. note: why nothing was moved, or what went wrong. trigger/actorId: who started it (audit).
  sheetArchives: defineTable({ seasonId: v.id("seasons"), label: v.string(), state: v.union(v.literal("running"), v.literal("done"), v.literal("partial"), v.literal("skipped")), note: v.optional(v.string()), moved: v.number(), folderIds: v.optional(v.object({ season: v.string(), general: v.string(), money: v.string(), health: v.string(), events: v.string() })), archiveFolders: v.optional(v.array(v.object({ parentId: v.string(), folderId: v.string() }))), trigger: v.optional(v.union(v.literal("auto"), v.literal("manual"))), actorId: v.optional(v.id("appUsers")), startedAt: v.number(), updatedAt: v.number(), finishedAt: v.optional(v.number()) }).index("by_seasonId", ["seasonId"]).index("by_startedAt", ["startedAt"]),
  // pending: a team file is its kind name; an event file is { kind, eventId }. skipped: files left for the next update because of the per-run cap. eventsCut: more events were in the window than one update reads.
  sheetExportRuns: defineTable({ seasonId: v.id("seasons"), trigger: v.union(v.literal("schedule"), v.literal("button"), v.literal("server")), requestedBy: v.optional(v.id("appUsers")), startedAt: v.number(), leaseExpiresAt: v.number(), pending: v.array(v.union(sheetFileKind, v.object({ kind: sheetFileKind, eventId: v.id("events") }))), total: v.number(), done: v.number(), failed: v.number(), skipped: v.optional(v.number()), eventsCut: v.optional(v.boolean()), pastEvents: v.optional(v.object({ nextOffset: v.optional(v.number()), notFound: v.optional(v.number()), makeFor: v.optional(v.array(v.id("events"))) })), state: v.union(v.literal("running"), v.literal("done"), v.literal("partial"), v.literal("stopped")), finishedAt: v.optional(v.number()), problems: v.optional(v.array(v.object({ kind: sheetFileKind, eventId: v.optional(v.id("events")), message: v.string() }))) }).index("by_state_and_startedAt", ["state", "startedAt"]).index("by_startedAt", ["startedAt"]),
  // One row per event (or series: its id is the key) whose people were told of a Team Calendar change in the last hour, or will be at
  // dueAt. held: each meeting's schedule before its first untold change, and when that was found (since). soonAt: notices sent at once in the
  // last 24 hours because the meeting was about to start. Deleted when none of it matters any more (eventCalendar.noticeGoogleChanges).
  googleNotices: defineTable({ key: v.string(), lastSentAt: v.optional(v.number()), dueAt: v.optional(v.number()), soonAt: v.optional(v.array(v.number())),
    held: v.array(v.object({ eventId: v.id("events"), destination: v.string(), startsAt: v.number(), endsAt: v.number(), cancelled: v.boolean(), since: v.number() })) }).index("by_key", ["key"]),
  timeclockCalendarSync: defineTable({ key: v.literal("team"), calendarIdHash: v.string(), timezone: v.string(), syncToken: v.optional(v.string()), lastAttemptAt: v.optional(v.number()), lastSuccessAt: v.optional(v.number()), lastError: v.optional(v.string()), generation: v.number(),
    // Google ids of entries the refresh couldn't read, kept until each is fixed or removed; absent when there are none.
    unreadableEntries: v.optional(v.array(v.string())) }).index("by_key", ["key"]),
  timeclockOccurrences: defineTable({ seasonId: v.id("seasons"), source: v.union(v.literal("calendar"), v.literal("manual"), v.literal("app")), sourceKey: v.string(), /** A meeting started on VenomTime whose name was changed in Venom Status since. */ renamedInApp: v.optional(v.literal(true)), eventId: v.optional(v.id("events")), title: v.string(), allDay: v.boolean(), scheduledStart: v.optional(v.number()), scheduledEnd: v.optional(v.number()), allDayStartDate: v.optional(v.string()), allDayEndDate: v.optional(v.string()), recurringEventId: v.optional(v.string()), originalStartTime: v.optional(v.string()), providerVersion: v.optional(v.string()), providerUpdatedAt: v.optional(v.number()), cancelled: v.boolean(), observedAt: v.number(), revision: v.number(), needsReview: v.boolean(), lastSeenGeneration: v.optional(v.number()) })
    // The event a row belongs to: always on "app" rows (sourceKey is the event id), on "calendar" rows once Venom Status knows the entry, and on "manual" rows (sourceKey is the retry key) whose meeting is shown in Venom Status.
    .index("by_eventId", ["eventId"])
    .index("by_source_and_sourceKey", ["source", "sourceKey"]).index("by_seasonId_and_scheduledStart", ["seasonId", "scheduledStart"]).index("by_seasonId_and_scheduledEnd", ["seasonId", "scheduledEnd"]).index("by_seasonId_and_allDayStartDate", ["seasonId", "allDayStartDate"])
    // Full Calendar refresh reconciles only the active season's open (not cancelled) calendar rows.
    .index("by_source_and_seasonId_and_cancelled", ["source", "seasonId", "cancelled"]),
  timeclockSessions: defineTable({ occurrenceId: v.id("timeclockOccurrences"), seasonId: v.id("seasons"), state: v.union(v.literal("open"), v.literal("closed"), v.literal("cancelled")), scheduledStart: v.number(), scheduledEnd: v.number(), effectiveEnd: v.number(), extensionMs: v.number(), revision: v.number(), openedAt: v.number(), openedBy: v.id("appUsers"), closedAt: v.optional(v.number()), closeReason: v.optional(v.string()), needsReview: v.boolean(), outreachOverride: v.optional(v.boolean()), /** Whether it counts as Build, kept when its name changed after it ended. */ buildOverride: v.optional(v.boolean()), requiredOverride: v.optional(v.boolean()), subteams: v.optional(v.array(v.string())), subteamRosterId: v.optional(v.id("timeclockSubteamRosters")) })
    .index("by_occurrenceId", ["occurrenceId"]).index("by_seasonId_and_state", ["seasonId", "state"]).index("by_seasonId_and_scheduledStart", ["seasonId", "scheduledStart"])
    // `subteams`: the groups the meeting was for (AUDIENCE_GROUPS); missing means the whole team.
    .index("by_seasonId_and_subteams", ["seasonId", "subteams"]),
  // Who was in each group when meetings opened (lib/subteamAttendance.ts). A new row only when somebody's groups changed since the last.
  timeclockSubteamRosters: defineTable({ seasonId: v.id("seasons"), members: v.array(v.object({ studentId: v.id("students"), groups: v.array(v.string()) })) }).index("by_seasonId", ["seasonId"]),
  timeclockHistoryImports: defineTable({ occurrenceId: v.id("timeclockOccurrences"), sessionId: v.id("timeclockSessions"), seasonId: v.id("seasons"), actorId: v.id("appUsers"), sourceSha256: v.string(), payloadJson: v.string(), reason: v.string(), importedAt: v.number(), rowCount: v.number() }).index("by_occurrenceId", ["occurrenceId"]).index("by_sourceSha256", ["sourceSha256"]),
  timeclockScheduleRevisions: defineTable({ occurrenceId: v.id("timeclockOccurrences"), sessionId: v.optional(v.id("timeclockSessions")), revision: v.number(), observedAt: v.number(), previousStart: v.optional(v.number()), previousEnd: v.optional(v.number()), newStart: v.optional(v.number()), newEnd: v.optional(v.number()), cause: v.union(v.literal("calendar"), v.literal("cancellation"), v.literal("manual")) }).index("by_occurrenceId_and_revision", ["occurrenceId", "revision"]),
  timeclockIntervals: defineTable({ sessionId: v.id("timeclockSessions"), studentId: v.id("students"), inAt: v.number(), outAt: v.optional(v.number()), openedBy: v.id("appUsers"), closedBy: v.optional(v.id("appUsers")), closeReason: v.optional(v.string()), openCommandKey: v.string(), scheduleRevision: v.number() })
    .index("by_sessionId_and_studentId", ["sessionId", "studentId"]).index("by_studentId_and_inAt", ["studentId", "inAt"]).index("by_sessionId_and_outAt", ["sessionId", "outAt"]),
  timeclockStudentLocks: defineTable({ studentId: v.id("students"), sessionId: v.optional(v.id("timeclockSessions")), intervalId: v.optional(v.id("timeclockIntervals")) }).index("by_studentId", ["studentId"]).index("by_sessionId", ["sessionId"]),
  timeclockConsoles: defineTable({ profileId: v.string(), selectedSessionId: v.optional(v.id("timeclockSessions")), revision: v.number(), updatedAt: v.number() }).index("by_profileId", ["profileId"]),
  // Server-held Group clock-in unlock: one operator, one console profile, one open session. Valid only while
  // that session stays open and the console still selects it; removed when the session closes or the console switches.
  timeclockGroupUnlocks: defineTable({ actorId: v.id("appUsers"), sessionId: v.id("timeclockSessions"), profileId: v.string(), grantedAt: v.number() })
    .index("by_actorId_and_sessionId_and_profileId", ["actorId", "sessionId", "profileId"]).index("by_sessionId", ["sessionId"]).index("by_profileId", ["profileId"]),
  timeclockCommands: defineTable({ actorId: v.id("appUsers"), key: v.string(), fingerprint: v.string(), resultJson: v.string(), at: v.number() }).index("by_actorId_and_key", ["actorId", "key"]).index("by_at", ["at"]),
  timeclockExtensions: defineTable({ sessionId: v.id("timeclockSessions"), actorId: v.id("appUsers"), at: v.number(), addedMs: v.number(), previousEnd: v.number(), newEnd: v.number(), commandKey: v.string() }).index("by_sessionId_and_at", ["sessionId", "at"]),
  timeclockCorrections: defineTable({ sessionId: v.id("timeclockSessions"), studentId: v.id("students"), originalIntervalId: v.optional(v.id("timeclockIntervals")), targetCorrectionId: v.optional(v.id("timeclockCorrections")), kind: v.union(v.literal("add"), v.literal("replace"), v.literal("void")), inAt: v.optional(v.number()), outAt: v.optional(v.number()), reason: v.string(), actorId: v.id("appUsers"), at: v.number(), commandKey: v.string() }).index("by_sessionId_and_studentId", ["sessionId", "studentId"]).index("by_studentId_and_at", ["studentId", "at"]).index("by_originalIntervalId", ["originalIntervalId"]).index("by_targetCorrectionId", ["targetCorrectionId"]),
  roomGroups: defineTable({ eventId: v.id("events"), category, name: v.string(), finalized: v.boolean(), adultFifthException: v.boolean(), needsReview: v.boolean(), createdBy: v.id("appUsers") })
    .index("by_eventId", ["eventId"]),
  roomMemberships: defineTable({ eventId: v.id("events"), groupId: v.id("roomGroups"), studentId: v.id("students"), joinedAt: v.number() })
    .index("by_groupId", ["groupId"]).index("by_eventId_and_studentId", ["eventId", "studentId"]).index("by_studentId", ["studentId"]),
  roomInvites: defineTable({ eventId: v.id("events"), groupId: v.id("roomGroups"), studentId: v.id("students"), invitedBy: v.id("students"), status: v.union(v.literal("pending"), v.literal("accepted"), v.literal("declined"), v.literal("cancelled")), createdAt: v.number() })
    .index("by_studentId", ["studentId"]).index("by_groupId", ["groupId"]).index("by_groupId_and_studentId", ["groupId", "studentId"]).index("by_invitedBy_and_createdAt", ["invitedBy", "createdAt"]),
  roomRequests: defineTable({ eventId: v.id("events"), studentId: v.id("students"), requestedAt: v.number() })
    .index("by_eventId_and_studentId", ["eventId", "studentId"]),
  drivers: defineTable({ ownerAppUserId: v.optional(v.id("appUsers")), seasonId: v.id("seasons"), name: v.string(), phone: v.string(), email: v.string(), seats: v.number(), approved: v.boolean(), vehicleName: v.optional(v.string()), towCapable: v.optional(v.boolean()), active: v.optional(v.boolean()) })
    .index("by_seasonId", ["seasonId"]).index("by_seasonId_and_ownerAppUserId", ["seasonId", "ownerAppUserId"]),
  eventVehicles: defineTable({ eventId: v.id("events"), driverId: v.id("drivers"), seats: v.number(), notes: v.optional(v.string()) })
    .index("by_eventId", ["eventId"]).index("by_eventId_and_driverId", ["eventId", "driverId"]),
  // Home announcements for Students, Parents, Both, Staff, or Everyone. Archiving also unpins, so the pinned index never lists archived rows.
  teamAnnouncements: defineTable({ seasonId: v.id("seasons"), audience: v.optional(v.union(v.literal("students"), v.literal("parents"), v.literal("both"), v.literal("staff"), v.literal("everyone"))), title: v.optional(v.string()), body: v.string(), authorId: v.id("appUsers"), authorRole: v.union(v.literal("coach"), v.literal("travelLead")), pinned: v.boolean(), pinnedAt: v.optional(v.number()), showUntil: v.optional(v.number()), urgent: v.optional(v.boolean()), createdAt: v.number(), updatedAt: v.number(), archivedAt: v.optional(v.number()) })
    .index("by_seasonId_and_pinned_and_pinnedAt", ["seasonId", "pinned", "pinnedAt"]).index("by_seasonId_and_archivedAt_and_createdAt", ["seasonId", "archivedAt", "createdAt"]),
  pushSubscriptions: defineTable({ userId: v.id("appUsers"), endpoint: v.string(), p256dh: v.string(), auth: v.string(), deviceLabel: v.string(), createdAt: v.number(), lastSuccessAt: v.optional(v.number()) })
    .index("by_userId", ["userId"]).index("by_endpoint", ["endpoint"]),
  notifications: defineTable({ userId: v.id("appUsers"), title: v.string(), body: v.string(), url: v.string(), category: notificationCategoryValidator, urgent: v.boolean(), createdAt: v.number(), readAt: v.optional(v.number()), pushStatus: v.union(v.literal("pending"), v.literal("deferred"), v.literal("sent"), v.literal("skipped"), v.literal("failed"), v.literal("digest")), pushedAt: v.optional(v.number()), deliverAfter: v.optional(v.number()), dedupeKey: v.optional(v.string()) })
    .index("by_userId_and_createdAt", ["userId", "createdAt"]).index("by_userId_and_readAt", ["userId", "readAt"]).index("by_dedupeKey", ["dedupeKey"]),
  // One row per user per queued digest update; the 5 PM flush sends one push per category and stamps flushedAt.
  notificationDigestItems: defineTable({ userId: v.id("appUsers"), category: v.union(v.literal("money"), v.literal("travel"), v.literal("staff"), v.literal("mentorEvents"), v.literal("volunteer")), kind: v.string(), url: v.string(), notificationId: v.optional(v.id("notifications")), createdAt: v.number(), flushedAt: v.optional(v.number()) })
    .index("by_userId_and_flushedAt", ["userId", "flushedAt"]).index("by_flushedAt_and_userId", ["flushedAt", "userId"]).index("by_userId_and_kind_and_url_and_flushedAt", ["userId", "kind", "url", "flushedAt"]),
  notificationPreferences: defineTable({ userId: v.id("appUsers"), disabledCategories: v.array(notificationCategoryValidator), updatedAt: v.number() })
    .index("by_userId", ["userId"]),
  /** Assistant keys: a bot acts as the owning Coach within these scopes. Only the token's SHA-256 is stored. */
  assistantKeys: defineTable({
    /** tokenHash: the vsk_ key's SHA-256. Connected apps (source "connector") have none; they use assistantOAuthTokens. */
    coachId: v.id("appUsers"), name: v.string(), tokenHash: v.optional(v.string()), prefix: v.string(),
    /** "connector": a Connected app (Claude) that signed in through /authorize; missing means an ordinary assistant key. */
    source: v.optional(v.union(v.literal("key"), v.literal("connector"))), connectorClientId: v.optional(v.string()), lastRefreshAt: v.optional(v.number()),
    /** Stored values may include the retired "none"; it is read as "all" (effectiveConfirmationMode in shared/assistant-keys.ts). */
    scopes: assistantScopesValidator, confirmationMode: assistantStoredModeValidator,
    createdAt: v.number(), lastUsedAt: v.optional(v.number()), expiresAt: v.number(), revokedAt: v.optional(v.number()),
    /** Paused: refused on every call until a Coach resumes it. pausedBy is empty when Venom Status paused it after unusual use (pausedReason says why). */
    pausedAt: v.optional(v.number()), pausedBy: v.optional(v.id("appUsers")), pausedReason: v.optional(v.string()),
    /** Refused calls (401, 403, 422) counted in one clock hour, for the repeated-refusals alert. Cheap: one counter, no row per refusal. */
    refusalHour: v.optional(v.number()), refusalCount: v.optional(v.number()),
    /** Unusual-use checks count from here (set when a Coach resumes the key, so the same use does not pause it again). */
    usageCheckedFrom: v.optional(v.number()),
    /** Reads per clock hour for the last 24 hours (at most 25 entries), so a key that reads far too much is paused at once, not at the next hourly check. */
    readHours: v.optional(v.array(v.object({ hour: v.number(), count: v.number() }))),
  }).index("by_tokenHash", ["tokenHash"]).index("by_coachId_and_createdAt", ["coachId", "createdAt"]).index("by_expiresAt", ["expiresAt"]).index("by_lastUsedAt", ["lastUsedAt"]),
  /** Writes from an assistant key that wait for the owning Coach's approval in the app. */
  assistantRequests: defineTable({
    keyId: v.id("assistantKeys"), coachId: v.id("appUsers"), operation: v.string(), argsJson: v.string(),
    /** The server-built summary the Coach approves, and one line per affected item (optional only for rows made before lines existed). */
    preview: v.string(), previewLines: v.optional(v.array(v.string())),
    /** At most two lines the Coach sees under the question without opening details. */
    previewNote: v.optional(v.array(v.string())),
    /** The assistant's requestKey, so a repeated request returns the first answer instead of a second card or change. */
    requestKey: v.optional(v.string()),
    /** The records' state when the request was made; approval refuses the change if it moved since. */
    revision: v.optional(v.string()),
    status: assistantRequestStatusValidator, createdAt: v.number(), expiresAt: v.number(),
    decidedAt: v.optional(v.number()), decidedBy: v.optional(v.id("appUsers")), resultJson: v.optional(v.string()), failureMessage: v.optional(v.string()),
  }).index("by_coachId_and_status_and_createdAt", ["coachId", "status", "createdAt"]).index("by_keyId_and_status", ["keyId", "status"]).index("by_status_and_expiresAt", ["status", "expiresAt"])
    .index("by_keyId_and_requestKey", ["keyId", "requestKey"]).index("by_keyId_and_createdAt", ["keyId", "createdAt"]),
  /** Unusual-use alerts for a key, shown in its Recent activity. One per key per kind per day (an automatic pause is always recorded). */
  assistantAlerts: defineTable({
    keyId: v.id("assistantKeys"), coachId: v.id("appUsers"), kind: v.union(v.literal("manyReads"), v.literal("refusals"), v.literal("afterQuiet"), v.literal("manyRequests")), message: v.string(), autoPaused: v.boolean(), createdAt: v.number(),
  }).index("by_keyId_and_createdAt", ["keyId", "createdAt"]).index("by_keyId_and_kind_and_createdAt", ["keyId", "kind", "createdAt"]),
  /** Connected-app sign-in (OAuth 2.1, convex/assistantOAuth.ts): clients that registered themselves. Unused ones are removed after 7 days. */
  assistantOAuthClients: defineTable({
    clientId: v.string(), clientName: v.optional(v.string()), redirectUris: v.array(v.string()), createdAt: v.number(),
    /** Set when a Coach first connects this client; until then it counts toward the cap on unused clients. */
    usedAt: v.optional(v.number()),
  }).index("by_clientId", ["clientId"]).index("by_usedAt_and_createdAt", ["usedAt", "createdAt"]),
  /** A sign-in waiting for a Coach on the /connect screen. Only the request id's SHA-256 is stored. */
  assistantConsentRequests: defineTable({
    requestHash: v.string(), clientId: v.string(), redirectUri: v.string(), codeChallenge: v.string(), state: v.optional(v.string()),
    resource: v.string(), scope: v.optional(v.string()), createdAt: v.number(), expiresAt: v.number(),
    /** This deployment's issuer, returned as `iss` with the answer (RFC 9207). */
    issuer: v.optional(v.string()),
  }).index("by_requestHash", ["requestHash"]).index("by_expiresAt", ["expiresAt"]),
  /** One-time sign-in codes (60 seconds), bound to the client, redirect address, PKCE challenge and resource. */
  assistantOAuthCodes: defineTable({
    codeHash: v.string(), keyId: v.id("assistantKeys"), clientId: v.string(), redirectUri: v.string(), codeChallenge: v.string(), resource: v.string(),
    createdAt: v.number(), expiresAt: v.number(), usedAt: v.optional(v.number()),
  }).index("by_codeHash", ["codeHash"]).index("by_expiresAt", ["expiresAt"]),
  /** Access (vsa_, 1 hour) and refresh (vsr_, rotating, never past the connection's expiry) values, stored as SHA-256 only. */
  assistantOAuthTokens: defineTable({
    kind: v.union(v.literal("access"), v.literal("refresh")), tokenHash: v.string(), keyId: v.id("assistantKeys"), clientId: v.string(), resource: v.string(),
    createdAt: v.number(), expiresAt: v.number(), usedAt: v.optional(v.number()),
    /** Refresh rows: the access value issued with it, and (once used) the refresh value that replaced it, for the retry grace. */
    accessId: v.optional(v.id("assistantOAuthTokens")), replacedBy: v.optional(v.id("assistantOAuthTokens")),
  }).index("by_tokenHash", ["tokenHash"]).index("by_expiresAt", ["expiresAt"]).index("by_keyId_and_kind_and_usedAt", ["keyId", "kind", "usedAt"]),
  /** assistantKeyId/assistantKeyName/assistantApproval: set when the Coach acted through an assistant key (the key's name at that moment; approval is "coach", "assistant" or "auto"). */
  audit: defineTable({ actorId: v.id("appUsers"), entity: v.string(), entityId: v.string(), action: v.string(), beforeJson: v.optional(v.string()), afterJson: v.optional(v.string()), reason: v.optional(v.string()), at: v.number(), assistantKeyId: v.optional(v.id("assistantKeys")), assistantKeyName: v.optional(v.string()), assistantApproval: v.optional(assistantApprovalValidator) })
    .index("by_entity_and_entityId", ["entity", "entityId"]).index("by_actorId_and_at", ["actorId", "at"]),
  /** Venom Media grants, one row per user. studentId/seasonId: required on Student rows, and seasonId on Parent rows (the active season at grant time). grantedAtAccessRevision: Mentor and Parent rows (the account's appUsers.accessRevision at grant time). revision is 0 when no row exists. */
  mediaAccess: defineTable({ userId: v.id("appUsers"), role: mediaRoleValidator, studentId: v.optional(v.id("students")), seasonId: v.optional(v.id("seasons")), grantedAtAccessRevision: v.optional(v.number()), revision: v.number(), grantedBy: v.id("appUsers"), updatedAt: v.number() })
    .index("by_userId", ["userId"]).index("by_role", ["role"]),
  /**
   * One person's own saved-picture limits, set by a Media Admin (`media/library.ts`). No row, or an unset number, means the standard limit
   * (`lib/mediaLibrary.ts`). The row stays when both go back to standard, so revision never restarts; revision is 0 when no row exists.
   * It also stays when the person's access ends, and applies again if access returns.
   */
  mediaPictureLimits: defineTable({ userId: v.id("appUsers"), picturesPerHour: v.optional(v.number()), megabytesPerDay: v.optional(v.number()), revision: v.number(), updatedBy: v.id("appUsers"), updatedAt: v.number() })
    .index("by_userId", ["userId"]),
  /**
   * Venom Media team settings, one row (IMPLEMENTATION.md 4), written only by `media/settings.ts`. No row means: publishing paused, every flag off, and phone uploads for "editors".
   * `publishingPaused` is the gate; `metaAppLive` is only a label. `phoneUpload` (Q24, enforced for photos and videos by `requirePhoneUpload` in `media/uploads.ts`) is for a Coach to change, and nothing changes it yet.
   */
  mediaSettings: defineTable({
    key: v.literal("team"),
    flags: mediaFlagsValidator,
    publishingPaused: v.boolean(), metaAppLive: v.boolean(),
    phoneUpload: v.union(v.literal("editors"), v.literal("reviewers"), v.literal("adults")),
    updatedBy: v.id("appUsers"), updatedAt: v.number(),
  }).index("by_key", ["key"]),
  /**
   * Venom Media assets (IMPLEMENTATION.md 4). Phone uploads are `source: "upload"` rows: videos in R2 (`backend: "r2"`), photos in Convex storage (`storageId`, `backend: "convex"`). Copies taken from the team
   * Shared Drive are `source: "drive"`: images in Convex storage (`storageId`), videos in R2 (`r2Key`).
   * A finished graphic is `source: "canvas"`, owned by its maker, and shares its file with its one variant. `madeFrom` lists the library pictures in it
   * as the browser reported them: for the "removed from Drive" note, never for access.
   * `r2Key` and `r2UploadId` are server-only: never returned to a client, never logged, never in an audit row or an error.
   * `r2UploadId` is set only while a Drive video is being copied into R2 (a phone video keeps its id in `uploadSessions`).
   * `sha256` is computed by the server, so it is unset until the asset is `ready`. `deleteAfter` is the time the sweeper acts on the row:
   * an `uploading` asset past it (its session expired and was never closed) or a `checking` asset past it is failed and its object deleted; a `failed` asset that still has `r2Key` has its object deleted.
   * A failed delete adds to `sweepFailures` and moves `deleteAfter` out with a growing wait. Every way an upload fails keeps `r2Key`
   * (a finished object may exist even when R2's answer was lost) and sets `deleteAfter` to now, so the object is deleted, not orphaned.
   */
  mediaAssets: defineTable({
    source: v.union(v.literal("drive"), v.literal("canvas"), v.literal("upload")),
    uploadedVia: v.optional(v.union(v.literal("share_target"), v.literal("picker"))),
    driveFileId: v.optional(v.string()), driveMd5: v.optional(v.string()),
    name: v.string(), mimeType: mediaMimeTypeValidator, kind: v.union(v.literal("image"), v.literal("video")),
    width: v.optional(v.number()), height: v.optional(v.number()), durationMs: v.optional(v.number()),
    bytes: v.number(), sha256: v.optional(v.string()),
    backend: v.union(v.literal("convex"), v.literal("r2")),
    storageId: v.optional(v.id("_storage")), r2Key: v.optional(v.string()), r2UploadId: v.optional(v.string()),
    state: mediaAssetStateValidator, errorCode: v.optional(mediaAssetErrorCodeValidator),
    createdBy: v.id("appUsers"), createdAt: v.number(), deleteAfter: v.optional(v.number()), sweepFailures: v.optional(v.number()),
    graphicTemplateVersionId: v.optional(v.id("graphicTemplateVersions")), madeFrom: v.optional(v.array(v.id("mediaAssets"))),
    /** Canvas rows only: the Central day (YYYY-MM-DD) on which the "Days to go" or "Time until" drawn into the graphic is right. A note for people; nothing checks it. */
    countsFrom: v.optional(v.string()),
    /** For the cleanup of unused photos and videos: when something was last seen to use this one. Nothing writes or reads it yet. */
    usedAt: v.optional(v.number()),
  }).index("by_createdBy_and_createdAt", ["createdBy", "createdAt"]).index("by_driveFileId_and_driveMd5", ["driveFileId", "driveMd5"]).index("by_state_and_deleteAfter", ["state", "deleteAfter"]).index("by_storageId", ["storageId"]),
  /**
   * One publishable version of an asset (IMPLEMENTATION.md 4). Image variants are canvas re-encodes kept in Convex storage (`storageId`);
   * video variants are in R2 (`r2Key`, server-only). `sha256` is computed by the server.
   */
  mediaVariants: defineTable({
    assetId: v.id("mediaAssets"), target: mediaVariantTargetValidator, origin: v.union(v.literal("canvas"), v.literal("video")),
    storageId: v.optional(v.id("_storage")), r2Key: v.optional(v.string()),
    mimeType: mediaMimeTypeValidator, width: v.number(), height: v.number(), bytes: v.number(), sha256: v.string(),
    issues: v.array(v.string()), createdBy: v.id("appUsers"), createdAt: v.number(),
  }).index("by_assetId_and_target", ["assetId", "target"]).index("by_storageId", ["storageId"]),
  /**
   * One R2 multipart upload (IMPLEMENTATION.md 6.7). `r2Key` and `r2UploadId` are server-only. `parts` holds the ETags the browser reported, as a
   * resume hint only: completion uses R2's own ListParts (A-H1). `sweepFailures` counts failed abort attempts by the sweeper.
   * `sweepAt` is when the sweeper next looks at the session: `expiresAt` at first, then pushed out after a failed abort. (`expiresAt` itself
   * never moves, so a session the sweeper is still retrying cannot be used again.)
   */
  uploadSessions: defineTable({
    userId: v.id("appUsers"), assetId: v.id("mediaAssets"), r2Key: v.string(), r2UploadId: v.string(), mimeType: mediaMimeTypeValidator,
    bytes: v.number(), partSize: v.number(), partCount: v.number(),
    parts: v.array(v.object({ partNumber: v.number(), etag: v.string() })),
    state: uploadSessionStateValidator, expiresAt: v.number(), sweepAt: v.number(), createdAt: v.number(), sweepFailures: v.optional(v.number()),
  }).index("by_userId_and_state", ["userId", "state"]).index("by_state_and_sweepAt", ["state", "sweepAt"]),
  /**
   * The Drive index (IMPLEMENTATION.md 6.5): one row per photo or video in the team Drive library, for browsing and searching only. It is never
   * a publish source; `library.snapshot` always asks Drive. Written only by `media/driveIndex.ts`. `folderPath` is the folder names from the top,
   * empty at the top. `md5` is the file version: a new one gets a new preview. `thumbState` "none" is waiting for a preview, next tried at
   * `thumbAfter` (0: at once), and "failed" has used all its tries. `seenWalk` is the last full walk that met the file.
   * A file that left the library is `removed`: hidden, its preview deleted, and the row deleted after `purgeAfter` unless a copy still uses it.
   */
  driveFiles: defineTable({
    driveFileId: v.string(), driveId: v.string(), name: v.string(), folderId: v.string(), folderPath: v.string(),
    mimeType: mediaMimeTypeValidator, kind: v.union(v.literal("image"), v.literal("video")), bytes: v.number(), md5: v.string(),
    width: v.optional(v.number()), height: v.optional(v.number()), durationMs: v.optional(v.number()), modifiedTime: v.number(),
    thumbStorageId: v.optional(v.id("_storage")), thumbWidth: v.optional(v.number()), thumbHeight: v.optional(v.number()),
    thumbState: v.union(v.literal("none"), v.literal("ready"), v.literal("failed")), thumbTries: v.number(), thumbAfter: v.number(),
    removed: v.boolean(), purgeAfter: v.optional(v.number()), seenWalk: v.number(), searchText: v.string(), indexedAt: v.number(),
  }).index("by_driveFileId", ["driveFileId"])
    .index("by_removed_and_modifiedTime", ["removed", "modifiedTime"]).index("by_removed_and_kind_and_modifiedTime", ["removed", "kind", "modifiedTime"])
    .index("by_folderId_and_removed_and_modifiedTime", ["folderId", "removed", "modifiedTime"]).index("by_folderId_and_removed_and_kind_and_modifiedTime", ["folderId", "removed", "kind", "modifiedTime"])
    .index("by_removed_and_seenWalk", ["removed", "seenWalk"]).index("by_removed_and_thumbState_and_thumbAfter", ["removed", "thumbState", "thumbAfter"]).index("by_removed_and_purgeAfter", ["removed", "purgeAfter"])
    .searchIndex("search_text", { searchField: "searchText", filterFields: ["removed", "kind", "folderId"] }),
  /**
   * The folders of the Drive library: the list for the folder filter, and the queue of the full walk. In the walk numbered `seenWalk` a folder is
   * "queued" (to be listed, from `pageToken` on), "listed" to the end, or "failed" (that walk is then not complete). The top folder has an empty name and path.
   */
  driveFolders: defineTable({
    folderId: v.string(), name: v.string(), path: v.string(), depth: v.number(), seenWalk: v.number(),
    state: v.union(v.literal("queued"), v.literal("listed"), v.literal("failed")), pageToken: v.optional(v.string()), pages: v.number(), failures: v.number(),
  }).index("by_folderId", ["folderId"]).index("by_seenWalk_and_state", ["seenWalk", "state"]).index("by_path", ["path"]),
  /**
   * Where the Drive index stands, one row. `pageToken` is the changes cursor. A full walk is owed while `walkDueAt` is set (from that time on) or
   * `walk` is under way; `walk.token` is the cursor taken before it began, and becomes `pageToken` when it ends. `walk.problem` means it could not
   * take in everything and is done again. The cursor and the debt are always written together, so no change is ever passed over (media/driveIndex.ts). `libraryKey` names the
   * drive and folder the rows belong to; without it there is nothing to show. `walk.looks` counts the files looked up one by one, and `walk.looksOff`
   * ends that when the connection fails. `feedFailures`, `cursorRefusals` and `cursorRefusedAt` keep a changes feed that does not work from causing a
   * walk each time. `signInRefusedAt` is when Google first refused the sign-in, or anything else the top folder
   * needs, since that folder was last opened. `leaseId` and `leaseUntil` let one sync run at a time (A-L6). Server-only, every field.
   */
  driveIndexState: defineTable({
    key: v.literal("media"), libraryKey: v.optional(v.string()), pageToken: v.optional(v.string()),
    walkNumber: v.number(), walkDueAt: v.optional(v.number()), walkFailures: v.number(), walkProblem: v.optional(driveIndexErrorCodeValidator),
    walk: v.optional(v.object({ token: v.string(), folders: v.number(), problem: v.optional(driveIndexErrorCodeValidator), looks: v.optional(v.number()), looksOff: v.optional(v.boolean()) })),
    feedFailures: v.optional(v.number()), cursorRefusals: v.optional(v.number()), cursorRefusedAt: v.optional(v.number()), signInRefusedAt: v.optional(v.number()),
    rootRefused: v.boolean(), lastFullSyncAt: v.optional(v.number()), lastChangesAt: v.optional(v.number()),
    leaseId: v.optional(v.string()), leaseUntil: v.optional(v.number()), lastErrorCode: v.optional(driveIndexErrorCodeValidator),
  }).index("by_key", ["key"]),
  /** Venom Media caption templates (IMPLEMENTATION.md 4). Plain text. body is the Instagram text and the Facebook text unless `facebook` is set. hashtags are stored without the #. nameKey is the name lowercased with spaces collapsed (unique among live templates). */
  captionTemplates: defineTable({ name: v.string(), nameKey: v.string(), body: v.string(), facebook: v.optional(v.string()), hashtags: v.array(v.string()), archived: v.boolean(), revision: v.number(), updatedBy: v.id("appUsers"), updatedAt: v.number() })
    .index("by_archived_and_nameKey", ["archived", "nameKey"]),
  /** Venom Media tag directory: organizations only, never people (IMPLEMENTATION.md 3.5, L3). instagramHandle is lowercase without the @. nameKey is the name lowercased with spaces collapsed (names are unique among live entries on it). API tags come only from rows with verifiedAt set (convex/lib/mediaFields.ts verifiedTagTarget). searchText is built by directorySearchText. */
  directoryOrgs: defineTable({ category: directoryCategoryValidator, name: v.string(), nameKey: v.string(), instagramHandle: v.optional(v.string()), instagramUserId: v.optional(v.string()), facebookPageName: v.optional(v.string()), facebookPageId: v.optional(v.string()), frcTeamNumber: v.optional(v.string()), searchText: v.string(), verifiedAt: v.optional(v.number()), verifiedBy: v.optional(v.id("appUsers")), archived: v.boolean(), revision: v.number(), updatedBy: v.id("appUsers"), updatedAt: v.number() })
    .index("by_archived_and_nameKey", ["archived", "nameKey"]).index("by_category_and_archived_and_nameKey", ["category", "archived", "nameKey"])
    .index("by_instagramHandle_and_archived", ["instagramHandle", "archived"]).index("by_instagramUserId_and_archived", ["instagramUserId", "archived"]).index("by_facebookPageId_and_archived", ["facebookPageId", "archived"])
    .searchIndex("search_text", { searchField: "searchText", filterFields: ["archived", "category"] }),
  directoryFavorites: defineTable({ userId: v.id("appUsers"), orgId: v.id("directoryOrgs") }).index("by_userId_and_orgId", ["userId", "orgId"]),
  /**
   * Venom Media posts (IMPLEMENTATION.md 4, 7). Only the author changes one. `plannedAt` is the time the author asks for; `scheduledAt` and the other
   * approval and schedule fields are a Reviewer's (M7), and sending an edited post clears them. `authorTeamLabel` is set only for a Student author.
   * Publishing (M9): `publishRun` counts the runs and only ever goes up, so that `r{revision}.{publishRun}` names one run. `held` says why an approved
   * post did not go out and has no time anymore. `retryAskedAt` is when its author asked for another try.
   */
  posts: defineTable({
    authorId: v.id("appUsers"), type: postTypeValidator, title: v.string(), status: postStatusValidator,
    eventId: v.optional(v.id("events")), sponsorOrgId: v.optional(v.id("directoryOrgs")), caption: v.string(), facebookCaption: v.optional(v.string()),
    items: v.array(postItemValidator), tags: v.array(postTagValidator), platforms: v.array(postPlatformValidator), plannedAt: v.optional(v.number()),
    captionTemplateId: v.optional(v.id("captionTemplates")), revision: v.number(), reviewedRevision: v.optional(v.number()),
    approvedBy: v.optional(v.id("appUsers")), scheduledBy: v.optional(v.id("appUsers")), scheduledAt: v.optional(v.number()), scheduledJobId: v.optional(v.id("_scheduled_functions")),
    publishRun: v.optional(v.number()), held: v.optional(v.object({ reason: postHeldReasonValidator, at: v.number() })), retryAskedAt: v.optional(v.number()),
    authorTeamLabel: v.optional(v.string()), submittedAt: v.optional(v.number()), createdAt: v.number(), updatedAt: v.number(),
  }).index("by_authorId_and_status", ["authorId", "status"]).index("by_authorId_and_updatedAt", ["authorId", "updatedAt"]).index("by_status_and_scheduledAt", ["status", "scheduledAt"])
    // The review queue, longest waiting first, and the calendar, where a post sits at scheduledAt, else at plannedAt (M7).
    .index("by_status_and_submittedAt", ["status", "submittedAt"]).index("by_status_and_authorTeamLabel_and_submittedAt", ["status", "authorTeamLabel", "submittedAt"])
    .index("by_status_and_scheduledAt_and_plannedAt", ["status", "scheduledAt", "plannedAt"]).index("by_authorId_and_status_and_scheduledAt_and_plannedAt", ["authorId", "status", "scheduledAt", "plannedAt"]),
  /**
   * One post on one platform (M9): one row for each pair, whatever the number of runs. The row is the lock that keeps a post from going out twice, so a
   * `published` one is never reset. `revision`, `reviewId` and `accountId` are what the run was started for; `runKey` is that run (`posts.publishRun`).
   * `lease` goes up at each claim and a worker with an older number changes nothing; `leaseUntil` is when another may claim it.
   * `prepared` holds Meta's ID for each item that is ready, `publishId` the one that gets published, and `sentAt` is written before the publish call: from
   * then on a lost answer is looked up, never sent again. `copyStorageIds` and `copyR2Keys` are the temporary copies Meta reads; server-only.
   * No address, token or Meta message is stored. `permalink` is the public link to the post, checked before it is saved.
   * `nextAttemptAt`, `leaseUntil` and `copyCreatedAt` are unset when there is nothing to wait for. Unset sorts first: read a range from `gt(0)`.
   */
  postTargets: defineTable({
    postId: v.id("posts"), platform: postPlatformValidator, kind: postTargetKindValidator, revision: v.number(), reviewId: v.id("postReviews"), runKey: v.string(), accountId: v.string(),
    status: postTargetStatusValidator,
    prepared: v.array(v.object({ item: v.number(), id: v.string() })), publishId: v.optional(v.string()), sentAt: v.optional(v.number()),
    externalId: v.optional(v.string()), permalink: v.optional(v.string()), publishedAt: v.optional(v.number()),
    attempt: v.number(), nextAttemptAt: v.optional(v.number()), lease: v.number(), leaseUntil: v.optional(v.number()),
    copyStorageIds: v.array(v.id("_storage")), copyR2Keys: v.array(v.string()), copyCreatedAt: v.optional(v.number()),
    lastError: v.optional(publishErrorValidator), updatedAt: v.number(),
  }).index("by_postId_and_platform", ["postId", "platform"]).index("by_status_and_nextAttemptAt", ["status", "nextAttemptAt"]).index("by_status_and_leaseUntil", ["status", "leaseUntil"])
    .index("by_copyCreatedAt", ["copyCreatedAt"]).index("by_platform_and_publishedAt", ["platform", "publishedAt"]),
  /** Append-only. Each send adds a `submitted` row with the content as it read then; it is never changed. */
  postReviews: defineTable({
    postId: v.id("posts"), revision: v.number(), decision: postDecisionValidator, snapshot: postSnapshotValidator,
    by: v.id("appUsers"), selfApprovalReason: v.optional(v.string()), at: v.number(), note: v.optional(v.string()),
  }).index("by_postId_and_at", ["postId", "at"]).index("by_postId_and_decision_and_at", ["postId", "decision", "at"]),
  /**
   * The decisions that stand, for the history (M7): a decision adds a row and Undo deletes it. `postReviews` is append-only, so what was taken back
   * is told apart here, and an older note is never pushed out of the history by it.
   */
  postDecisions: defineTable({ postId: v.id("posts"), decision: v.union(v.literal("approved"), v.literal("changes"), v.literal("rejected")), reviewId: v.id("postReviews"), at: v.number() })
    .index("by_postId_and_decision_and_at", ["postId", "decision", "at"]).index("by_reviewId", ["reviewId"]),
  /**
   * The Venom Media bell (M7), written only by `media/notifications.ts`. No title or sentence is stored: both are worked out when read, for that reader.
   * `revision` is the post's at the time and `reviewId` the decision the notice is about: what lets Undo take it back. `runKey` is the publish run a
   * finished notice is about: what makes it once-only. A post's "sent" rows are deleted when it is decided.
   * An "account" notice (M8) is about no post: it names the `platform` instead, and has no `postId` or `revision`.
   */
  mediaNotifications: defineTable({ userId: v.id("appUsers"), kind: mediaNoticeKindValidator, postId: v.optional(v.id("posts")), revision: v.optional(v.number()), platform: v.optional(postPlatformValidator), reviewId: v.optional(v.id("postReviews")), runKey: v.optional(v.string()), createdAt: v.number(), readAt: v.optional(v.number()) })
    .index("by_userId_and_createdAt", ["userId", "createdAt"]).index("by_userId_and_readAt_and_createdAt", ["userId", "readAt", "createdAt"]).index("by_postId_and_userId_and_kind", ["postId", "userId", "kind"])
    .index("by_postId_and_kind", ["postId", "kind"]).index("by_postId_and_userId_and_runKey", ["postId", "userId", "runKey"]),
  /** Which bell notices a person wants. No row means all of them. */
  mediaNotificationPrefs: defineTable({ userId: v.id("appUsers"), review: v.boolean(), decisions: v.boolean(), failed: v.boolean() })
    .index("by_userId", ["userId"]),
  /** Graphic templates that Reviewers saved. The starter ones ship in the app. nameKey is unique among live templates. The layers are in the version rows. */
  graphicTemplates: defineTable({ name: v.string(), nameKey: v.string(), aspect: graphicAspectValidator, currentVersionId: v.optional(v.id("graphicTemplateVersions")), archived: v.boolean(), revision: v.number(), updatedBy: v.id("appUsers"), updatedAt: v.number() })
    .index("by_archived_and_nameKey", ["archived", "nameKey"]),
  /** Never changed: each save of a template adds one. At most 30 layers (lib/graphicLayers.ts). */
  graphicTemplateVersions: defineTable({ templateId: v.id("graphicTemplates"), version: v.number(), layers: v.array(graphicLayerValidator), createdBy: v.id("appUsers"), createdAt: v.number() })
    .index("by_templateId_and_version", ["templateId", "version"]),
  /**
   * What the last check of each Meta account found (M8). A status cache only: no token, URL or Meta message. A row whose `externalId` is not the
   * one set for this deployment counts as not checked. `lastCheckedAt` is when that check started, so an older one cannot overwrite a newer one.
   */
  socialAccounts: defineTable({ platform: postPlatformValidator, externalId: v.string(), displayName: v.string(), handle: v.optional(v.string()), status: socialStatusValidator, lastCheckedAt: v.number(), lastErrorCode: v.optional(metaCodeValidator) })
    .index("by_platform", ["platform"]),
  /** Events an organization is linked to, for tag suggestions in Compose (M6). Nothing writes it yet. */
  directoryEventLinks: defineTable({ orgId: v.id("directoryOrgs"), eventId: v.id("events") }).index("by_eventId", ["eventId"]).index("by_orgId", ["orgId"]),
});
