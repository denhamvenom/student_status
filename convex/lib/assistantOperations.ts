import type { Doc, Id, TableNames } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import {
  ASSISTANT_OPERATIONS, levelAllows, type AssistantArgsSpec, type AssistantOperationName, type AssistantScalarArgSpec,
} from "../../shared/assistant-keys";
import { activeSeason, requireRole } from "./access";
import { financeRow } from "./financeRow";
import { directoryRowFor, rosterDetailFor, rosterDirectoryFor } from "../coachRoster";
import { firstState, verifyFirstForActor } from "../firstRegistration";
import { eventReadinessFor, listEventsFor, readinessEventsListFor } from "../app";
import { eventWorkspaceForActor, updateEventSettingsForActor, type EventSettingsChange } from "../eventOperations";
import { attendanceMonthFor } from "../attendanceReport";
import { permissionWorkspaceFor } from "../permissions";
import { roomWorkspaceFor } from "../rooms";
import { authorizeActor, chargesFor, owedSummaryFor } from "../financeDetails";
import { healthStatusFor } from "../workflowSummaries";
import { createAnnouncementFor, futureShowUntil, requirePinRoom, staffAnnouncementsFor, updateAnnouncementFor, type NewAnnouncement } from "../announcements";
import { ConvexError } from "convex/values";
import { assistantError, day, nothingToChange, page, pageOptions, plural, quoted, studentName, when, type Args, type ReadOperation, type WriteOperation } from "./assistantOpKit";
import { FUNDS_OPERATIONS } from "./assistantFundsOps";
import { FEES_OPERATIONS } from "./assistantFeesOps";
import { ROSTER_OPERATIONS } from "./assistantRosterOps";
import { EVENT_OPERATIONS } from "./assistantEventOps";
import { LIST_OPERATIONS, scanActiveStudents, searchTerms, studentMatches } from "./assistantListOps";
import { VOLUNTEER_OPERATIONS } from "./assistantVolunteerOps";
import { parentDisplayName, usableParentName } from "./parentDisplayName";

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
type ReadName = { [K in AssistantOperationName]: (typeof ASSISTANT_OPERATIONS)[K]["access"] extends "read" ? K : never }[AssistantOperationName];

