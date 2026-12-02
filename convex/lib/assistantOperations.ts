import type { Doc, Id, TableNames } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import {
  ASSISTANT_OPERATIONS, levelAllows, type AssistantArgsSpec, type AssistantOperationName, type AssistantScalarArgSpec,
} from "../../shared/assistant-keys";
import { activeSeason, requireRole } from "./access";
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
import { assistantError, page, pageOptions, plural, studentName, when, type Args, type ReadOperation, type WriteOperation } from "./assistantOpKit";
import { FUNDS_OPERATIONS } from "./assistantFundsOps";
import { FEES_OPERATIONS } from "./assistantFeesOps";
import { ROSTER_OPERATIONS } from "./assistantRosterOps";
import { EVENT_OPERATIONS } from "./assistantEventOps";

export { assistantError, type WriteOperation } from "./assistantOpKit";

/** Checks a request's args against the operation's spec. Unknown fields are refused; ids must belong to the named table. */
export function parseAssistantArgs(ctx: QueryCtx, spec: AssistantArgsSpec, raw: unknown): Args {
  if (raw === undefined || raw === null) raw = {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw badArgs("args must be a JSON object.");
  return parseFields(ctx, spec, raw as Record<string, unknown>, "args");
}

function badArgs(message: string) {
  return assistantError("bad_request", message, "Fix the args and send the request again. GET /assistant/v1/operations lists what each operation takes.");
}

function parseFields(ctx: QueryCtx, spec: AssistantArgsSpec, input: Record<string, unknown>, path: string): Args {
  for (const key of Object.keys(input)) if (!Object.prototype.hasOwnProperty.call(spec, key)) throw badArgs(`${path} has an unknown field "${key}".`);
  const out: Args = {};
  for (const [key, field] of Object.entries(spec)) {
    const value = input[key];
    const name = `${path}.${key}`;
    if (value === undefined) {
      if (field.kind === "literalTrue" || !field.optional) throw badArgs(`${name} is required.`);
      continue;
    }
    if (value === null) {
      if ((field.kind === "string" || field.kind === "number") && field.nullable) { out[key] = null; continue; }
      throw badArgs(`${name} can't be null.`);
    }
    if (field.kind !== "list") { out[key] = parseScalar(ctx, field, value, name); continue; }
    if (!Array.isArray(value)) throw badArgs(`${name} must be a list.`);
    if (value.length > field.maxItems) throw badArgs(`${name} has ${value.length} items; one request takes at most ${field.maxItems}. Split it into smaller requests, and send the next one after this one is done.`);
    if (value.length < field.minItems) throw badArgs(`${name} needs at least ${plural(field.minItems, "item")}.`);
    const items = value.map((item, index) => {
      const itemName = `${name}[${index}]`;
      if (field.item.kind !== "object") return parseScalar(ctx, field.item, item, itemName);
      if (!item || typeof item !== "object" || Array.isArray(item)) throw badArgs(`${itemName} must be an object.`);
      return parseFields(ctx, field.item.fields, item as Record<string, unknown>, itemName);
    });
    if (field.uniqueBy) {
      const keys = items.map(item => String(field.uniqueBy === "self" ? item : (item as Args)[field.uniqueBy!]));
      if (new Set(keys).size !== keys.length) throw badArgs(`${name} lists the same ${field.uniqueBy === "self" ? "item" : field.uniqueBy} twice. Send each one once.`);
    }
    out[key] = items;
  }
  return out;
}

function parseScalar(ctx: QueryCtx, field: AssistantScalarArgSpec, value: unknown, name: string): unknown {
  switch (field.kind) {
    case "id": {
      const id = typeof value === "string" ? ctx.db.normalizeId(field.table as TableNames, value) : null;
      if (!id) throw badArgs(`${name} isn't a valid ${field.table} id.`);
      return id;
    }
    case "string":
      if (typeof value !== "string" || value.length > field.maxLength || value.trim().length < (field.minLength ?? 0)) {
        throw badArgs(`${name} must be text of ${field.minLength ? `${field.minLength} to ` : "at most "}${field.maxLength} characters.`);
      }
      return value;
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value) || (field.integer && !Number.isSafeInteger(value)) || (field.min !== undefined && value < field.min) || (field.max !== undefined && value > field.max)) {
        throw badArgs(`${name} must be a${field.integer ? " whole" : ""} number${field.min !== undefined ? ` from ${field.min}` : ""}${field.max !== undefined ? ` to ${field.max}` : ""}.`);
      }
      return value;
    case "boolean":
      if (typeof value !== "boolean") throw badArgs(`${name} must be true or false.`);
      return value;
    case "enum":
      if (typeof value !== "string" || !field.values.includes(value)) throw badArgs(`${name} must be one of: ${field.values.join(", ")}.`);
      return value;
    case "literalTrue":
      if (value !== true) throw badArgs(`${name} must be true.`);
      return true;
  }
}

