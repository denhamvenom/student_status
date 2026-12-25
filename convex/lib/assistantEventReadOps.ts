import type { Doc, Id } from "../_generated/dataModel";
import { archiveDetailFor, archivePageFor } from "../eventArchive";
import { responseQuestionsFor, responseRowFor } from "../eventQuestions";
import { rosterFor } from "../eventShifts";
import { requireRole } from "./access";
import { HIDDEN, hideAnswerContacts, hideContacts } from "./assistantContactMask";
import { page, pageOptions } from "./assistantOpKit";
import type { RegistryPart } from "./assistantOperations";
import type { AnswerValue } from "./eventSignupExtras";

/**
 * Event look-ups for assistants: signup answers, shift signups and Past events.
 * Import only types from ./assistantOperations: it imports values from this module, so a value import back would be a cycle.
 */

/**
 * The event fields an assistant sees: what the Coach's event list shows, without calendar or job bookkeeping.
 * Also used by events.list and events.get (assistantOperations.ts), which is why it lives here.
 */
export function eventSummary(event: Doc<"events">) {
  return {
    eventId: event._id, name: event.name, type: event.type, startsAt: event.startsAt, endsAt: event.endsAt, destination: event.destination,
    locationType: event.locationType ?? "inPerson", cancelled: event.cancelled ?? false, signupMode: event.signupMode, assignmentScope: event.assignmentScope ?? null,
    capacity: event.capacity ?? null, signupClosesAt: event.signupClosesAt ?? null, roomDeadline: event.roomDeadline ?? null, allowWithdrawal: event.allowWithdrawal,
    permissionRequired: event.permissionRequired, overnight: event.overnight, roomingEnabled: event.roomingEnabled, isOutreach: event.isOutreach ?? false,
    feeCents: event.feeCents, audience: event.audienceKind ?? null, audienceSubteams: event.audienceSubteams ?? [], required: event.mandatory ?? false, repeating: event.seriesId !== undefined,
    seriesId: event.seriesId ?? null, meetingDate: event.seriesOccurrenceKey ?? null,
  };
}

const HIDDEN_NOTE = "Phone numbers and emails typed by people are shown as [hidden]. Some other long numbers may be hidden too.";

/** Hides contacts in the typed text of one result, and remembers whether anything was hidden so the result can say so. */
function contactMask() {
  let hidden = false;
  const apply = <T,>(value: T, mask: (value: T) => T) => {
    const masked = mask(value);
    if (JSON.stringify(masked) !== JSON.stringify(value)) hidden = true;
    return masked;
  };
  return {
    text: (value: string) => apply(value, hideContacts),
    answer: (value: AnswerValue) => apply(value, hideAnswerContacts),
    note: () => hidden ? { note: HIDDEN_NOTE } : {},
  };
}

/** Every operation is the app's own Coach view (its rule code, run as the key's Coach) cut down to the fields named here. */
export const EVENT_READ_OPERATIONS: RegistryPart<"events.signupAnswers" | "events.shiftSignups" | "events.pastList" | "events.pastGet"> = {
  "events.signupAnswers": {
    run: async ({ ctx, actor, args }) => {
      requireRole(actor, "coach");
      const { event, questions } = await responseQuestionsFor(ctx, actor, { eventId: args.eventId as Id<"events"> });
      const mask = contactMask();
      const shown = questions.map(q => ({ questionId: q.questionId, question: mask.text(q.prompt), kind: q.kind, options: q.options?.map(mask.text) ?? null, required: q.required, archived: q.archived }));
      // Paged over the event's signups, so a big event never comes back all at once. Withdrawn and inactive students leave a page short.
      const signups = await ctx.db.query("participants").withIndex("by_eventId", q => q.eq("eventId", event._id)).paginate(pageOptions(args));
      const items = [];
      for (const signup of signups.page) {
        const row = await responseRowFor(ctx, signup);
        if (row) items.push({ studentId: row.studentId, name: row.name, status: row.status, answers: row.answers.map(a => ({ questionId: a.questionId, answer: mask.answer(a.value) })) });
      }
      return { event: { eventId: event._id, name: event.name }, questions: shown, items, nextCursor: signups.isDone ? null : signups.continueCursor, ...mask.note() };
    },
  },
  "events.shiftSignups": {
    run: async ({ ctx, actor, args }) => {
      requireRole(actor, "coach");
      const { event, shifts, needsShifts } = await rosterFor(ctx, actor, { eventId: args.eventId as Id<"events"> });
      const mask = contactMask();
      return {
        event: { eventId: event._id, name: event.name },
        shifts: shifts.map(s => ({ shiftId: s.shiftId, label: s.label === null ? null : mask.text(s.label), startsAt: s.startsAt, endsAt: s.endsAt, capacity: s.capacity, students: s.students.map(student => ({ studentId: student.studentId, name: student.name })) })),
        needsShifts: needsShifts.map(student => ({ studentId: student.studentId, name: student.name, shiftCount: student.shiftCount })),
        shiftsEnabled: event.shiftsEnabled ?? false,
        ...mask.note(),
      };
    },
  },
  "events.pastList": {
    run: async ({ ctx, actor, args }) => {
      requireRole(actor, "coach");
      return page(await archivePageFor(ctx, actor, { paginationOpts: pageOptions(args) }), event => ({ ...eventSummary(event), seasonName: event.seasonName }));
    },
  },
  "events.pastGet": {
    run: async ({ ctx, actor, args }) => {
      requireRole(actor, "coach");
      const detail = await archiveDetailFor(ctx, actor, { eventId: args.eventId as Id<"events">, paginationOpts: pageOptions(args) });
      const signups = page(detail.participants, p => ({ studentId: p.studentId, name: p.name, status: p.status }));
      const mask = contactMask();
      // Requirement instructions, links and notes are free text that can hold contacts, so they are not sent.
      const requirements = detail.requirements.map(r => {
        const label = mask.text(r.label);
        // The short name is made from the label, so it can repeat what was hidden there (an email no longer looks like one).
        return { key: label === r.label ? mask.text(r.key) : HIDDEN, label, kind: r.kind ?? "checkoff", dueAt: r.dueAt ?? null };
      });
      return { event: { ...eventSummary(detail.event), seasonName: detail.seasonName }, requirements, ...signups, ...mask.note() };
    },
  },
};
