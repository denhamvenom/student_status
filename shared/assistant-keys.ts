/**
 * Assistant keys: shared constants and types for the Coach UI, the Convex backend and a local MCP tool server.
 *
 * An assistant key lets a bot act as the Coach who created it, within the scopes on the key. Keys live in one
 * deployment's database, so a development key works only on development. The full token is shown once at creation;
 * the server keeps only its SHA-256 and a short visible prefix.
 *
 * HTTP CONTRACT (version 1). Base URL: the deployment's HTTP actions origin (CONVEX_SITE_URL, `*.convex.site`).
 * Every request sends `Authorization: Bearer <token>`. Every response is JSON with `Cache-Control: no-store`.
 *
 *   GET  /assistant/v1/whoami
 *        200 AssistantWhoami
 *   GET  /assistant/v1/operations
 *        200 { operations: AssistantOperationInfo[] }   only operations this key's scopes allow, with an `approval` hint
 *   POST /assistant/v1/run        body AssistantRunRequest  { operation, args?, dryRun? }
 *        200 AssistantRunResponse:
 *          { status: "done", operation, result }                       read, or a write that needed no approval
 *          { status: "preview", operation, preview, previewLines, needsApproval }    dryRun: nothing was changed
 *          { status: "pending", operation, requestId, preview, previewLines, expiresAt }  write waiting for the Coach in the app
 *        `preview` is one plain-language sentence the server builds from the operation and the current records (never from
 *        text the assistant sends); `previewLines` lists each affected item (one line per student, for example). The Coach
 *        approves exactly this; if the records change before approval, approval is refused and nothing changes.
 *   GET  /assistant/v1/requests/<requestId>
 *        200 AssistantRequestStatus   poll this after "pending"; only requests made with the same key are visible
 *
 * Errors: AssistantErrorBody `{ error: { code, message, nextStep } }` with these HTTP statuses:
 *   400 bad_request (body or args invalid), 401 unauthorized (missing, unknown, revoked or expired key, or the Coach
 *   lost the Coach role), 403 forbidden (scope does not allow the operation, or it is never allowed), 404 not_found
 *   (unknown operation or request), 409 conflict (the record changed; reload and try again), 422 rejected (the app
 *   refused the change, with the app's own message), 429 rate_limited (with `retryAfterMs`), 500 server_error.
 *
 * List operations take `{ cursor?: string | null, limit?: number }` and return `{ items, nextCursor }`
 * (`nextCursor` is null on the last page). Ids are Convex document ids as strings. Money is integer cents.
 * Times are Unix milliseconds.
 *
 * Never possible with any key: creating, changing or revoking keys; changing roles or accounts; season transitions;
 * permanent deletions or record purges; signing as a parent; approving pending requests. Health is read-only at most.
 */

export const ASSISTANT_API_PREFIX = "/assistant/v1";
/** Tokens look like `vsk_<64 hex characters>`; the first ASSISTANT_TOKEN_VISIBLE_LENGTH characters are shown in the app. */
export const ASSISTANT_TOKEN_PREFIX = "vsk_";
export const ASSISTANT_TOKEN_VISIBLE_LENGTH = 12;
export const ASSISTANT_KEY_NAME_MAX = 60;
/** Most keys (active or not yet revoked) one Coach can hold. */
export const ASSISTANT_KEYS_PER_COACH = 10;
/** A pending request is approved or denied within this time, or it expires. */
export const ASSISTANT_REQUEST_TTL_MS = 24 * 60 * 60 * 1000;
/** Expiry reminders go to the owning Coach this many days before a key expires. */
export const ASSISTANT_EXPIRY_REMINDER_DAYS = [7, 1] as const;
/** The approval card shows this many preview lines, then "and N more" with a way to see them all. */
export const ASSISTANT_PREVIEW_VISIBLE_LINES = 10;
/** Most preview lines one request may carry; an operation touching more must be split. */
export const ASSISTANT_PREVIEW_MAX_LINES = 500;

/** What a write will do, built on the server: one sentence, then one line per affected item (may be empty). */
export type AssistantPreview = { summary: string; lines: string[] };

export const ASSISTANT_CATEGORIES = ["roster", "first", "events", "attendance", "permissions", "rooms", "fees", "funds", "health", "announcements"] as const;
export type AssistantCategory = (typeof ASSISTANT_CATEGORIES)[number];

export const ASSISTANT_LEVELS = ["none", "read", "write"] as const;
export type AssistantLevel = (typeof ASSISTANT_LEVELS)[number];
export type AssistantScopes = Record<AssistantCategory, AssistantLevel>;

