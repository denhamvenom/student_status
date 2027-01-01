import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { ASSISTANT_REQUEST_SUMMARY, type AssistantRequestStatusName } from "../../shared/assistant-keys";
import { activeSeason, requireRole } from "./access";
import { assistantError, plural, type Args } from "./assistantOpKit";
import { enrollmentPending } from "./eventEnrollmentState";
import { coverageFor, permissionAccepted } from "./permissionCoverage";
import { formatChicagoDay } from "./reminderSchedule";
import { owedSummaryFor } from "../financeDetails";
import { healthStatusFor } from "../workflowSummaries";
import type { RegistryPart } from "./assistantOperations";

/**
 * Team-wide lists for assistants (owner decision, December 8, 2026), so one call replaces paging the roster and asking about
 * each student: who owes, which permission forms are missing, whose health information is incomplete, and this connection's own
 * requests. Each one reuses the app's own helper for its numbers and returns only the fields named here.
 */

/** Active students looked at in one call; a call that reaches it returns what it found and a cursor to continue. */
const SCAN_CAP = 200;
const PAGE_MAX = 50;
const pageSize = (args: Args) => typeof args.limit === "number" ? Math.min(args.limit, PAGE_MAX) : 25;

const badCursor = () => assistantError("bad_request", "That cursor isn't from this list.", "Start again without a cursor, then use the nextCursor each page returns.");

/** The words of a name search, lower case; null when there is no search. */
export function searchTerms(raw: unknown): string[] | null {
  if (typeof raw !== "string") return null;
  const terms = raw.toLocaleLowerCase("en-US").split(/\s+/).filter(Boolean);
  return terms.length ? terms : null;
}

/** Whether every word of the search is part of one of the student's names (legal, preferred, first or last), any capitalization. */
export function studentMatches(student: Doc<"students">, terms: string[]) {
  const names = [student.legalName, student.preferredName, student.firstName, student.lastName].filter(Boolean).join(" ").toLocaleLowerCase("en-US");
  return terms.every(term => names.includes(term));
}

/**
 * Walks this season's active students in the order they were added, keeping what `pick` returns, until `limit` are kept or
 * SCAN_CAP students were looked at. The cursor is where the walk stopped, so every page is bounded and no student is skipped.
 */
export async function scanActiveStudents<T>(ctx: QueryCtx, args: Args, limit: number, pick: (student: Doc<"students">) => Promise<T | null> | T | null) {
  const season = await activeSeason(ctx);
  let after = 0;
  if (typeof args.cursor === "string") {
    const match = /^t:(\d+(?:\.\d+)?)$/.exec(args.cursor);
    if (!match) throw badCursor();
    after = Number(match[1]);
  }
  const items: T[] = [];
  let scanned = 0, last: Doc<"students"> | null = null, more = false;
  for await (const student of ctx.db.query("students").withIndex("by_seasonId_and_active", q => q.eq("seasonId", season._id).eq("active", true).gt("_creationTime", after))) {
    if (items.length >= limit || scanned >= SCAN_CAP) { more = true; break; }
    scanned++; last = student;
    const item = await pick(student);
    if (item !== null) items.push(item);
  }
  return { items, nextCursor: more && last ? `t:${last._creationTime}` : null };
}

/** A position cursor ("o:<number kept so far>") for lists built in memory from a bounded read. */
export function offsetOf(cursor: unknown) {
  if (cursor === undefined || cursor === null) return 0;
  const match = typeof cursor === "string" ? /^o:(\d+)$/.exec(cursor) : null;
  if (!match) throw badCursor();
  return Number(match[1]);
}

const PERMISSION_EVENTS_CAP = 8;
const PARTICIPANTS_CAP = 200;
const UPCOMING_SCAN = 400;
/** Events that started up to this long ago are looked at, so one in progress (started, not ended) counts as upcoming. */
const IN_PROGRESS_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
/** Students named in a note when some could not be checked. */
const NAMED_IN_NOTE = 10;

type MissingRow = { studentId: Doc<"students">["_id"]; name: string; eventId: Doc<"events">["_id"]; eventName: string; eventStartsAt: number; status: "notSigned" | "inReview" | "needsCorrection" };

const REQUEST_SCAN = 40;
const REQUEST_STATUSES: readonly AssistantRequestStatusName[] = ["pending", "approved", "denied", "expired", "failed", "done"];

