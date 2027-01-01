import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { createEventFor, type NewEvent } from "../admin";
import { updateEventDetailsFor } from "../eventCalendar";
import { audienceRemovalPreviewFor, changeAudienceStudentsFor, needsPutBack } from "../eventAudienceEdit";
import { updateShiftSettingsFor } from "../eventShifts";
import { recordRequirementFor } from "../participation";
import { day, dollars, nothingToChange, oneLine, plural, quoted, studentName, studentsOrName, when, type Args } from "./assistantOpKit";
import type { RegistryPart } from "./assistantOperations";
import { countsRequiredLines, countsRequiredNote, requireCountsRequiredAccess } from "./assistantTimeclockOps";
import { connecting, openSessionForEvent } from "./timeclockReads";

/** Events: New event, event details and cancel, Edit students, shift settings and requirement check-offs. */

const VIRTUAL_PLACE = "Virtual (Discord)";
const AUDIENCE_TEXT: Record<string, string> = { everyone: "everyone", subteams: "subteams", students: "specific students" };

async function eventOrThrow(ctx: QueryCtx, eventId: Id<"events">) {
  const event = await ctx.db.get(eventId);
  if (!event || event.archived) throw new ConvexError("This event is no longer active. It may have moved to Past events. Reload to see current events.");
  return event;
}
const eventTitle = (event: Doc<"events">) => `${quoted(event.name)} on ${day(event.startsAt)}`;
/**
 * Until Google confirms the Team Calendar entry chosen for an event, the push of a change could reach an entry whose meeting is
 * running and that VenomTime doesn't know as this event's. So no assistant changes the event until then (in preview and in run).
 */
export function requireConnected(event: Doc<"events">) {
  if (connecting(event)) throw new ConvexError(`${quoted(event.name)} isn't connected to Team Calendar yet, so an assistant can't change it now. A Coach can make this change in Venom Status.`);
}
/**
 * An assistant never clocks anyone out or moves when they are. A later end is passed on to the meeting VenomTime has open, and
 * Coaches are told about any other change, so canceling it or changing its time is refused while it is open, on Team Calendar or
 * not (in preview and in run).
 */
async function requireNotOpenInVenomTime(ctx: QueryCtx, event: Doc<"events">) {
  requireConnected(event);
  if (await openSessionForEvent(ctx, event)) throw new ConvexError(`${quoted(event.name)} is open in VenomTime now, so an assistant can't cancel it or change its time. A Coach can make this change in Venom Status.`);
}
const changesTime = (fields: DetailField[]) => fields.includes("startsAt") || fields.includes("endsAt");
/**
 * The same rule for any event edit. The Calendar push sends the name, place, start and end together, so a new name or place
 * can carry an earlier time change that never reached Team Calendar: the event is not 'synced', or (a repeating-meeting
 * change that failed) its times differ from the open session's. An all-day entry's session has its own window. An event that is
 * not on Team Calendar has no push, and its earlier changes reached VenomTime when they were saved.
 */
async function requireNoClockEffect(ctx: QueryCtx, event: Doc<"events">, changed: DetailField[]) {
  requireConnected(event);
  if (changesTime(changed)) return await requireNotOpenInVenomTime(ctx, event);
  const session = event.calendarChoice ? await openSessionForEvent(ctx, event) : null;
  if (!session) return;
  const newTime = (session.scheduledStart !== event.startsAt || session.scheduledEnd !== event.endsAt) && !(await ctx.db.get(session.occurrenceId))?.allDay;
  if (event.calendarSyncState !== "synced" || newTime) throw new ConvexError(`${quoted(event.name)} is open in VenomTime now, and an earlier change to it hasn't reached Team Calendar yet, so an assistant can't change it now. A Coach can make this change in Venom Status.`);
}
/** The event's own state that every edit depends on: its edit revision and whether it is still current. */
const eventState = (event: Doc<"events"> | null) => event ? [event.calendarRevision ?? 0, event.cancelled ?? false, event.archived, event.seasonId, event.enrollmentState ?? null] : null;
async function names(ctx: QueryCtx, ids: Id<"students">[]) {
  const out = [];
  for (const id of ids) out.push(await studentName(ctx, id));
  return out;
}
/** Students signed up, waiting or on the waitlist: they (and their Parents) hear about a change to the event. */
async function studentsTold(ctx: QueryCtx, eventId: Id<"events">) {
  const rows = await ctx.db.query("participants").withIndex("by_eventId", q => q.eq("eventId", eventId)).take(501);
  return rows.filter(row => row.status === "confirmed" || row.status === "pending" || row.status === "waitlist").length;
}