export const ASSISTANT_SENSITIVE_CATEGORIES: readonly AssistantCategory[] = ["permissions", "fees", "funds", "health", "announcements"];

/** The highest level a key may hold per category. Health is never writable. */
export const ASSISTANT_MAX_LEVEL: Record<AssistantCategory, AssistantLevel> = {
  roster: "write", first: "write", events: "write", attendance: "write", permissions: "write", rooms: "write", fees: "write", funds: "write", health: "read", announcements: "write",
};

export const ASSISTANT_CATEGORY_INFO: Record<AssistantCategory, { label: string; description: string }> = {
  roster: { label: "Roster", description: "Student records and contact details." },
  first: { label: "FIRST registration", description: "FIRST registration status and verification." },
  events: { label: "Events", description: "Events, event settings and event readiness." },
  attendance: { label: "Attendance", description: "Attendance and Timeclock records." },
  permissions: { label: "Permission forms", description: "Coach-side permission form status. A key can never sign as a parent." },
  rooms: { label: "Rooms and travel", description: "Rooming and transport." },
  fees: { label: "Fees and payments", description: "Fees, payments and Balance due." },
  funds: { label: "Student funds", description: "Available funds and fundraising credit." },
  health: { label: "Health information", description: "Whether health information is complete. Read only." },
  announcements: { label: "Announcements", description: "Announcements and messages to families." },
};

export const ASSISTANT_CONFIRMATION_MODES = ["all", "sensitive", "none"] as const;
/** all: every write waits for approval; sensitive: writes in sensitive categories wait; none: writes run right away. */
export type AssistantConfirmationMode = (typeof ASSISTANT_CONFIRMATION_MODES)[number];

export const ASSISTANT_EXPIRY_CHOICES = ["30d", "90d", "1y"] as const;
export type AssistantExpiryChoice = (typeof ASSISTANT_EXPIRY_CHOICES)[number];
export const ASSISTANT_EXPIRY_DAYS: Record<AssistantExpiryChoice, number> = { "30d": 30, "90d": 90, "1y": 365 };
export const DAY_MS = 24 * 60 * 60 * 1000;

export const ASSISTANT_REQUEST_STATUSES = ["pending", "approved", "denied", "expired", "failed"] as const;
export type AssistantRequestStatusName = (typeof ASSISTANT_REQUEST_STATUSES)[number];

/** Arguments are described with this small schema so an MCP server can build tool input schemas from it. */
export type AssistantArgSpec =
  | { kind: "id"; table: string; description: string; optional?: boolean }
  | { kind: "string"; maxLength: number; description: string; optional?: boolean; nullable?: boolean }
  | { kind: "number"; description: string; integer?: boolean; min?: number; max?: number; optional?: boolean; nullable?: boolean }
  | { kind: "boolean"; description: string; optional?: boolean }
  | { kind: "enum"; values: readonly string[]; description: string; optional?: boolean }
  | { kind: "literalTrue"; description: string };
export type AssistantArgsSpec = Record<string, AssistantArgSpec>;

const PAGE_ARGS = {
  cursor: { kind: "string", maxLength: 4000, optional: true, nullable: true, description: "nextCursor from the previous page; omit for the first page." },
  limit: { kind: "number", integer: true, min: 1, max: 50, optional: true, description: "Items per page, 1 to 50 (default 25)." },
} as const satisfies AssistantArgsSpec;
const STUDENT = { studentId: { kind: "id", table: "students", description: "The student's id (from roster.list)." } } as const satisfies AssistantArgsSpec;
const EVENT = { eventId: { kind: "id", table: "events", description: "The event's id (from events.list)." } } as const satisfies AssistantArgsSpec;

type OperationDefinition = { category: AssistantCategory; access: "read" | "write"; label: string; description: string; args: AssistantArgsSpec };

