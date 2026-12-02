import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { createEventFor, type NewEvent } from "../admin";
import { updateEventDetailsFor } from "../eventCalendar";
import { audienceRemovalPreviewFor, changeAudienceStudentsFor } from "../eventAudienceEdit";
import { updateShiftSettingsFor } from "../eventShifts";
import { recordRequirementFor } from "../participation";
import { dollars, plural, studentName, when, type Args } from "./assistantOpKit";
import type { RegistryPart } from "./assistantOperations";

/** Events: New event, event details and cancel, Edit students, shift settings and requirement check-offs. */

const VIRTUAL_PLACE = "Virtual (Discord)";
const AUDIENCE_TEXT: Record<string, string> = { everyone: "Everyone", subteams: "Subteams", students: "Specific students", mentorsOnly: "Mentors only" };

async function eventOrThrow(ctx: QueryCtx, eventId: Id<"events">) {
  const event = await ctx.db.get(eventId);
  if (!event) throw new ConvexError("This event is no longer active. It may have moved to Past events. Reload to see current events.");
  return event;
}
const eventTitle = (event: Doc<"events">) => `${event.name} (${when(event.startsAt)})`;
/** The event's own state that every edit depends on: its edit revision and whether it is still current. */
const eventState = (event: Doc<"events"> | null) => event ? [event.calendarRevision ?? 0, event.cancelled ?? false, event.archived, event.seasonId, event.enrollmentState ?? null] : null;
async function names(ctx: QueryCtx, ids: Id<"students">[]) {
  const out = [];
  for (const id of ids) out.push(await studentName(ctx, id));
  return out;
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
    ...(typeof args.isOutreach === "boolean" ? { isOutreach: args.isOutreach } : {}),
    requirements: [], calendarChoice: { kind: "none" },
    audienceKind: args.audience as NewEvent["audienceKind"], mandatory: required,
    ...(args.subteams ? { audienceSubteams: args.subteams as string[] } : {}), ...(args.studentIds ? { audienceStudentIds: args.studentIds as Id<"students">[] } : {}),
  };
}

const DETAIL_FIELDS = ["name", "destination", "startsAt", "endsAt"] as const;
type DetailField = (typeof DETAIL_FIELDS)[number];
const DETAIL_LABELS: Record<DetailField, string> = { name: "Name", destination: "Place", startsAt: "Starts", endsAt: "Ends" };
const detailText = (field: DetailField, value: unknown) => field === "startsAt" || field === "endsAt" ? when(value as number) : String(value ?? "").trim() || "none";
const changedDetails = (event: Doc<"events">, args: Args) => DETAIL_FIELDS.filter(field => args[field] !== undefined && detailText(field, args[field]) !== detailText(field, event[field]));

type ShiftLimit = "maxShiftsPerStudent" | "minShiftsPerStudent";
const limitText = (field: ShiftLimit, value: number | null | undefined) => value === null || value === undefined ? field === "maxShiftsPerStudent" ? "no limit" : "1" : String(value);