/** The event fields an assistant sees: what the Coach's event list shows, without calendar or job bookkeeping. */
function eventSummary(event: Doc<"events">) {
  return {
    eventId: event._id, name: event.name, type: event.type, startsAt: event.startsAt, endsAt: event.endsAt, destination: event.destination,
    locationType: event.locationType ?? "inPerson", cancelled: event.cancelled ?? false, signupMode: event.signupMode, assignmentScope: event.assignmentScope ?? null,
    capacity: event.capacity ?? null, signupClosesAt: event.signupClosesAt ?? null, roomDeadline: event.roomDeadline ?? null, allowWithdrawal: event.allowWithdrawal,
    permissionRequired: event.permissionRequired, overnight: event.overnight, roomingEnabled: event.roomingEnabled, isOutreach: event.isOutreach ?? false,
    feeCents: event.feeCents, audience: event.audienceKind ?? null, audienceSubteams: event.audienceSubteams ?? [], required: event.mandatory ?? false, repeating: event.seriesId !== undefined,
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
/** Exact comparison of a setting (a deadline a few seconds different is a change; a match never writes). */
function settingChanges(event: Doc<"events">, args: Args) {
  const stored = (field: SettingField) => field === "allowWithdrawal" ? event.allowWithdrawal : field === "isOutreach" ? event.isOutreach ?? false : event[field] ?? null;
  return SETTING_FIELDS.filter(field => args[field] !== undefined && (args[field] ?? null) !== stored(field));
}
/** The same audience words the Announcements page uses (src/features/announcements/copy.ts). */
const AUDIENCE_LABELS: Record<string, string> = { students: "Students", parents: "Parents", both: "Students and Parents", staff: "Mentors and Travel Leads", everyone: "Everyone" };

/** Whose Home a pinned announcement shows on, for the question. */
const PINNED_WHERE: Record<string, string> = { students: "students’ Home", parents: "parents’ Home", both: "students’ and parents’ Home", staff: "staff Home", everyone: "everyone’s Home" };

/**
 * An announcement as it is now and as the edit would leave it (the same cleaning the app applies: the message's line breaks and
 * the title's spaces trimmed). Refuses one that was removed or is from an earlier season, and an edit that changes nothing.
 */
async function announcementChange(ctx: QueryCtx, args: Args) {
  const row = await ctx.db.get(args.announcementId as Id<"teamAnnouncements">);
  if (!row || row.archivedAt !== undefined) throw new ConvexError("This announcement was removed. Use announcements.list to see the current ones.");
  if (row.seasonId !== (await activeSeason(ctx))._id) throw new ConvexError("This announcement is from an earlier season. Use announcements.list to see this season's announcements.");
  const title = args.title === undefined ? row.title ?? undefined : String(args.title).trim() || undefined;
  const body = args.body === undefined ? row.body : String(args.body).replace(/\r\n?/g, "\n").trim();
  const audience = (args.audience as string | undefined) ?? row.audience ?? "students";
  const showUntil = args.showUntil === undefined ? row.showUntil : args.showUntil === null ? undefined : args.showUntil as number;
  const change = { title, body, audience: audience as NonNullable<Doc<"teamAnnouncements">["audience"]>, showUntil };
  if (title === (row.title ?? undefined) && body === row.body && audience === (row.audience ?? "students") && showUntil === row.showUntil) throw nothingToChange("Nothing to change: the announcement already says that.");
  // The app's own checks, so an edit it would refuse is refused now and never waits for the Coach.
  if (showUntil !== undefined && showUntil !== row.showUntil) futureShowUntil(showUntil, Date.now());
  if (row.pinned && audience !== (row.audience ?? "students")) await requirePinRoom(ctx, row.seasonId, change.audience, row._id);
  return { row, change };
}

/**
 * Owner decision (December 2, 2026): what a key may send about students. Every read below builds its result field by
 * field from an allow-list: names, subteams and groups, event signups, fees, payments and funds, attendance, FIRST and
 * form status. Never health details (only complete or not), and never phone numbers, emails or home addresses of
 * students, parents, guardians or emergency contacts. Nothing from an app query is passed through whole.
 */
const READ_OPERATIONS: Pick<Registry, Exclude<ReadName, "fundraisers.list" | "fundraisers.get" | "fundraisers.teamLines" | keyof typeof LIST_OPERATIONS | keyof typeof VOLUNTEER_OPERATIONS>> = {
  "roster.list": {
    run: async ({ ctx, actor, args }) => {
      const item = (row: Awaited<ReturnType<typeof directoryRowFor>>) => ({
        studentId: row.studentId, name: row.name, lastName: row.lastName, subteam: row.subteam, secondarySubteam: row.secondarySubteam, leadership: row.leadership,
        travelTeam: row.travelTeam, active: row.active, grade: row.grade, hasAccount: row.connected,
      });
      const terms = searchTerms(args.search);
      if (!terms) return page(await rosterDirectoryFor(ctx, actor, { paginationOpts: pageOptions(args) }), item);
      // A name search looks through the active students (a bounded walk) and shows the same fields as the plain list.
      requireRole(actor, "coach");
      return await scanActiveStudents(ctx, args, pageOptions(args).numItems, async student => studentMatches(student, terms) ? item(await directoryRowFor(ctx, student)) : null);
    },
  },
  "roster.get": {
    run: async ({ ctx, actor, args, now }) => {
      const detail = await rosterDetailFor(ctx, actor, { studentId: args.studentId as Id<"students">, asOf: now });
      const next = detail.nextEvent;
      return {
        studentId: detail.studentId, legalName: detail.legalName, preferredName: detail.preferredName, subteam: detail.subteam, secondarySubteam: detail.secondarySubteam ?? null,
        leadership: detail.leadership ?? false, travelTeam: detail.travelTeam, active: detail.active, roomCategory: detail.roomCategory, profileRevision: detail.profileRevision,
        account: { linkage: detail.account.linkage, access: detail.account.access }, firstRegistrationState: detail.firstRegistrationState,
        permissionForm: { state: detail.permission.state, eventName: detail.permission.eventName },
        nextEvent: next ? { eventId: next.eventId, name: next.name, startsAt: next.startsAt, participation: next.participation, state: next.state, open: next.open } : null,
        parents: detail.parents.map(parent => ({ name: parentDisplayName(parent.name), linked: parent.linked })),
      };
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
  "events.list": {
    run: async ({ ctx, actor }) => {
      requireRole(actor, "coach");
      const rows = await listEventsFor(ctx, actor);
      return { items: rows.map(row => {
        const creator = "createdBy" in row ? row.createdBy : null;
        return { ...eventSummary(row.event as Doc<"events">), createdBy: creator ? { name: usableParentName(creator.name) ?? creator.roleLabel, role: creator.roleLabel } : null };
      }) };
    },
  },
  "events.get": {
    run: async ({ ctx, actor, args }) => {
      const workspace = await eventWorkspaceForActor(ctx, actor, { eventId: args.eventId as Id<"events"> });
      const shifts = workspace.shiftSettings;
      return {
        event: eventSummary(workspace.event), shiftSettings: { shiftsEnabled: shifts.shiftsEnabled, maxShiftsPerStudent: shifts.maxShiftsPerStudent, minShiftsPerStudent: shifts.minShiftsPerStudent, shiftCount: shifts.shiftCount },
        questionCount: workspace.questionCount, reserved: workspace.reserved, available: workspace.available,
        participants: workspace.participants.map(p => ({ studentId: p.studentId, name: p.name, status: p.status, signedUpAt: p.signedUpAt })),
        waitlist: workspace.waitlist.map(p => ({ studentId: p.studentId, name: p.name, signedUpAt: p.signedUpAt })),
        withdrawn: workspace.withdrawn.map(p => ({ studentId: p.studentId, name: p.name, inReview: p.inReview, beingRemoved: p.removedByCoach?.feeCancel === "canceling" })),
        requirements: workspace.requirements.map(r => ({ key: r.key, label: r.label, kind: r.kind ?? "checkoff", dueAt: r.dueAt ?? null })),
      };
    },
  },
  "events.readinessList": {
    run: async ({ ctx, actor, args, now }) => {
      const listed = await readinessEventsListFor(ctx, actor, { asOf: typeof args.asOf === "number" ? args.asOf : now });
      return {
        items: listed.events.map(event => ({
          eventId: event._id, name: event.name, type: event.type, startsAt: event.startsAt, endsAt: event.endsAt, requirements: event.requirements, isPast: event.isPast, hasStudents: event.hasStudents,
        })),
        moreNotListed: listed.more,
      };
    },
  },
  "events.readiness": {
    run: async ({ ctx, actor, args, scopes }) => {
      requireRole(actor, "coach");
      type Cell = { key: string; state: string; text: string };
      type Row = { student: { _id: Id<"students">; legalName: string; preferredName: string }; state?: string; open?: string[]; cells?: Cell[]; participation?: string; permissionStatus?: string; firstRegistrationState?: string | null };
      const result = await eventReadinessFor(ctx, actor, { eventId: args.eventId as Id<"events"> }) as { event: { _id: Id<"events">; name: string }; columns?: { key: string; label: string }[]; counts?: unknown; overall?: unknown; students?: Row[] };
      // Amounts owed are fee data: without Fees read access the Payment cell says only whether it is paid.
      const fees = levelAllows(scopes.fees, "read");
      return {
        event: { eventId: result.event._id, name: result.event.name }, overall: result.overall ?? null, counts: result.counts ?? null,
        columns: (result.columns ?? []).map(column => ({ key: column.key, label: column.label })),
        students: (result.students ?? []).map(row => ({
          studentId: row.student._id, name: row.student.legalName || row.student.preferredName, state: row.state ?? null, open: row.open ?? [], participation: row.participation ?? null,
          permissionStatus: row.permissionStatus ?? null, firstRegistrationState: row.firstRegistrationState ?? null,
          cells: (row.cells ?? []).map(cell => ({ key: cell.key, state: cell.state, text: cell.key === "payment" && !fees ? (cell.state === "done" ? "Paid" : "Payment not complete") : cell.text })),
        })),
      };
    },
  },
  "attendance.month": {
    run: async ({ ctx, actor, args }) => {
      requireRole(actor, "coach");
      const month = await attendanceMonthFor(ctx, actor, { studentId: args.studentId as Id<"students">, year: args.year as number, month: args.month as number });
      return {
        year: month.year, month: month.month, startsAt: month.startsAt, endsAt: month.endsAt, reportsUpdating: month.reportsUpdating,
        summary: { requiredAttended: month.summary.requiredAttended, requiredHeld: month.summary.requiredHeld, buildMinutes: month.summary.buildMinutes, late: month.summary.late, early: month.summary.early },
        events: month.events.map(event => ({
          title: event.title, scheduledStart: event.scheduledStart, scheduledEnd: event.scheduledEnd, kind: event.kind, required: event.required, status: event.status,
          late: event.late, early: event.early, minutes: event.minutes, intervals: event.intervals.map(interval => ({ inAt: interval.inAt, outAt: interval.outAt })), adjustedByCoach: event.adjustedByCoach,
        })),
      };
    },
  },
  "permissions.status": {
    run: async ({ ctx, actor, args }) => {
      requireRole(actor, "coach");
      const workspace = await permissionWorkspaceFor(ctx, actor, { studentId: args.studentId as Id<"students"> });
      // Whether each form is in, and who signed (a name). No health fields and no signing: a key can never sign as a parent.
      return {
        student: { studentId: workspace.student.studentId, legalName: workspace.student.legalName, preferredName: workspace.student.preferredName },
        signingPaused: workspace.signingPaused, signingMode: workspace.signingMode,
        events: workspace.events.map(event => ({ eventId: event.eventId, name: event.name, startsAt: event.startsAt })),
        // The Coach's correction note is free text that can mention health or contacts, so only the fact is sent.
        coverage: workspace.coverage.map(row => ({ eventId: row.eventId, state: row.state, correctionRequested: row.state === "correction", signatureRequestedAt: row.signatureRequestedAt })),
        receipts: workspace.receipts.map(receipt => ({ submissionId: receipt.submissionId, source: receipt.source, signerName: receipt.signerName, signedAt: receipt.signedAt })),
      };
    },
  },
  "rooms.workspace": {
    run: async ({ ctx, actor, args }) => {
      const workspace = await roomWorkspaceFor(ctx, actor, { eventId: args.eventId as Id<"events"> });
      const student = (row: (typeof workspace.students)[number]) => ({ studentId: row.studentId, name: row.name, category: row.category, groupId: row.groupId, requestedAssignment: row.requestedAssignment });
      return {
        event: { eventId: workspace.event._id, name: workspace.event.name, roomDeadline: workspace.event.roomDeadline },
        groups: workspace.groups.map(group => ({ groupId: group._id, name: group.name, category: group.category, finalized: group.finalized, needsReview: group.needsReview, adultFifthException: group.adultFifthException, members: group.members.map(student) })),
        students: workspace.students.map(student),
      };
    },
  },
  "fees.charges": {
    run: async ({ ctx, actor, args }) => {
      const result = await chargesFor(ctx, actor, { studentId: args.studentId as Id<"students">, paginationOpts: pageOptions(args, 25) });
      return { items: result.page.map(charge => ({
        chargeId: charge._id, eventId: charge.eventId ?? null, label: charge.label, category: charge.category ?? null, amountCents: charge.amountCents, adjustedCents: charge.adjustedCents ?? 0,
        cancelledCents: charge.cancelledCents ?? 0, paidCents: charge.appliedCents, dueAt: charge.dueAt ?? null, createdAt: charge.createdAt,
      })), nextCursor: result.isDone ? null : result.continueCursor };
    },
  },
  "fees.owedSummary": {
    run: async ({ ctx, actor, args }) => {
      const owed = await owedSummaryFor(ctx, actor, { studentId: args.studentId as Id<"students"> });
      return { owedCents: owed.owedCents, soonestDueAt: owed.soonestDueAt, soonestDueCents: owed.soonestDueCents };
    },
  },
  "funds.balance": {
    run: async ({ ctx, actor, args }) => {
      await authorizeActor(ctx, actor, args.studentId as Id<"students">, 1);
      const row = await financeRow(ctx, args.studentId as Id<"students">);
      return { state: row.state, unusedPaymentsCents: row.personalAvailableCents, fundraisingCreditCents: row.fundraisingAvailableCents, updatedAt: row.updatedAt };
    },
  },
  // Only complete or not: "confirmed" means a Parent confirmed the health form; anything else is incomplete.
  "health.status": { run: async ({ ctx, actor, args }) => ({ status: (await healthStatusFor(ctx, actor, args.studentId as Id<"students">)) === "confirmed" ? "complete" : "incomplete" }) },
  "announcements.list": {
    run: async ({ ctx, actor }) => {
      const list = await staffAnnouncementsFor(ctx, actor);
      const item = (row: (typeof list.pinned)[number]) => ({ id: row.id, audience: row.audience, title: row.title, body: row.body, authorName: row.authorName, pinned: row.pinned, showUntil: row.showUntil, urgent: row.urgent, createdAt: row.createdAt });
      return { pinned: list.pinned.map(item), notPinned: list.notPinned.map(item) };
    },
  },
};

const OLDER_WRITES: Pick<Registry, "first.verify" | "events.updateSettings" | "announcements.create" | "announcements.update"> = {
  "first.verify": {
    preview: async (ctx, _actor, args) => {
      const name = await studentName(ctx, args.studentId as Id<"students">);
      if ((await firstState(ctx, args.studentId as Id<"students">))?.status === "verified") throw nothingToChange(`Nothing to change: ${name}'s FIRST registration is already verified.`);
      return { summary: `Can I mark ${name}'s FIRST registration verified? (Team invitation accepted and Consent & Release complete in FIRST.)`, note: [], lines: [] };
    },
    fingerprint: async (ctx, args) => {
      const state = await firstState(ctx, args.studentId as Id<"students">);
      return JSON.stringify([state?.status ?? "needsCompletion", state?.revision ?? 0]);
    },
    run: async (ctx, actor, args) => ({ revision: await verifyFirstForActor(ctx, actor, { studentId: args.studentId as Id<"students">, expectedRevision: args.expectedRevision as number, teamAccepted: true, consentRelease: true }) }),
  },
  "events.updateSettings": {
    preview: async (ctx, _actor, args) => {
      const event = await ctx.db.get(args.eventId as Id<"events">);
      if (!event || event.archived) throw new ConvexError("This event is no longer active. It may have moved to Past events. Use events.list to see current events.");
      const changed = settingChanges(event, args);
      const title = `${quoted(event.name)} on ${day(event.startsAt)}`;
      if (!changed.length) throw nothingToChange(`Nothing to change: the settings for ${title} already match.`);
      const lines = changed.map(field => `${SETTING_LABELS[field]}: ${settingText(field, event[field])} → ${settingText(field, args[field])}`);
      return changed.length === 1
        ? { summary: `Can I change ${SETTING_LABELS[changed[0]].toLowerCase()} for ${title} from ${settingText(changed[0], event[changed[0]])} to ${settingText(changed[0], args[changed[0]])}?`, note: [], lines: [] }
        : { summary: `Can I change ${plural(changed.length, "setting")} for ${title}?`, note: [], lines };
    },
    // The preview shows every setting it changes, before and after; this adds whether the event is still current.
    fingerprint: async (ctx, args) => {
      const event = await ctx.db.get(args.eventId as Id<"events">);
      return JSON.stringify(event ? [event.seasonId, event.archived, event.cancelled ?? false, ...SETTING_FIELDS.map(field => event[field] ?? null)] : null);
    },
    run: async (ctx, actor, args) => {
      const event = await ctx.db.get(args.eventId as Id<"events">);
      const changed = event ? settingChanges(event, args) : [];
      if (event && !changed.length) throw nothingToChange("Nothing to change: the settings already match.");
      const change: EventSettingsChange = { eventId: args.eventId as Id<"events"> };
      for (const field of changed) Object.assign(change, { [field]: args[field] });
      await updateEventSettingsForActor(ctx, actor, change);
      return { updated: true };
    },
  },
  "announcements.create": {
    preview: async (_ctx, _actor, args) => {
      const audience = AUDIENCE_LABELS[(args.audience as string | undefined) ?? "students"];
      const title = typeof args.title === "string" ? args.title.trim() : "";
      const where = [
        args.pin ? `It goes to their Inbox and is pinned to their Home${typeof args.showUntil === "number" ? ` until ${day(args.showUntil)}` : ""}.` : "It goes to their Inbox. It is not pinned to Home.",
        args.urgent ? "It is sent as urgent, right away." : "",
      ].filter(Boolean).join(" ");
      return {
        summary: `Can I send this announcement to ${audience}?`,
        note: [where, `${title ? `${title}: ` : ""}${String(args.body).trim()}`],
        lines: [],
      };
    },
    // A new announcement depends on no existing record; the pin limit and the Coach's role are checked when it runs.
    fingerprint: async () => "new",
    run: async (ctx, actor, args) => ({ announcementId: await createAnnouncementFor(ctx, actor, args as NewAnnouncement) }),
  },
  "announcements.update": {
    preview: async (ctx, _actor, args) => {
      const { row, change } = await announcementChange(ctx, args);
      const audience = AUDIENCE_LABELS[change.audience];
      const text = (title: string | undefined, body: string) => `${title ? `${title}: ` : ""}${body}`;
      const lines = [
        ...(change.title !== (row.title ?? undefined) ? [`Title: ${row.title ? quoted(row.title) : "none"} → ${change.title ? quoted(change.title) : "none"}`] : []),
        ...(change.body !== row.body ? [`Message: ${quoted(row.body)} → ${quoted(change.body)}`] : []),
        ...(change.audience !== (row.audience ?? "students") ? [`Audience: ${AUDIENCE_LABELS[row.audience ?? "students"]} → ${audience}`] : []),
        ...(change.showUntil !== (row.showUntil ?? undefined) ? [`Show until: ${row.showUntil === undefined ? "none" : day(row.showUntil)} → ${change.showUntil === undefined ? "none" : day(change.showUntil)}`] : []),
      ];
      // What the edit changes, in the question's own words; a pinned or urgent announcement says so.
      const parts = [change.title !== (row.title ?? undefined) ? "title" : "", change.body !== row.body ? "message" : "", change.showUntil !== (row.showUntil ?? undefined) ? "Show until time" : ""].filter(Boolean);
      const what = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0];
      const asked = change.audience !== (row.audience ?? "students") ? `Can I change who sees this announcement to ${audience}?` : `Can I edit this announcement's ${what}?`;
      const standing = row.pinned ? `This announcement is pinned to ${PINNED_WHERE[change.audience]}${row.urgent ? " and was sent as urgent" : ""}.` : row.urgent ? "This announcement was sent as urgent." : "";
      return {
        summary: [asked, standing, "People who already got it are not sent it again."].filter(Boolean).join(" "),
        note: [`Was: ${quoted(text(row.title ?? undefined, row.body))}`, `Now: ${quoted(text(change.title, change.body))}`],
        lines,
      };
    },
    // The announcement as it is now: any edit, pin change or removal since the Coach saw the question stops the approval.
    fingerprint: async (ctx, args) => {
      const row = await ctx.db.get(args.announcementId as Id<"teamAnnouncements">);
      return JSON.stringify(row ? [row.seasonId, row.updatedAt, row.archivedAt ?? null, row.pinned, row.title ?? null, row.body, row.audience ?? "students", row.showUntil ?? null] : null);
    },
    run: async (ctx, actor, args) => {
      const { row, change } = await announcementChange(ctx, args);
      await updateAnnouncementFor(ctx, actor, { id: row._id, ...(change.title ? { title: change.title } : {}), body: change.body, audience: change.audience, ...(change.showUntil !== undefined ? { showUntil: change.showUntil } : {}) });
      return { announcementId: row._id, updated: true };
    },
  },
};

export const ASSISTANT_REGISTRY: Registry = { ...READ_OPERATIONS, ...LIST_OPERATIONS, ...VOLUNTEER_OPERATIONS, ...OLDER_WRITES, ...FUNDS_OPERATIONS, ...FEES_OPERATIONS, ...ROSTER_OPERATIONS, ...EVENT_OPERATIONS };

export function isReadOperation(name: AssistantOperationName) {
  return ASSISTANT_OPERATIONS[name].access === "read";
}
export function readOperation(name: AssistantOperationName): ReadOperation {
  return ASSISTANT_REGISTRY[name] as ReadOperation;
}
export function writeOperation(name: AssistantOperationName): WriteOperation {
  return ASSISTANT_REGISTRY[name] as WriteOperation;
}