/** New event's fields for the assistant's choices: never on Team Calendar, with no requirements, shifts or questions yet. */
function newEvent(args: Args): NewEvent {
  const location = args.location as "onsite" | "elsewhere" | "virtual";
  const required = args.required === true;
  return {
    name: String(args.name), type: args.type as NewEvent["type"], startsAt: args.startsAt as number, endsAt: args.endsAt as number,
    ...(location === "onsite" ? { onsite: true } : {}), locationType: location === "virtual" ? "virtual" : "inPerson",
    destination: location === "virtual" ? VIRTUAL_PLACE : typeof args.destination === "string" ? args.destination : "",
    travel: typeof args.travel === "string" && args.travel.trim() ? args.travel : "None",
    overnight: args.overnight === true, roomingEnabled: args.rooming === true, ...(typeof args.roomDeadline === "number" ? { roomDeadline: args.roomDeadline } : {}),
    feeCents: args.feeCents as number, signupMode: required ? "assigned" : args.needsApproval ? "approval" : "open",
    ...(typeof args.capacity === "number" ? { capacity: args.capacity } : {}), ...(typeof args.signupClosesAt === "number" ? { signupClosesAt: args.signupClosesAt } : {}),
    allowWithdrawal: args.allowWithdrawal === true, permissionRequired: args.permissionRequired === true, firstRequired: args.firstRequired === true,
    ...(typeof args.isOutreach === "boolean" ? { isOutreach: args.isOutreach } : {}), ...(typeof args.countsRequired === "boolean" ? { countsRequired: args.countsRequired } : {}),
    requirements: [], calendarChoice: { kind: "none" },
    audienceKind: args.audience as NewEvent["audienceKind"], mandatory: required,
    ...(args.subteams ? { audienceSubteams: args.subteams as string[] } : {}), ...(args.studentIds ? { audienceStudentIds: args.studentIds as Id<"students">[] } : {}),
  };
}

const DETAIL_FIELDS = ["name", "destination", "startsAt", "endsAt"] as const;
type DetailField = (typeof DETAIL_FIELDS)[number];
const DETAIL_LABELS: Record<DetailField, string> = { name: "name", destination: "place", startsAt: "start", endsAt: "end" };
const detailText = (field: DetailField, value: unknown) => field === "startsAt" || field === "endsAt" ? when(value as number) : String(value ?? "").trim() ? quoted(value) : "none";
/** Exact comparison: a time that differs by seconds is still a change, and a match never writes. */
const changedDetails = (event: Doc<"events">, args: Args) => DETAIL_FIELDS.filter(field => args[field] !== undefined && (field === "startsAt" || field === "endsAt" ? args[field] !== event[field] : String(args[field]).trim() !== event[field].trim()));
/** What families and connected systems see from a change to an event's name, place, time or cancellation. */
function changeNotes(event: Doc<"events">, told: number) {
  const consequences = [
    `${told ? `${plural(told, "student")} and their Parents are told` : "Students and Parents who can see it are told"}${event.permissionRequired ? ", and permission forms already signed for it need a new signature" : ""}.`,
    [event.calendarChoice ? "Team Calendar is updated." : "", event.seriesId ? "Only this meeting of the repeating series changes." : ""].filter(Boolean).join(" "),
  ];
  return consequences.filter(Boolean);
}

type ShiftLimit = "maxShiftsPerStudent" | "minShiftsPerStudent";
const limitText = (field: ShiftLimit, value: number | null | undefined) => value === null || value === undefined ? field === "maxShiftsPerStudent" ? "no limit" : "1" : String(value);