type Registry = { [K in AssistantOperationName]: (typeof ASSISTANT_OPERATIONS)[K]["access"] extends "read" ? ReadOperation : WriteOperation };
/** The operations each group module provides, checked against their read/write kind. */
export type RegistryPart<K extends AssistantOperationName> = Pick<Registry, K>;

/** The event fields an assistant sees: what the Coach's event list shows, without calendar or job bookkeeping. */
function eventSummary(event: Doc<"events">) {
  return {
    eventId: event._id, name: event.name, type: event.type, startsAt: event.startsAt, endsAt: event.endsAt, destination: event.destination,
    locationType: event.locationType ?? "inPerson", cancelled: event.cancelled ?? false, signupMode: event.signupMode, assignmentScope: event.assignmentScope ?? null,
    capacity: event.capacity ?? null, signupClosesAt: event.signupClosesAt ?? null, roomDeadline: event.roomDeadline ?? null, allowWithdrawal: event.allowWithdrawal,
    permissionRequired: event.permissionRequired, overnight: event.overnight, roomingEnabled: event.roomingEnabled, isOutreach: event.isOutreach ?? false,
    audience: event.audienceKind ?? null, audienceSubteams: event.audienceSubteams ?? [], required: event.mandatory ?? false, repeating: event.seriesId !== undefined,
  };
}

const SETTING_FIELDS = ["capacity", "signupClosesAt", "roomDeadline", "allowWithdrawal", "isOutreach"] as const;
type SettingField = (typeof SETTING_FIELDS)[number];
const SETTING_LABELS: Record<SettingField, string> = { capacity: "Capacity", signupClosesAt: "Signup deadline", roomDeadline: "Room deadline", allowWithdrawal: "Students may withdraw", isOutreach: "Counts as Outreach" };
function settingText(field: SettingField, value: unknown) {
  if (field === "capacity") return value === null || value === undefined ? "no limit" : String(value);
  if (field === "signupClosesAt" || field === "roomDeadline") return value === null || value === undefined ? "none" : when(value as number);
  return value ? "yes" : "no";
}
/** The same audience words the Announcements page uses (src/features/announcements/copy.ts). */
const AUDIENCE_LABELS: Record<string, string> = { students: "Students", parents: "Parents", both: "Students and Parents", staff: "Mentors and Travel Leads", everyone: "Everyone" };

export const ASSISTANT_REGISTRY: Registry = {
  ...FUNDS_OPERATIONS, ...FEES_OPERATIONS, ...ROSTER_OPERATIONS, ...EVENT_OPERATIONS,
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
    preview: async (ctx, _actor, args) => ({
      summary: "Mark FIRST registration verified for 1 student: team invitation accepted and Consent & Release complete.",
      lines: [await studentName(ctx, args.studentId as Id<"students">)],
    }),
    fingerprint: async (ctx, args) => {
      const state = await firstState(ctx, args.studentId as Id<"students">);
      return JSON.stringify([state?.status ?? "needsCompletion", state?.revision ?? 0]);
    },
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
        withdrawn: workspace.withdrawn.map(p => ({ studentId: p.studentId, name: p.name, inReview: p.inReview, beingRemoved: p.removedByCoach?.feeCancel === "canceling" })),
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
      if (!event) return { summary: "Change settings for an event that no longer exists. Nothing will change.", lines: [] };
      const lines = SETTING_FIELDS.filter(field => args[field] !== undefined && settingText(field, args[field]) !== settingText(field, event[field]))
        .map(field => `${SETTING_LABELS[field]}: ${settingText(field, event[field])} → ${settingText(field, args[field])}`);
      return lines.length
        ? { summary: `Change ${plural(lines.length, "setting")} for ${event.name} (${when(event.startsAt)}).`, lines }
        : { summary: `No settings change for ${event.name}: they already match.`, lines: [] };
    },
    // The preview shows every setting it changes, before and after; this adds whether the event is still current.
    fingerprint: async (ctx, args) => {
      const event = await ctx.db.get(args.eventId as Id<"events">);
      return JSON.stringify(event ? [event.seasonId, event.archived, event.cancelled ?? false] : null);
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
      const audience = AUDIENCE_LABELS[(args.audience as string | undefined) ?? "students"];
      const how = [args.pin ? "pinned to Home" : "not pinned, so nobody sees it until it is pinned", args.urgent ? "sent as urgent, right away" : null].filter(Boolean).join(", ");
      const title = typeof args.title === "string" ? args.title.trim() : "";
      return {
        summary: `Post an announcement to ${audience} (${how}).`,
        lines: [...(title ? [`Title: ${title}`] : []), `Message: ${String(args.body).trim()}`, ...(typeof args.showUntil === "number" ? [`Shows until ${when(args.showUntil)}`] : [])],
      };
    },
    // A new announcement depends on no existing record; the pin limit and the Coach's role are checked when it runs.
    fingerprint: async () => "new",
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