/** A request as check_request returns it (a waiting one past its time reads as expired), with its one-sentence summary. */
function requestItem(row: Doc<"assistantRequests">, now: number) {
  const status: AssistantRequestStatusName = row.status === "pending" && row.expiresAt <= now ? "expired" : row.status;
  return {
    requestId: row._id, operation: row.operation, status, summary: ASSISTANT_REQUEST_SUMMARY[status], preview: row.preview, previewNote: row.previewNote ?? [], previewLines: row.previewLines ?? [],
    createdAt: row.createdAt, expiresAt: row.expiresAt, decidedAt: row.decidedAt ?? null, result: row.resultJson ? JSON.parse(row.resultJson) as unknown : null, failureMessage: row.failureMessage ?? null,
  };
}

export const LIST_OPERATIONS: RegistryPart<"fees.whoOwes" | "permissions.missing" | "health.incomplete" | "requests.list"> = {
  "fees.whoOwes": {
    run: async ({ ctx, actor, args }) => {
      requireRole(actor, "coach");
      // The same Balance due summary the app shows for one student, so these numbers match it exactly.
      // One student's summary that can't be worked out is skipped and named, so it doesn't fail the whole page.
      const notChecked: { studentId: Doc<"students">["_id"]; name: string }[] = [];
      const result = await scanActiveStudents(ctx, args, pageSize(args), async student => {
        const name = student.legalName || student.preferredName;
        let owed: Awaited<ReturnType<typeof owedSummaryFor>>;
        try { owed = await owedSummaryFor(ctx, actor, { studentId: student._id }); } catch { notChecked.push({ studentId: student._id, name }); return null; }
        return owed.owedCents > 0 ? { studentId: student._id, name, owedCents: owed.owedCents, oldestDueAt: owed.soonestDueAt } : null;
      });
      if (!notChecked.length) return result;
      const named = notChecked.slice(0, NAMED_IN_NOTE).map(student => student.name).join(", ");
      return { ...result, notChecked, note: `Venom Status couldn't work out the Balance due for ${plural(notChecked.length, "student")} (${named}${notChecked.length > NAMED_IN_NOTE ? ", and others" : ""}), so ${notChecked.length === 1 ? "that student is" : "those students are"} not in the list. Check ${notChecked.length === 1 ? "that student" : "them"} in Venom Status on Money.` };
    },
  },
  "health.incomplete": {
    run: async ({ ctx, actor, args }) => {
      requireRole(actor, "coach");
      // Only complete or not, as health.status says it: never any detail.
      return await scanActiveStudents(ctx, args, pageSize(args), async student =>
        (await healthStatusFor(ctx, actor, student._id)) === "confirmed" ? null : { studentId: student._id, name: student.legalName || student.preferredName, status: "incomplete" as const });
    },
  },
  "permissions.missing": {
    run: async ({ ctx, actor, args, now }) => {
      requireRole(actor, "coach");
      const season = await activeSeason(ctx);
      const limit = pageSize(args), offset = offsetOf(args.cursor);
      let events: Doc<"events">[];
      let notListed = 0;
      // The last start time looked at, when there were more events than one call looks at.
      let scanCutAt: number | null = null;
      if (args.eventId) {
        const event = await ctx.db.get(args.eventId as Id<"events">);
        if (!event || event.seasonId !== season._id || event.archived) throw assistantError("not_found", "That event isn't a current event this season.", "Use events.list to find the event's id.");
        // Two different reasons, two different messages.
        if (event.cancelled) return { events: [], items: [], nextCursor: null, note: `${event.name} is canceled, so no one is missing a permission form for it.` };
        if (!event.permissionRequired) return { events: [], items: [], nextCursor: null, note: `${event.name} doesn't need a permission form, so no one is missing one.` };
        events = [event];
      } else {
        // Upcoming events and any in progress (started, not ended) that need a form, soonest first.
        const read = await ctx.db.query("events").withIndex("by_seasonId_and_archived_and_startsAt", q => q.eq("seasonId", season._id).eq("archived", false).gte("startsAt", now - IN_PROGRESS_LOOKBACK_MS)).take(UPCOMING_SCAN + 1);
        const nearby = read.slice(0, UPCOMING_SCAN);
        if (read.length > UPCOMING_SCAN) scanCutAt = nearby[nearby.length - 1].startsAt;
        const needing = nearby.filter(event => !event.cancelled && event.permissionRequired && !enrollmentPending(event) && event.endsAt >= now);
        events = needing.slice(0, PERMISSION_EVENTS_CAP);
        notListed = needing.length - events.length;
      }
      // Confirmed signups whose form is not accepted, as the app's readiness reads it; stops once this page and one more are found.
      const found: MissingRow[] = [];
      const checked: { eventId: Doc<"events">["_id"]; name: string; startsAt: number; allSignupsChecked: boolean }[] = [];
      let notCheckedYet: { eventId: Doc<"events">["_id"]; name: string }[] = [];
      const overCap: string[] = [];
      let more = false;
      for (const [index, event] of events.entries()) {
        const participants = await ctx.db.query("participants").withIndex("by_eventId_and_status", q => q.eq("eventId", event._id).eq("status", "confirmed")).take(PARTICIPANTS_CAP + 1);
        const hitCap = participants.length > PARTICIPANTS_CAP;
        if (hitCap) overCap.push(event.name);
        checked.push({ eventId: event._id, name: event.name, startsAt: event.startsAt, allSignupsChecked: !hitCap });
        const rows: MissingRow[] = [];
        for (const participant of participants.slice(0, PARTICIPANTS_CAP)) {
          const student = await ctx.db.get(participant.studentId);
          if (!student || !student.active || student.seasonId !== season._id) continue;
          if (await permissionAccepted(ctx, student._id, event._id)) continue;
          const coverage = await coverageFor(ctx, student._id, event._id);
          rows.push({ studentId: student._id, name: student.legalName || student.preferredName, eventId: event._id, eventName: event.name, eventStartsAt: event.startsAt, status: coverage?.state === "pending" ? "inReview" : coverage?.state === "correction" ? "needsCorrection" : "notSigned" });
        }
        rows.sort((a, b) => a.name.localeCompare(b.name));
        found.push(...rows);
        if (found.length > offset + limit) { more = true; notCheckedYet = events.slice(index + 1).map(next => ({ eventId: next._id, name: next.name })); break; }
      }
      const notes = [
        overCap.length ? `${overCap.join(", ")} ${overCap.length === 1 ? "has" : "have"} more than ${PARTICIPANTS_CAP} confirmed signups, so only the first ${PARTICIPANTS_CAP} were checked.` : "",
        notListed > 0 ? `${plural(notListed, "more upcoming event")} that need${notListed === 1 ? "s" : ""} a permission form ${notListed === 1 ? "was" : "were"} not checked. Pass eventId to check another event.` : "",
        scanCutAt !== null ? `Only the first ${UPCOMING_SCAN} upcoming events were looked at, so an event after ${formatChicagoDay(scanCutAt)} that needs a permission form is not included. Pass eventId to check it.` : "",
      ].filter(Boolean);
      return {
        events: checked, ...(notCheckedYet.length ? { eventsNotCheckedYet: notCheckedYet } : {}),
        items: found.slice(offset, offset + limit), nextCursor: more ? `o:${offset + limit}` : null,
        ...(notes.length ? { note: notes.join(" ") } : {}),
      };
    },
  },
  "requests.list": {
    // Only this key's own requests: the index is keyed by the key making the call, never by anything the caller sends.
    run: async ({ ctx, args, keyId, now }) => {
      const status = (typeof args.status === "string" && (REQUEST_STATUSES as readonly string[]).includes(args.status) ? args.status : "pending") as AssistantRequestStatusName;
      const limit = typeof args.limit === "number" ? Math.min(args.limit, 25) : 10;
      const byStatus = async (stored: AssistantRequestStatusName) => await ctx.db.query("assistantRequests").withIndex("by_keyId_and_status", q => q.eq("keyId", keyId).eq("status", stored)).order("desc").take(REQUEST_SCAN);
      let rows: Doc<"assistantRequests">[];
      if (status === "pending") rows = (await byStatus("pending")).filter(row => row.expiresAt > now);
      else if (status === "expired") rows = [...await byStatus("expired"), ...(await byStatus("pending")).filter(row => row.expiresAt <= now)].sort((a, b) => b.createdAt - a.createdAt);
      else rows = await byStatus(status);
      return { items: rows.slice(0, limit).map(row => requestItem(row, now)), more: rows.length > limit };
    },
  },
};