export const EVENT_OPERATIONS: RegistryPart<"events.create" | "events.updateDetails" | "events.cancel" | "events.editStudents" | "events.updateShiftSettings" | "events.checkOffRequirement"> = {
  "events.create": {
    preview: async (ctx, _actor, args, meta) => {
      await requireCountsRequiredAccess(ctx, args, meta);
      const fields = newEvent(args);
      const studentNames = fields.audienceStudentIds?.length ? await names(ctx, fields.audienceStudentIds) : [];
      const audience = `${fields.mandatory ? "Required signup" : fields.signupMode === "approval" ? "Optional signup, each one approved," : "Optional signup"} for ${fields.audienceKind === "students" ? studentsOrName(studentNames) : AUDIENCE_TEXT[String(args.audience)]}${fields.audienceSubteams?.length ? ` (${fields.audienceSubteams.join(", ")})` : ""}`;
      const fee = fields.feeCents ? `${fields.mandatory ? "They are signed up and each charged" : "Each student who signs up is charged"} ${dollars(fields.feeCents)}.` : fields.mandatory ? "They are signed up. No fee." : "No fee.";
      // A typed place or transportation is quoted, so it can't pass for the STEM Center or for another line.
      const place = fields.onsite ? "On site (DSHS STEM Center)" : fields.locationType === "virtual" ? VIRTUAL_PLACE : fields.destination.trim() ? quoted(fields.destination) : "not set";
      const travel = typeof args.travel === "string" && args.travel.trim() ? quoted(args.travel) : fields.travel;
      return {
        summary: `Can I create the ${String(args.type)} event ${quoted(fields.name)} on ${when(fields.startsAt)}?`,
        note: [`${countsRequiredNote(args, true, fields.endsAt - fields.startsAt)}${audience}. ${fee}`, "Students and Parents it is for are told. It is not added to Team Calendar."],
        lines: [
          ...(studentNames.length > 1 ? [`Students: ${studentNames.join(", ")}`] : []),
          ...countsRequiredLines(args), `Place: ${place}`, `Ends: ${when(fields.endsAt)}`,
          ...(fields.capacity ? [`Capacity: ${fields.capacity}`] : []),
          ...(fields.signupClosesAt ? [`Signup deadline: ${when(fields.signupClosesAt)}`] : []),
          `Students may withdraw: ${fields.allowWithdrawal ? "yes" : "no"}`,
          `Permission form: ${fields.permissionRequired && fields.locationType !== "virtual" ? "required" : "not required"}`,
          `FIRST registration: ${fields.firstRequired ? "required" : "not required"}`,
          ...(fields.overnight ? [`Overnight${fields.roomingEnabled ? ", students choose rooms" : ""}${fields.roomDeadline ? ` (room deadline ${when(fields.roomDeadline)})` : ""}`] : []),
          ...(fields.locationType !== "virtual" && !fields.onsite ? [`Transportation: ${travel}`] : []),
        ],
      };
    },
    // A new event depends on the chosen students still being on the roster; the app checks everything again when it runs.
    fingerprint: async (ctx, args) => {
      const students = [];
      for (const id of (args.studentIds as Id<"students">[] | undefined) ?? []) { const student = await ctx.db.get(id); students.push([student?.active ?? null, student?.seasonId ?? null]); }
      return JSON.stringify(students);
    },
    run: async (ctx, actor, args, meta) => {
      await requireCountsRequiredAccess(ctx, args, meta);
      return { eventId: await createEventFor(ctx, actor, newEvent(args)) };
    },
  },
  "events.updateDetails": {
    preview: async (ctx, _actor, args) => {
      const event = await eventOrThrow(ctx, args.eventId as Id<"events">);
      const changed = changedDetails(event, args);
      if (!changed.length) throw nothingToChange(`Nothing to change: ${eventTitle(event)} already has these details.`);
      await requireNoClockEffect(ctx, event, changed);
      const one = changed.length === 1 ? changed[0] : null;
      return {
        summary: one
          ? `Can I change the ${DETAIL_LABELS[one]} of ${eventTitle(event)} from ${detailText(one, event[one])} to ${detailText(one, args[one])}?`
          : `Can I change ${plural(changed.length, "detail")} of ${eventTitle(event)}?`,
        note: changeNotes(event, await studentsTold(ctx, event._id)),
        lines: one ? [] : changed.map(field => `${DETAIL_LABELS[field][0].toUpperCase()}${DETAIL_LABELS[field].slice(1)}: ${detailText(field, event[field])} → ${detailText(field, args[field])}`),
      };
    },
    fingerprint: async (ctx, args) => JSON.stringify(eventState(await ctx.db.get(args.eventId as Id<"events">))),
    run: async (ctx, actor, args) => {
      const event = await eventOrThrow(ctx, args.eventId as Id<"events">);
      const changed = changedDetails(event, args);
      if (!changed.length) throw nothingToChange(`Nothing to change: ${eventTitle(event)} already has these details.`);
      await requireNoClockEffect(ctx, event, changed);
      const update = { eventId: event._id, expectedRevision: event.calendarRevision ?? 0 };
      for (const field of changed) Object.assign(update, { [field]: args[field] });
      await updateEventDetailsFor(ctx, actor, update);
      return { changed: true };
    },
  },
  "events.cancel": {
    preview: async (ctx, _actor, args) => {
      const event = await eventOrThrow(ctx, args.eventId as Id<"events">);
      if (event.cancelled) throw nothingToChange(`Nothing to change: ${eventTitle(event)} is already canceled.`);
      await requireNotOpenInVenomTime(ctx, event);
      const told = await studentsTold(ctx, event._id);
      return {
        summary: `Can I cancel ${eventTitle(event)}? ${told ? `${plural(told, "student")} and their Parents will be told.` : "Nobody is signed up yet."}`,
        note: [
          [event.permissionRequired ? "Permission forms for it will need a new signature." : "", event.feeCents > 0 ? "Its fees are not changed; correct them on Money if needed." : ""].filter(Boolean).join(" "),
          [event.calendarChoice ? "Team Calendar is updated." : "", event.seriesId ? "Only this meeting of the repeating series is canceled." : ""].filter(Boolean).join(" "),
        ].filter(Boolean),
        lines: [],
      };
    },
    fingerprint: async (ctx, args) => JSON.stringify(eventState(await ctx.db.get(args.eventId as Id<"events">))),
    run: async (ctx, actor, args) => {
      const event = await eventOrThrow(ctx, args.eventId as Id<"events">);
      if (event.cancelled) throw nothingToChange(`Nothing to change: ${eventTitle(event)} is already canceled.`);
      await requireNotOpenInVenomTime(ctx, event);
      await updateEventDetailsFor(ctx, actor, { eventId: event._id, expectedRevision: event.calendarRevision ?? 0, cancelled: true });
      return { cancelled: true };
    },
  },
  "events.editStudents": {
    preview: async (ctx, actor, args) => {
      const event = await eventOrThrow(ctx, args.eventId as Id<"events">);
      const add = (args.add as Id<"students">[] | undefined) ?? [], remove = (args.remove as Id<"students">[] | undefined) ?? [];
      // Edit students' own review step: its refusal comes back to the assistant now, with the app's message.
      const review = await audienceRemovalPreviewFor(ctx, actor, { eventId: event._id, add, remove, scope: args.scope as "this" | "thisAndFuture" | undefined });
      if (review.refusal) throw new ConvexError(review.refusal);
      const addNames = await names(ctx, add), removeNames = await names(ctx, remove);
      const parts = [addNames.length ? `add ${studentsOrName(addNames)}` : "", removeNames.length ? `remove ${studentsOrName(removeNames)}` : ""].filter(Boolean);
      const moneyRemovals = review.notes.filter(note => note.removal === "money");
      // Students who left this event through a withdrawal are listed again but not signed up (only Put back on event does that).
      const putBack = new Set<Id<"students">>();
      for (const studentId of add) if (await needsPutBack(ctx, event, studentId)) putBack.add(studentId);
      const signedUpNames = addNames.filter((_name, index) => !putBack.has(add[index]));
      const putBackNames = addNames.filter((_name, index) => putBack.has(add[index]));
      const addedNote = [
        signedUpNames.length ? (event.signupMode === "assigned" ? `${signedUpNames.length === addNames.length ? "Added students are" : `${studentsOrName(signedUpNames)} ${signedUpNames.length === 1 ? "is" : "are"}`} signed up${event.feeCents > 0 ? ` and each charged ${dollars(event.feeCents)}` : ""}, and they and their Parents are told.` : "Added students can now sign up, and they and their Parents are told.") : "",
        putBackNames.length ? `${studentsOrName(putBackNames)} left this event through a withdrawal, so they are listed again but not signed up; Put back on event signs them up.` : "",
      ].filter(Boolean).join(" ");
      const meetings = review.meetings > 1 ? ` (${review.meetings} meetings)` : "";
      return {
        summary: `Can I ${parts.join(" and ")} on ${eventTitle(event)}${meetings}?`,
        note: [
          ...(addedNote ? [addedNote] : []),
          ...(moneyRemovals.length ? [`${plural(moneyRemovals.length, "removed student")}'s fees for it are canceled in the background; money already paid goes back to their account, and they and their Parents are told.`] : []),
        ],
        lines: [
          ...addNames.map((name, index) => `Add: ${name}${putBack.has(add[index]) ? " (listed only; needs Put back on event)" : ""}`), ...removeNames.map(name => `Remove: ${name}`),
          ...review.notes.map(note => `${oneLine(note.name)}${note.date ? ` (${note.date})` : ""}: ${note.removal === "money" ? "fee canceled in the background" : "their permission form stays on record"}`),
        ],
      };
    },
    // The removal notes above show money and forms; this adds the event's state and each student's signup status.
    fingerprint: async (ctx, args) => {
      const eventId = args.eventId as Id<"events">;
      const statuses = [];
      for (const studentId of [...((args.add as Id<"students">[] | undefined) ?? []), ...((args.remove as Id<"students">[] | undefined) ?? [])]) {
        const participant = await ctx.db.query("participants").withIndex("by_eventId_and_studentId", q => q.eq("eventId", eventId).eq("studentId", studentId)).first();
        statuses.push(participant?.status ?? null);
      }
      return JSON.stringify([eventState(await ctx.db.get(eventId)), statuses]);
    },
    run: async (ctx, actor, args) => changeAudienceStudentsFor(ctx, actor, { eventId: args.eventId as Id<"events">, add: (args.add as Id<"students">[] | undefined) ?? [], remove: (args.remove as Id<"students">[] | undefined) ?? [], scope: args.scope as "this" | "thisAndFuture" | undefined }),
  },
  "events.updateShiftSettings": {
    preview: async (ctx, _actor, args) => {
      const event = await eventOrThrow(ctx, args.eventId as Id<"events">);
      const lines = [];
      if ((args.shiftsEnabled === true) !== (event.shiftsEnabled ?? false)) lines.push(`Students pick shifts: ${event.shiftsEnabled ? "yes" : "no"} → ${args.shiftsEnabled ? "yes" : "no"}`);
      for (const [field, label] of [["maxShiftsPerStudent", "Most shifts per student"], ["minShiftsPerStudent", "Fewest shifts per student"]] as const) {
        if (args[field] === undefined) continue;
        const before = limitText(field, event[field]), after = limitText(field, args[field] as number | null);
        if (before !== after) lines.push(`${label}: ${before} → ${after}`);
      }
      if (!lines.length) throw nothingToChange(`Nothing to change: the shift settings for ${eventTitle(event)} already match.`);
      return { summary: `Can I change the shift settings for ${eventTitle(event)}?`, note: lines.length <= 2 ? lines : [], lines: lines.length <= 2 ? [] : lines };
    },
    fingerprint: async (ctx, args) => JSON.stringify(eventState(await ctx.db.get(args.eventId as Id<"events">))),
    run: async (ctx, actor, args) => {
      await updateShiftSettingsFor(ctx, actor, { eventId: args.eventId as Id<"events">, shiftsEnabled: args.shiftsEnabled === true, ...(args.maxShiftsPerStudent !== undefined ? { maxShiftsPerStudent: args.maxShiftsPerStudent as number | null } : {}), ...(args.minShiftsPerStudent !== undefined ? { minShiftsPerStudent: args.minShiftsPerStudent as number | null } : {}) });
      return { updated: true };
    },
  },
  "events.checkOffRequirement": {
    preview: async (ctx, _actor, args) => {
      const event = await eventOrThrow(ctx, args.eventId as Id<"events">);
      const key = String(args.key);
      const requirement = key === "first" ? null : await ctx.db.query("requirements").withIndex("by_eventId_and_key", q => q.eq("eventId", event._id).eq("key", key)).unique();
      const label = key === "first" ? "FIRST registration" : requirement?.label ?? key;
      const changing: string[] = [], already: string[] = [];
      for (const studentId of args.studentIds as Id<"students">[]) {
        const done = await ctx.db.query("requirementCompletions").withIndex("by_eventId_and_studentId_and_key", q => q.eq("eventId", event._id).eq("studentId", studentId).eq("key", key)).unique();
        (!!done === (args.complete === true) ? already : changing).push(await studentName(ctx, studentId));
      }
      const state = args.complete ? "done" : "not done";
      if (!changing.length) throw nothingToChange(`Nothing to change: ${quoted(label)} is already ${state} for ${studentsOrName(already)}.`);
      return {
        summary: `Can I mark ${quoted(label)} ${state} for ${studentsOrName(changing)} on ${eventTitle(event)}?`,
        note: already.length ? [`Already ${state} for ${studentsOrName(already)}, so they don't change.`] : [],
        lines: changing.length > 1 ? changing : [],
      };
    },
    // Each student's current mark decides the question; this adds the event's state and the requirement's kind.
    fingerprint: async (ctx, args) => {
      const eventId = args.eventId as Id<"events">;
      const requirement = await ctx.db.query("requirements").withIndex("by_eventId_and_key", q => q.eq("eventId", eventId).eq("key", String(args.key))).unique();
      return JSON.stringify([eventState(await ctx.db.get(eventId)), requirement?.kind ?? null]);
    },
    run: async (ctx, actor, args) => {
      for (const studentId of args.studentIds as Id<"students">[]) {
        try {
          await recordRequirementFor(ctx, actor, { eventId: args.eventId as Id<"events">, studentId, key: String(args.key), complete: args.complete === true });
        } catch (error) {
          if (error instanceof ConvexError && typeof error.data === "string") throw new ConvexError(`${await studentName(ctx, studentId)}: ${error.data}`);
          throw error;
        }
      }
      return { updated: (args.studentIds as Id<"students">[]).length };
    },
  },
};