export const ASSISTANT_OPERATIONS = {
  "roster.list": { category: "roster", access: "read", label: "List students", description: "Active students this season: name, subteam, grade, Travel Team, groups and whether they have an account.", args: { ...PAGE_ARGS } },
  "roster.get": { category: "roster", access: "read", label: "Student record", description: "One student's record, contacts, parents and next event. No health or money details.", args: { ...STUDENT } },
  "first.list": { category: "first", access: "read", label: "FIRST registration status", description: "FIRST registration status for active students, with the revision needed to verify.", args: { ...PAGE_ARGS } },
  "first.verify": { category: "first", access: "write", label: "Verify FIRST registration", description: "Mark a student's FIRST team invitation and Consent & Release as verified.", args: { ...STUDENT, expectedRevision: { kind: "number", integer: true, min: 0, description: "revision from first.list." }, teamAccepted: { kind: "literalTrue", description: "Must be true: the team invitation was accepted in FIRST." }, consentRelease: { kind: "literalTrue", description: "Must be true: Consent & Release is complete in FIRST." } } },
  "events.list": { category: "events", access: "read", label: "List events", description: "Current events this season (not Past events).", args: {} },
  "events.get": { category: "events", access: "read", label: "Event signups", description: "One event's settings, signups, waitlist and requirements.", args: { ...EVENT } },
  "events.readinessList": { category: "events", access: "read", label: "Events with readiness", description: "Events with something for students to complete.", args: { asOf: { kind: "number", optional: true, description: "Time to compare against (default now)." } } },
  "events.readiness": { category: "events", access: "read", label: "Event readiness", description: "Each confirmed student's readiness for one event. Amounts owed are shown only with Fees read access.", args: { ...EVENT } },
  "events.updateSettings": { category: "events", access: "write", label: "Change event settings", description: "Change capacity, signup deadline, room deadline, withdrawals or the Outreach mark. Omit a field to keep it; null clears it.", args: { ...EVENT, capacity: { kind: "number", integer: true, min: 1, max: 500, optional: true, nullable: true, description: "Capacity, or null for no limit." }, signupClosesAt: { kind: "number", optional: true, nullable: true, description: "Signup deadline, or null for none." }, roomDeadline: { kind: "number", optional: true, nullable: true, description: "Room deadline, or null for none." }, allowWithdrawal: { kind: "boolean", optional: true, description: "Whether students may withdraw." }, isOutreach: { kind: "boolean", optional: true, description: "Whether the event counts as Outreach." } } },
  "attendance.month": { category: "attendance", access: "read", label: "Student attendance month", description: "One student's meetings and events for one calendar month, with status and times.", args: { ...STUDENT, year: { kind: "number", integer: true, min: 2000, max: 2100, description: "Year." }, month: { kind: "number", integer: true, min: 1, max: 12, description: "Month, 1 to 12." } } },
  "permissions.status": { category: "permissions", access: "read", label: "Permission form status", description: "A student's permission form status for each event, and whether signing is open. No health details.", args: { ...STUDENT } },
  "rooms.workspace": { category: "rooms", access: "read", label: "Event rooming", description: "Room groups and room choices for one overnight event.", args: { ...EVENT } },
  "fees.charges": { category: "fees", access: "read", label: "Student fees", description: "A page of one student's fees with Paid so far and due dates.", args: { ...STUDENT, ...PAGE_ARGS, limit: { ...PAGE_ARGS.limit, max: 25, description: "Items per page, 1 to 25 (default 25)." } } },
  "fees.owedSummary": { category: "fees", access: "read", label: "Balance due summary", description: "A student's total Balance due and the soonest due date.", args: { ...STUDENT } },
  "funds.balance": { category: "funds", access: "read", label: "Available funds", description: "A student's Unused payments and Fundraising credit.", args: { ...STUDENT } },
  "health.status": { category: "health", access: "read", label: "Health information status", description: "Whether a student's health information is confirmed, entered or missing. Never the details.", args: { ...STUDENT } },
  "announcements.list": { category: "announcements", access: "read", label: "List announcements", description: "Pinned announcements and the newest unpinned ones.", args: {} },
  "announcements.create": { category: "announcements", access: "write", label: "Post an announcement", description: "Post an announcement and notify its audience.", args: { title: { kind: "string", maxLength: 80, optional: true, description: "Optional title." }, body: { kind: "string", maxLength: 500, description: "Message." }, audience: { kind: "enum", values: ["students", "parents", "both", "staff", "everyone"], optional: true, description: "Who sees it (default students)." }, pin: { kind: "boolean", description: "Pin it to Home." }, showUntil: { kind: "number", optional: true, description: "Optional time it stops showing." }, urgent: { kind: "boolean", optional: true, description: "Send as urgent (delivered right away)." } } },
} as const satisfies Record<string, OperationDefinition>;

export type AssistantOperationName = keyof typeof ASSISTANT_OPERATIONS;
export const ASSISTANT_OPERATION_NAMES = Object.keys(ASSISTANT_OPERATIONS) as AssistantOperationName[];

