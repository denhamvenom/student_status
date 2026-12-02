import { ConvexError } from "convex/values";
import type { PaginationOptions, PaginationResult } from "convex/server";
import type { Doc, Id, TableNames } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import {
  ASSISTANT_OPERATIONS, levelAllows, type AssistantArgsSpec, type AssistantErrorCode, type AssistantOperationName, type AssistantScopes,
} from "../../shared/assistant-keys";
import { activeSeason, requireRole, type AppUser } from "./access";
import { financeRow } from "./financeRow";
import { rosterDetailFor, rosterDirectoryFor } from "../coachRoster";
import { firstState, verifyFirstForActor } from "../firstRegistration";
import { eventReadinessFor, listEventsFor, readinessEventsFor } from "../app";
import { eventWorkspaceForActor, updateEventSettingsForActor, type EventSettingsChange } from "../eventOperations";
import { attendanceMonthFor } from "../attendanceReport";
import { permissionWorkspaceFor } from "../permissions";
import { roomWorkspaceFor } from "../rooms";
import { authorizeActor, chargesFor, owedSummaryFor } from "../financeDetails";
import { healthStatusFor } from "../workflowSummaries";
import { createAnnouncementFor, staffAnnouncementsFor, type NewAnnouncement } from "../announcements";

/** An error the HTTP layer turns into `{ error: { code, message, nextStep } }`. */
export function assistantError(code: AssistantErrorCode, message: string, nextStep: string, retryAfterMs?: number): ConvexError<{ code: AssistantErrorCode; message: string; nextStep: string; retryAfterMs?: number }> {
  return new ConvexError({ code, message, nextStep, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) });
}

type Args = Record<string, unknown>;