export const EVENT_OPERATIONS: RegistryPart<"events.create" | "events.updateDetails" | "events.cancel" | "events.editStudents" | "events.updateShiftSettings" | "events.checkOffRequirement"> = {
  "events.create": {
    preview: async (ctx, _actor, args) => {
      const fields = newEvent(args);
      const audience = [AUDIENCE_TEXT[String(args.audience)], fields.mandatory ? "required" : fields.signupMode === "approval" ? "optional, each signup approved" : "optional"].join(", ");
      const place = fields.onsite ? "On site (DSHS STEM Center)" : fields.destination || "not set";
      const lines = [
        `Who: ${audience}${fields.audienceSubteams?.length ? ` (${fields.audienceSubteams.join(", ")})` : ""}`,
        ...(fields.audienceStudentIds?.length ? [`Students: ${(await names(ctx, fields.audienceStudentIds)).join(", ")}`] : []),
        `Place: ${place}`,
        `Fee: ${fields.feeCents ? dollars(fields.feeCents) : "none"}`,
        ...(fields.capacity ? [`Capacity: ${fields.capacity}`] : []),
        ...(fields.signupClosesAt ? [`Signup deadline: ${when(fields.signupClosesAt)}`] : []),
        `Students may withdraw: ${fields.allowWithdrawal ? "yes" : "no"}`,
        `Permission form: ${fields.permissionRequired && fields.locationType !== "virtual" ? "required" : "not required"}`,
        `FIRST registration: ${fields.firstRequired ? "required" : "not required"}`,
        ...(fields.overnight ? [`Overnight${fields.roomingEnabled ? ", students choose rooms" : ""}${fields.roomDeadline ? ` (room deadline ${when(fields.roomDeadline)})` : ""}`] : []),
        ...(fields.locationType !== "virtual" && !fields.onsite ? [`Transportation: ${fields.travel}`] : []),
        "Not added to Team Calendar.",
      ];
      return { summary: `Create the ${String(args.type)} event "${fields.name.trim()}", ${when(fields.startsAt)} to ${when(fields.endsAt)}.`, lines };
    },
    // A new event depends on the chosen students still being on the roster; the app checks everything again when it runs.
    fingerprint: async (ctx, args) => {
      const students = [];
      for (const id of (args.studentIds as Id<"students">[] | undefined) ?? []) { const student = await ctx.db.get(id); students.push([student?.active ?? null, student?.seasonId ?? null]); }
      return JSON.stringify(students);
    },
    run: async (ctx, actor, args) => ({ eventId: await createEventFor(ctx, actor, newEvent(args)) }),
  },
  "events.updateDetails": {
    preview: async (ctx, _actor, args) => {
      const event = await eventOrThrow(ctx, args.eventId as Id<"events">);
      const changed = changedDetails(event, args);
      if (!changed.length) return { summary: `No change to ${eventTitle(event)}: the details already match.`, lines: [] };
      return {
        summary: `Change ${plural(changed.length, "detail")} of ${eventTitle(event)}. Students and Parents are told about the change.`,
        lines: [
          ...changed.map(field => `${DETAIL_LABELS[field]}: ${detailText(field, event[field])} → ${detailText(field, args[field])}`),
          ...(event.permissionRequired ? ["Permission forms already signed for this event will need a new signature."] : []),
          ...(event.seriesId ? ["Only this meeting of the repeating series changes."] : []),
        ],
      };
    },
    fingerprint: async (ctx, args) => JSON.stringify(eventState(await ctx.db.get(args.eventId as Id<"events">))),
    run: async (ctx, actor, args) => {
      const event = await eventOrThrow(ctx, args.eventId as Id<"events">);
      const changed = changedDetails(event, args);
      if (!changed.length) return { changed: false };
      const update = { eventId: event._id, expectedRevision: event.calendarRevision ?? 0 };
      for (const field of changed) Object.assign(update, { [field]: args[field] });
      await updateEventDetailsFor(ctx, actor, update);
      return { changed: true };
    },
  },
  "events.cancel": {
    preview: async (ctx, _actor, args) => {
      const event = await eventOrThrow(ctx, args.eventId as Id<"events">);
      if (event.cancelled) throw new ConvexError("This event is already canceled.");
      return {
        summary: `Cancel ${eventTitle(event)}. Students and Parents are told.`,
        lines: [
          ...(event.permissionRequired ? ["Permission forms for this event will need a new signature."] : []),
          ...(event.feeCents > 0 ? ["Fees for this event are not changed. Correct them on Money if needed."] : []),
          ...(event.seriesId ? ["Only this meeting of the repeating series is canceled."] : []),
        ],
      };
    },
    fingerprint: async (ctx, args) => JSON.stringify(eventState(await ctx.db.get(args.eventId as Id<"events">))),
    run: async (ctx, actor, args) => {
      const event = await eventOrThrow(ctx, args.eventId as Id<"events">);
      if (event.cancelled) throw new ConvexError("This event is already canceled.");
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
      const charged = event.signupMode === "assigned" && event.feeCents > 0 ? `, signed up and charged ${dollars(event.feeCents)}` : event.signupMode === "assigned" ? ", signed up" : "";
      const notes = review.notes.map(note => `${note.name}${note.date ? ` (${note.date})` : ""}: ${note.removal === "money" ? `their ${note.fee === "payment" ? "fee, with money already paid," : "fee"} is canceled in the background; money paid goes back to their account` : "their permission form stays on record"}`);
      const meetings = review.meetings > 1 ? ` on ${review.meetings} meetings` : "";
      return {
        summary: `Change the students on ${eventTitle(event)}${meetings}: add ${add.length}, remove ${remove.length}.`,
        lines: [...(await names(ctx, add)).map(name => `Add: ${name}${charged}`), ...(await names(ctx, remove)).map(name => `Remove: ${name}`), ...notes],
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
      return lines.length ? { summary: `Change shift settings for ${eventTitle(event)}.`, lines } : { summary: `No shift settings change for ${eventTitle(event)}: they already match.`, lines: [] };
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
      const lines = [];
      for (const studentId of args.studentIds as Id<"students">[]) {
        const done = await ctx.db.query("requirementCompletions").withIndex("by_eventId_and_studentId_and_key", q => q.eq("eventId", event._id).eq("studentId", studentId).eq("key", key)).unique();
        lines.push(`${await studentName(ctx, studentId)}: ${done ? "done" : "not done"} → ${args.complete ? "done" : "not done"}`);
      }
      return { summary: `Mark "${label}" ${args.complete ? "done" : "not done"} for ${plural(lines.length, "student")} on ${eventTitle(event)}.`, lines };
    },
    // Each student's current mark is in the lines; this adds the event's state and the requirement's kind.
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