export function isAssistantOperationName(value: unknown): value is AssistantOperationName {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(ASSISTANT_OPERATIONS, value);
}

export function emptyAssistantScopes(): AssistantScopes {
  return Object.fromEntries(ASSISTANT_CATEGORIES.map(category => [category, "none"])) as AssistantScopes;
}

const LEVEL_RANK: Record<AssistantLevel, number> = { none: 0, read: 1, write: 2 };
/** Write implies read. */
export function levelAllows(level: AssistantLevel, needed: "read" | "write") {
  return LEVEL_RANK[level] >= LEVEL_RANK[needed];
}
export function levelWithinMax(category: AssistantCategory, level: AssistantLevel) {
  return LEVEL_RANK[level] <= LEVEL_RANK[ASSISTANT_MAX_LEVEL[category]];
}

export function isSensitiveCategory(category: AssistantCategory) {
  return ASSISTANT_SENSITIVE_CATEGORIES.includes(category);
}

/** Whether a write in this category waits for the Coach's approval under this confirmation mode. */
export function writeNeedsApproval(mode: AssistantConfirmationMode, category: AssistantCategory) {
  return mode === "all" || (mode === "sensitive" && isSensitiveCategory(category));
}

// HTTP response shapes.

export type AssistantWhoami = {
  keyName: string; keyPrefix: string; coachName: string; scopes: AssistantScopes; confirmationMode: AssistantConfirmationMode;
  createdAt: number; expiresAt: number; lastUsedAt: number | null; deployment: string;
};
export type AssistantOperationInfo = {
  name: AssistantOperationName; category: AssistantCategory; access: "read" | "write"; label: string; description: string;
  args: AssistantArgsSpec; sensitive: boolean;
  /** For writes: "required" when this key's confirmation mode sends the write to the Coach first. */
  approval: "required" | "notRequired" | null;
};
export type AssistantRunRequest = { operation: AssistantOperationName; args?: Record<string, unknown>; dryRun?: boolean };
export type AssistantRunResponse =
  | { status: "done"; operation: AssistantOperationName; result: unknown }
  | { status: "preview"; operation: AssistantOperationName; preview: string; previewLines: string[]; needsApproval: boolean }
  | { status: "pending"; operation: AssistantOperationName; requestId: string; preview: string; previewLines: string[]; expiresAt: number };
export type AssistantRequestStatus = {
  requestId: string; operation: AssistantOperationName; status: AssistantRequestStatusName; preview: string; previewLines: string[];
  createdAt: number; expiresAt: number; decidedAt: number | null;
  /** The operation's result after approval, or the app's message when it was refused at approval time. */
  result: unknown; failureMessage: string | null;
};
export type AssistantErrorCode = "bad_request" | "unauthorized" | "forbidden" | "not_found" | "conflict" | "rejected" | "rate_limited" | "server_error";
export type AssistantErrorBody = { error: { code: AssistantErrorCode; message: string; nextStep: string; retryAfterMs?: number } };

// Coach app (Convex public functions in convex/assistantKeys.ts):
//   query    listKeys({})                                  -> AssistantKeySummary[]
//   mutation createKey({ name, scopes, confirmationMode, expiry })  -> { keyId, token, prefix, expiresAt }  (token shown once)
//   mutation updateKey({ keyId, name?, scopes?, confirmationMode? }) -> null
//   mutation renewKey({ keyId, expiry })                   -> { expiresAt }   extends from the later of now and the current expiry
//   mutation revokeKey({ keyId })                          -> null
//   query    listPendingRequests({})                       -> AssistantPendingRequestSummary[]  (this Coach's keys only)
//   mutation approvePendingRequest({ requestId })          -> { status: "approved" | "failed", failureMessage: string | null }
//   mutation denyPendingRequest({ requestId })             -> null
// Notifications link to ASSISTANT_KEYS_PATH (pending requests add ?request=<id>).
export const ASSISTANT_KEYS_PATH = "/assistant-keys";

export type AssistantKeySummary = {
  keyId: string; name: string; prefix: string; scopes: AssistantScopes; confirmationMode: AssistantConfirmationMode;
  createdAt: number; lastUsedAt: number | null; expiresAt: number; revokedAt: number | null; state: "active" | "expired" | "revoked";
};
export type AssistantPendingRequestSummary = {
  requestId: string; keyId: string; keyName: string; operation: AssistantOperationName; operationLabel: string;
  category: AssistantCategory; sensitive: boolean; preview: string; previewLines: string[]; createdAt: number; expiresAt: number;
};