/** Checks a request's args against the operation's spec. Unknown fields are refused; ids must belong to the named table. */
export function parseAssistantArgs(ctx: QueryCtx, spec: AssistantArgsSpec, raw: unknown): Args {
  const bad = (message: string) => assistantError("bad_request", message, "Fix the args and send the request again. GET /assistant/v1/operations lists what each operation takes.");
  if (raw === undefined || raw === null) raw = {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw bad("args must be a JSON object.");
  const input = raw as Record<string, unknown>;
  for (const key of Object.keys(input)) if (!Object.prototype.hasOwnProperty.call(spec, key)) throw bad(`args has an unknown field "${key}".`);
  const out: Args = {};
  for (const [key, field] of Object.entries(spec)) {
    const value = input[key];
    if (value === undefined) {
      if (field.kind === "literalTrue" || !field.optional) throw bad(`args.${key} is required.`);
      continue;
    }
    if (value === null) {
      if ((field.kind === "string" || field.kind === "number") && field.nullable) { out[key] = null; continue; }
      throw bad(`args.${key} can't be null.`);
    }
    switch (field.kind) {
      case "id": {
        const id = typeof value === "string" ? ctx.db.normalizeId(field.table as TableNames, value) : null;
        if (!id) throw bad(`args.${key} isn't a valid ${field.table} id.`);
        out[key] = id;
        break;
      }
      case "string":
        if (typeof value !== "string" || value.length > field.maxLength) throw bad(`args.${key} must be text of at most ${field.maxLength} characters.`);
        out[key] = value;
        break;
      case "number":
        if (typeof value !== "number" || !Number.isFinite(value) || (field.integer && !Number.isSafeInteger(value)) || (field.min !== undefined && value < field.min) || (field.max !== undefined && value > field.max)) {
          throw bad(`args.${key} must be a${field.integer ? " whole" : ""} number${field.min !== undefined ? ` from ${field.min}` : ""}${field.max !== undefined ? ` to ${field.max}` : ""}.`);
        }
        out[key] = value;
        break;
      case "boolean":
        if (typeof value !== "boolean") throw bad(`args.${key} must be true or false.`);
        out[key] = value;
        break;
      case "enum":
        if (typeof value !== "string" || !field.values.includes(value)) throw bad(`args.${key} must be one of: ${field.values.join(", ")}.`);
        out[key] = value;
        break;
      case "literalTrue":
        if (value !== true) throw bad(`args.${key} must be true.`);
        out[key] = true;
        break;
    }
  }
  return out;
}

type ReadContext = { ctx: QueryCtx; actor: AppUser; args: Args; scopes: AssistantScopes; now: number };
type ReadOperation = { run: (input: ReadContext) => Promise<unknown> };
type WriteOperation = {
  /** Plain-language description of exactly what will change, shown to the Coach before approval. */
  preview: (ctx: QueryCtx, actor: AppUser, args: Args) => Promise<string>;
  /** The record's current state; approval refuses the change if this moved since the request was made. */
  revision?: (ctx: QueryCtx, args: Args) => Promise<string>;
  run: (ctx: MutationCtx, actor: AppUser, args: Args) => Promise<unknown>;
};
type Registry = { [K in AssistantOperationName]: (typeof ASSISTANT_OPERATIONS)[K]["access"] extends "read" ? ReadOperation : WriteOperation };

function pageOptions(args: Args, max = 50): PaginationOptions {
  const limit = typeof args.limit === "number" ? Math.min(args.limit, max) : 25;
  return { numItems: limit, cursor: typeof args.cursor === "string" ? args.cursor : null };
}
function page<T, U>(result: Pick<PaginationResult<T>, "page" | "isDone" | "continueCursor">, map: (item: T) => U) {
  return { items: result.page.map(map), nextCursor: result.isDone ? null : result.continueCursor };
}

/** The event fields an assistant sees: what the Coach's event list shows, without calendar or job bookkeeping. */
function eventSummary(event: Doc<"events">) {
  return {
    eventId: event._id, name: event.name, type: event.type, startsAt: event.startsAt, endsAt: event.endsAt, destination: event.destination,
    locationType: event.locationType ?? "inPerson", cancelled: event.cancelled ?? false, signupMode: event.signupMode, assignmentScope: event.assignmentScope ?? null,
    capacity: event.capacity ?? null, signupClosesAt: event.signupClosesAt ?? null, roomDeadline: event.roomDeadline ?? null, allowWithdrawal: event.allowWithdrawal,
    permissionRequired: event.permissionRequired, overnight: event.overnight, roomingEnabled: event.roomingEnabled, isOutreach: event.isOutreach ?? false,
  };
}

async function studentName(ctx: QueryCtx, studentId: Id<"students">) {
  const student = await ctx.db.get(studentId);
  return student ? student.legalName || student.preferredName : "a student who is no longer on the roster";
}

const when = (time: number) => new Date(time).toLocaleString("en-US", { timeZone: "America/Chicago", dateStyle: "medium", timeStyle: "short" });
const SETTING_FIELDS = ["capacity", "signupClosesAt", "roomDeadline", "allowWithdrawal", "isOutreach"] as const;

export const ASSISTANT_REGISTRY: Registry = {
  "roster.list": { run: async ({ ctx, actor, args }) => page(await rosterDirectoryFor(ctx, actor, { paginationOpts: pageOptions(args) }), row => row) },
  "roster.get": {
    run: async ({ ctx, actor, args, now }) => {
      // Health details belong to the health scope and money to fees/funds, so neither is returned here.
      const detail = await rosterDetailFor(ctx, actor, { studentId: args.studentId as Id<"students">, asOf: now });
      const { balance: _balance, allergies: _allergies, medications: _medications, otcAuthorization: _otc, structuredConsentProfileComplete: _profile, ...rest } = detail;
      return rest;
    },
  },
  "first.list": {
    run: async ({ ctx, actor, args }) => {
      requireRole(actor, "coach");
      const season = await activeSeason(ctx);
      const result = await ctx.db.query("students").withIndex("by_seasonId_and_active", q => q.eq("seasonId", season._id).eq("active", true)).paginate(pageOptions(args));
      const items = [];
      for (const student of result.page) {
        const state = await firstState(ctx, student._id);
        items.push({ studentId: student._id, name: student.legalName || student.preferredName, status: state?.status ?? "needsCompletion", revision: state?.revision ?? 0, reportedAt: state?.reportedAt ?? null, verifiedAt: state?.verifiedAt ?? null });
      }
      return { items, nextCursor: result.isDone ? null : result.continueCursor };
    },
  },
  "first.verify": {
    preview: async (ctx, _actor, args) => `Verify FIRST registration and Consent & Release for ${await studentName(ctx, args.studentId as Id<"students">)}.`,
    run: async (ctx, actor, args) => ({ revision: await verifyFirstForActor(ctx, actor, { studentId: args.studentId as Id<"students">, expectedRevision: args.expectedRevision as number, teamAccepted: true, consentRelease: true }) }),
  },
  "events.list": {
    run: async ({ ctx, actor }) => {
      requireRole(actor, "coach");
      const rows = await listEventsFor(ctx, actor);
      return { items: rows.map(row => ({ ...eventSummary(row.event as Doc<"events">), createdBy: "createdBy" in row ? row.createdBy : null })) };
    },
  },
  "events.get": {
    run: async ({ ctx, actor, args }) => {
      const workspace = await eventWorkspaceForActor(ctx, actor, { eventId: args.eventId as Id<"events"> });
      return {
        event: eventSummary(workspace.event), shiftSettings: workspace.shiftSettings, questionCount: workspace.questionCount, reserved: workspace.reserved, available: workspace.available,
        participants: workspace.participants.map(p => ({ studentId: p.studentId, name: p.name, status: p.status, signedUpAt: p.signedUpAt })),
        waitlist: workspace.waitlist.map(p => ({ studentId: p.studentId, name: p.name, signedUpAt: p.signedUpAt })),
        withdrawn: workspace.withdrawn.map(p => ({ studentId: p.studentId, name: p.name, inReview: p.inReview })),
        requirements: workspace.requirements.map(r => ({ key: r.key, label: r.label, kind: r.kind ?? "checkoff", dueAt: r.dueAt ?? null })),
      };
    },
  },
  "events.readinessList": { run: async ({ ctx, actor, args, now }) => ({ items: await readinessEventsFor(ctx, actor, { asOf: typeof args.asOf === "number" ? args.asOf : now }) }) },
  "events.readiness": {
    run: async ({ ctx, actor, args, scopes }) => {
      requireRole(actor, "coach");
      const result = await eventReadinessFor(ctx, actor, { eventId: args.eventId as Id<"events"> }) as { students?: { cells?: { key: string; state: string; text: string }[] }[] };
      // Amounts owed are fee data: without Fees read access the Payment cell says only whether it is paid.
      if (levelAllows(scopes.fees, "read") || !result.students) return result;
      return { ...result, students: result.students.map(row => ({ ...row, cells: row.cells?.map(cell => cell.key === "payment" ? { ...cell, text: cell.state === "done" ? "Paid" : "Payment not complete" } : cell) })) };
    },
  },
  "events.updateSettings": {
    preview: async (ctx, _actor, args) => {
      const event = await ctx.db.get(args.eventId as Id<"events">);
      const name = event?.name ?? "an event that no longer exists";
      const parts: string[] = [];
      const time = (value: unknown) => value === null ? "none" : when(value as number);
      if (args.capacity !== undefined) parts.push(`capacity ${args.capacity === null ? "no limit" : String(args.capacity)}`);
      if (args.signupClosesAt !== undefined) parts.push(`signup deadline ${time(args.signupClosesAt)}`);
      if (args.roomDeadline !== undefined) parts.push(`room deadline ${time(args.roomDeadline)}`);
      if (args.allowWithdrawal !== undefined) parts.push(args.allowWithdrawal ? "students may withdraw" : "students may not withdraw");
      if (args.isOutreach !== undefined) parts.push(args.isOutreach ? "counts as Outreach" : "does not count as Outreach");
      return parts.length ? `Change settings for ${name}: ${parts.join("; ")}.` : `No settings change for ${name}.`;
    },
    revision: async (ctx, args) => {
      const event = await ctx.db.get(args.eventId as Id<"events">);
      return JSON.stringify(event ? SETTING_FIELDS.map(field => event[field] ?? null) : null);
    },
    run: async (ctx, actor, args) => {
      const change: EventSettingsChange = { eventId: args.eventId as Id<"events"> };
      for (const field of SETTING_FIELDS) if (args[field] !== undefined) Object.assign(change, { [field]: args[field] });
      await updateEventSettingsForActor(ctx, actor, change);
      return { updated: true };
    },
  },
  "attendance.month": { run: async ({ ctx, actor, args }) => { requireRole(actor, "coach"); return await attendanceMonthFor(ctx, actor, { studentId: args.studentId as Id<"students">, year: args.year as number, month: args.month as number }); } },
  "permissions.status": {
    run: async ({ ctx, actor, args }) => {
      requireRole(actor, "coach");
      const workspace = await permissionWorkspaceFor(ctx, actor, { studentId: args.studentId as Id<"students"> });
      // No health fields and no signing: an assistant key can never sign as a parent.
      return {
        student: { studentId: workspace.student.studentId, legalName: workspace.student.legalName, preferredName: workspace.student.preferredName },
        signingPaused: workspace.signingPaused, signingMode: workspace.signingMode,
        events: workspace.events.map(event => ({ eventId: event.eventId, name: event.name, startsAt: event.startsAt })),
        coverage: workspace.coverage.map(row => ({ eventId: row.eventId, state: row.state, reason: row.reason, signatureRequestedAt: row.signatureRequestedAt })),
        receipts: workspace.receipts.map(receipt => ({ submissionId: receipt.submissionId, source: receipt.source, signerName: receipt.signerName, signedAt: receipt.signedAt })),
      };
    },
  },
  "rooms.workspace": { run: async ({ ctx, actor, args }) => roomWorkspaceFor(ctx, actor, { eventId: args.eventId as Id<"events"> }) },
  "fees.charges": {
    run: async ({ ctx, actor, args }) => {
      const result = await chargesFor(ctx, actor, { studentId: args.studentId as Id<"students">, paginationOpts: pageOptions(args, 25) });
      return { items: result.page.map(charge => ({
      chargeId: charge._id, eventId: charge.eventId ?? null, label: charge.label, category: charge.category ?? null, amountCents: charge.amountCents, adjustedCents: charge.adjustedCents ?? 0,
      cancelledCents: charge.cancelledCents ?? 0, paidCents: charge.appliedCents, dueAt: charge.dueAt ?? null, createdAt: charge.createdAt,
      })), nextCursor: result.isDone ? null : result.continueCursor };
    },
  },
  "fees.owedSummary": { run: async ({ ctx, actor, args }) => owedSummaryFor(ctx, actor, { studentId: args.studentId as Id<"students"> }) },
  "funds.balance": {
    run: async ({ ctx, actor, args }) => {
      await authorizeActor(ctx, actor, args.studentId as Id<"students">, 1);
      const row = await financeRow(ctx, args.studentId as Id<"students">);
      return { state: row.state, unusedPaymentsCents: row.personalAvailableCents, fundraisingCreditCents: row.fundraisingAvailableCents, updatedAt: row.updatedAt };
    },
  },
  "health.status": { run: async ({ ctx, actor, args }) => ({ status: await healthStatusFor(ctx, actor, args.studentId as Id<"students">) }) },
  "announcements.list": { run: async ({ ctx, actor }) => staffAnnouncementsFor(ctx, actor) },
  "announcements.create": {
    preview: async (_ctx, _actor, args) => {
      const audience = { students: "Students", parents: "Parents", both: "Students and Parents", staff: "staff", everyone: "everyone" }[(args.audience as string | undefined) ?? "students"];
      const flags = [args.pin ? "pinned to Home" : null, args.urgent ? "urgent" : null].filter(Boolean).join(", ");
      const title = typeof args.title === "string" && args.title.trim() ? `"${args.title.trim()}": ` : "";
      return `Post an announcement to ${audience}${flags ? ` (${flags})` : ""}: ${title}${String(args.body).trim()}`;
    },
    run: async (ctx, actor, args) => ({ announcementId: await createAnnouncementFor(ctx, actor, args as NewAnnouncement) }),
  },
};

export function isReadOperation(name: AssistantOperationName) {
  return ASSISTANT_OPERATIONS[name].access === "read";
}
export function readOperation(name: AssistantOperationName): ReadOperation {
  return ASSISTANT_REGISTRY[name] as ReadOperation;
}
export function writeOperation(name: AssistantOperationName): WriteOperation {
  return ASSISTANT_REGISTRY[name] as WriteOperation;
}
