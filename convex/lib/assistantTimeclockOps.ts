import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { effectiveScopes, emptyAssistantScopes, levelAllows, type AssistantScopes } from "../../shared/assistant-keys";
import { sessionRow, sessionsFor, setRequiredFor } from "../attendanceOperations";
import { setMeetingSubteamsFor } from "../subteamAttendance";
import { createUnscheduledFor, todayEventsFor } from "../timeclock";
import { activeSeason, requireRole } from "./access";
import { appRequestKey, assistantError, nameOf, nothingToChange, page, pageOptions, plural, quoted, type Args, type RunMeta } from "./assistantOpKit";
import type { RegistryPart } from "./assistantOperations";
import { intervalMinutes } from "./attendanceReportView";
import { effectiveIntervalRows } from "./effectiveIntervals";
import { tokenHash } from "./invitationIdentity";
import { currentGroups, meetingFor } from "./subteamAttendance";
import { clockedInNow, sessionStudentsPage } from "./timeclockReads";

/**
 * VenomTime (Timeclock) for assistants: look-ups, starting a one-time event, and marking held meetings Required or Not
 * required. Nothing here may clock anyone in or out, open, extend or end a calendar event, or correct attendance (who was
 * there, or any clock time). Every result is built field by field: never who ran the clock, correction reasons, PIN or
 * console data.
 */

/** A meeting of the active season only; VenomTime keeps earlier seasons out of its own lists. */
async function currentSession(ctx: QueryCtx, sessionId: Id<"timeclockSessions">) {
  const session = await ctx.db.get(sessionId);
  if (!session || session.seasonId !== (await activeSeason(ctx))._id) throw assistantError("not_found", "That VenomTime event isn't in the current season.", "Use timeclock.events to see this season's events.");
  return session;
}

/**
 * What a key may call a VenomTime meeting (`id`: its session, or its row when nobody opened it). Without at least See on Events a
 * key doesn't learn about events that are only in Venom Status: an opened one is "Team meeting", and null says to leave out an
 * unopened one. Every title in an Attendance answer, question or refusal goes through here.
 */
export async function shownTitle(ctx: QueryCtx, scopes: AssistantScopes, title: string, id: string): Promise<string | null> {
  if (levelAllows(scopes.events, "read")) return title;
  const sessionId = ctx.db.normalizeId("timeclockSessions", id), occurrenceId = ctx.db.normalizeId("timeclockOccurrences", id);
  const session = sessionId && await ctx.db.get(sessionId);
  const occurrence = session ? await ctx.db.get(session.occurrenceId) : occurrenceId && await ctx.db.get(occurrenceId);
  if (occurrence?.source !== "app") return title;
  return session ? "Team meeting" : null;
}
/** sessionRow with the title this key may see. */
async function shownRow(ctx: QueryCtx, scopes: AssistantScopes, session: Doc<"timeclockSessions">) {
  const row = await sessionRow(ctx, session);
  return { ...row, title: await shownTitle(ctx, scopes, row.title, session._id) ?? row.title };
}
/** What the key behind a change may see. A key that no longer exists sees nothing. */
async function scopesOf(ctx: QueryCtx, { keyId }: RunMeta): Promise<AssistantScopes> {
  const key = await ctx.db.get(keyId);
  return key ? effectiveScopes(key.scopes) : emptyAssistantScopes();
}

/** Students are listed in id order; the cursor is the last id of the page before. */
function studentAfter(ctx: QueryCtx, cursor: unknown): Id<"students"> | null {
  if (cursor === undefined || cursor === null) return null;
  const id = typeof cursor === "string" && cursor.startsWith("u:") ? ctx.db.normalizeId("students", cursor.slice(2)) : null;
  if (!id) throw assistantError("bad_request", "That cursor isn't from this list.", "Start again without a cursor, then use the nextCursor each page returns.");
  return id;
}

/** The meetings one Required or Not required request names, oldest first; any of another season is not_found. */
async function chosenMeetings(ctx: QueryCtx, args: Args, scopes: AssistantScopes = emptyAssistantScopes()) {
  const rows = [];
  for (const sessionId of args.sessionIds as Id<"timeclockSessions">[]) rows.push(await shownRow(ctx, scopes, await currentSession(ctx, sessionId)));
  return rows.sort((a, b) => a.scheduledStart - b.scheduledStart || a.sessionId.localeCompare(b.sessionId));
}
const requiredWords = (required: boolean) => required ? "Required" : "Not required";
/** "Tue, Nov 10, 2026", in the team's time zone. */
const meetingDay = (at: number) => new Date(at).toLocaleDateString("en-US", { timeZone: "America/Chicago", weekday: "short", year: "numeric", month: "short", day: "numeric" });

/** "A", "A and B" or "A, B and C". */
const andList = (items: string[]) => items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}` : items[0] ?? "";

/** The question the Coach answers names what changes: the one meeting, or the day of each. */
function requiredQuestion(changes: { title: string; scheduledStart: number }[], required: boolean) {
  return changes.length === 1
    ? `Can I mark ${quoted(changes[0].title)} on ${meetingDay(changes[0].scheduledStart)} ${requiredWords(required)}?`
    : `Can I mark ${plural(changes.length, "meeting")} ${requiredWords(required)}: ${andList(changes.map(meeting => meetingDay(meeting.scheduledStart)))}?`;
}

/** What a change to Required means for the students who came and those who didn't. */
function requiredEffect(required: boolean, one: boolean) {
  const they = one ? "It" : "They";
  return required
    ? `${they} will count toward required attendance for every student: attended for those who came, missed for those who didn't.`
    : `${they} will stop counting toward required attendance for every student, both those who came and those who missed, and become ${one ? "an Other meeting" : "Other meetings"}.`;
}

/** The groups a request names, in the app's order; empty means the whole team. */
const groupsIn = (args: Args) => currentGroups((args.subteams as string[] | undefined) ?? []);
const forWords = { everyone: "the whole team", students: "specific students", mentorsOnly: "Mentors only" };
const meetingForWords = (audience: Awaited<ReturnType<typeof meetingFor>>) => audience.forWhom === "subteams" ? andList(audience.subteams) : forWords[audience.forWhom];

/** The meeting whose groups a request changes, with who it is for now and after it. */
async function groupsMeeting(ctx: QueryCtx, args: Args) {
  const session = await currentSession(ctx, args.sessionId as Id<"timeclockSessions">);
  const occurrence = await ctx.db.get(session.occurrenceId);
  return { session, audience: await meetingFor(ctx, session, occurrence), next: await meetingFor(ctx, { ...session, subteams: groupsIn(args) }, occurrence) };
}

const durationMs = (args: Args) => (args.durationMinutes as number) * 60_000;

/** "2 hours", "1 hour 30 minutes" or "45 minutes". */
function lasts(minutes: number) {
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return [hours ? plural(hours, "hour") : "", rest ? plural(rest, "minute") : ""].filter(Boolean).join(" ");
}

/** VenomTime's own messages (apps/timeclock/src/main.tsx) for a refused new event, worded for an assistant and its Coach. */
function refusal(code: string | undefined, limit: number | undefined) {
  switch (code) {
    case "SEASON_TRANSITION": return "The season is being updated, so new VenomTime events are paused. Ask for it again after the Coach finishes the season change.";
    case "UNSCHEDULED_DAY_LIMIT": return `The Coach who owns this key has already created ${limit} unscheduled VenomTime events today, the most one person can create in a day. Use an event that is already under Today's events in VenomTime, or ask another Coach, Mentor or Travel Lead to sign in to VenomTime and create one.`;
    case "UNSCHEDULED_MONTH_LIMIT": return "No more unscheduled VenomTime events can be created this month. A Coach or Travel Lead needs to add this event to the Team Calendar, then choose Refresh Calendar in VenomTime.";
    case "EVENT_TOO_LONG": return `A one-time VenomTime event can last up to ${limit} hours. Choose a shorter length.`;
    case "INVALID_WINDOW": return "That event name or length isn't valid. Send a name of 1 to 160 characters and a whole number of minutes.";
    case "FINISHED": return "The event from this request has already finished, so nothing new was started. Ask the assistant to send a new request.";
    case "KEY_REUSED": return "This request was already used for a different VenomTime event. Ask the assistant to send a new request.";
    default:
      // The code alone, for whoever reads the server log; it means nothing on an approval card.
      console.warn(`createEvent refused with an unknown code: ${code ?? "none"}`);
      return "VenomTime couldn't start the event. Check Today's events in VenomTime, then ask for it again.";
  }
}

/** VenomTime's command key allows only letters, digits, - and _, so the app's retry key for this key's request is hashed. */
const commandKey = async (args: Args, meta: RunMeta) => `assistant-${await tokenHash(appRequestKey(args, meta))}`;

export const TIMECLOCK_OPERATIONS: RegistryPart<"timeclock.today" | "timeclock.clockedIn" | "timeclock.events" | "timeclock.event" | "timeclock.createEvent" | "attendance.setMeetingGroups" | "attendance.setRequired"> = {
  "timeclock.today": {
    run: async ({ ctx, actor, now, scopes }) => {
      requireRole(actor, "coach");
      const { rows } = await clockedInNow(ctx, (await activeSeason(ctx))._id, now);
      const events = await Promise.all((await todayEventsFor(ctx, now)).map(async event => ({ ...event, title: await shownTitle(ctx, scopes, event.title, event.sessionId ?? event.occurrenceId) })));
      return {
        items: events.filter(event => event.title !== null).map(event => ({
          sessionId: event.sessionId, title: event.title, state: event.state, allDay: event.allDay, scheduledStart: event.scheduledStart, scheduledEnd: event.scheduledEnd,
          effectiveEnd: event.effectiveEnd, clockedInCount: rows.filter(row => row.session._id === event.sessionId).length,
        })),
      };
    },
  },
  "timeclock.clockedIn": {
    run: async ({ ctx, actor, now, scopes }) => {
      requireRole(actor, "coach");
      const { rows, truncated } = await clockedInNow(ctx, (await activeSeason(ctx))._id, now);
      const titles = new Map<Id<"timeclockSessions">, string>();
      for (const { session } of rows) if (!titles.has(session._id)) titles.set(session._id, (await shownRow(ctx, scopes, session)).title);
      const items = rows.map(row => ({ studentId: row.student._id, name: nameOf(row.student), sessionId: row.session._id, eventTitle: titles.get(row.session._id)!, clockedInAt: row.inAt }))
        .sort((a, b) => a.clockedInAt - b.clockedInAt || a.name.localeCompare(b.name));
      return { count: items.length, items, moreNotListed: truncated };
    },
  },
  "timeclock.events": {
    run: async ({ ctx, actor, args, scopes }) => {
      const result = await sessionsFor(ctx, actor, pageOptions(args));
      const rows = await Promise.all(result.page.map(async row => ({ ...row, title: await shownTitle(ctx, scopes, row.title, row.sessionId) ?? row.title })));
      return page({ ...result, page: rows }, row => ({
        sessionId: row.sessionId, title: row.title, state: row.state, scheduledStart: row.scheduledStart, scheduledEnd: row.scheduledEnd, effectiveEnd: row.effectiveEnd, needsReview: row.needsReview,
        required: row.required, outreach: row.outreach,
      }));
    },
  },
  "timeclock.event": {
    run: async ({ ctx, actor, args, now, scopes }) => {
      requireRole(actor, "coach");
      const session = await currentSession(ctx, args.sessionId as Id<"timeclockSessions">);
      const { students, isDone } = await sessionStudentsPage(ctx, session._id, studentAfter(ctx, args.cursor), pageOptions(args).numItems);
      const items = [];
      for (const { studentId, corrected } of students) {
        // Coach corrections applied. A visit still open runs to now, and only before the event's end is it "no clock-out yet".
        const visits = (await effectiveIntervalRows(ctx, session, studentId, now)).sort((a, b) => a.inAt - b.inAt);
        items.push({
          studentId, name: nameOf(await ctx.db.get(studentId)),
          intervals: visits.map(visit => ({ inAt: visit.inAt, outAt: visit.open && now < session.effectiveEnd ? null : visit.outAt })),
          totalMinutes: intervalMinutes(visits), adjustedByCoach: corrected,
        });
      }
      return { event: await shownRow(ctx, scopes, session), items, nextCursor: isDone ? null : `u:${students[students.length - 1].studentId}` };
    },
  },
  "timeclock.createEvent": {
    // The event starts when the change is made. Approval rebuilds this text and refuses any difference, so it holds no time.
    preview: async (_ctx, actor, args) => {
      requireRole(actor, "coach");
      const groups = groupsIn(args);
      return {
        summary: `Can I start the one-time VenomTime event ${quoted(args.title)} for ${groups.length ? `${andList(groups)}, lasting ` : ""}${lasts(args.durationMinutes as number)}?`,
        // At most two lines fit in a note.
        note: [`It starts as soon as this is approved, and ${groups.length ? "any student can clock in then" : "students can clock in then"}. It starts as Not required.${groups.length ? ` It counts toward subteam attendance only for students in ${groups.length === 1 ? groups[0] : "those subteams"}.` : ""}`, "Nobody is clocked in or out by this."],
        lines: [],
      };
    },
    // An approval asked for in one season never starts an event in the next; everything else is checked again by `run`.
    fingerprint: async ctx => JSON.stringify((await activeSeason(ctx))._id),
    run: async (ctx, actor, args, meta) => {
      requireRole(actor, "coach");
      const result = await createUnscheduledFor(ctx, actor, { title: String(args.title), durationMs: durationMs(args), subteams: groupsIn(args), key: await commandKey(args, meta) });
      // Thrown, not returned, so a refused event never reaches the Coach and leaves no receipt behind.
      if (!result.ok || !result.sessionId) throw new ConvexError(refusal(result.code, result.limit));
      const session = await currentSession(ctx, result.sessionId);
      const row = await sessionRow(ctx, session);
      return { sessionId: row.sessionId, title: row.title, state: row.state, scheduledStart: row.scheduledStart, scheduledEnd: row.scheduledEnd };
    },
  },
  "attendance.setMeetingGroups": {
    preview: async (ctx, actor, args, meta) => {
      requireRole(actor, "coach");
      const { session, audience, next } = await groupsMeeting(ctx, args);
      const row = await shownRow(ctx, await scopesOf(ctx, meta), session);
      const groups = groupsIn(args), before = meetingForWords(audience), after = meetingForWords(next);
      // A canceled meeting goes on to `run`, so it is refused with the app's own reason.
      if (session.state !== "cancelled" && currentGroups(session.subteams ?? []).join() === groups.join()) throw nothingToChange(`Nothing to change: that meeting is already for ${before}.`);
      return {
        summary: `Can I change who ${quoted(row.title)} on ${meetingDay(row.scheduledStart)} was for, from ${before} to ${after}?`,
        note: [groups.length ? `It will count toward subteam attendance for the students who were in ${groups.length === 1 ? groups[0] : "those subteams"} when it started.` : "It will stop counting toward any subteam's attendance.", "No clock-in or clock-out times change."],
        lines: [`${quoted(row.title)} · ${meetingDay(row.scheduledStart)}${row.state === "open" ? ", in progress" : ""}: ${before} → ${after}`],
      };
    },
    fingerprint: async (ctx, args) => {
      const { session, audience } = await groupsMeeting(ctx, args);
      return JSON.stringify([session.seasonId, session._id, session.state, audience.forWhom, audience.subteams]);
    },
    run: async (ctx, actor, args) => await setMeetingSubteamsFor(ctx, actor, { sessionId: args.sessionId as Id<"timeclockSessions">, subteams: groupsIn(args) }),
  },
  "attendance.setRequired": {
    preview: async (ctx, actor, args, meta) => {
      requireRole(actor, "coach");
      const meetings = await chosenMeetings(ctx, args, await scopesOf(ctx, meta));
      const required = args.required as boolean;
      const changes = meetings.filter(meeting => meeting.required !== required);
      // A canceled meeting goes on to `run`, so it is refused with the app's own reason, not "already Not required".
      if (!changes.length && !meetings.some(meeting => meeting.state === "cancelled")) {
        throw nothingToChange(`Nothing to change: ${meetings.length === 1 ? "that meeting is" : "those meetings are"} already ${requiredWords(required)}.`);
      }
      return {
        summary: requiredQuestion(changes, required),
        note: [requiredEffect(required, changes.length === 1), "No clock-in or clock-out times change."],
        lines: meetings.map(meeting => `${quoted(meeting.title)} · ${meetingDay(meeting.scheduledStart)}${meeting.state === "open" ? ", in progress" : ""}: ${meeting.required === required ? `${requiredWords(required)}, stays the same` : `${requiredWords(meeting.required)} → ${requiredWords(required)}`}`),
      };
    },
    fingerprint: async (ctx, args) => JSON.stringify([(await activeSeason(ctx))._id, (await chosenMeetings(ctx, args)).map(meeting => [meeting.sessionId, meeting.state, meeting.required, meeting.outreach])]),
    run: async (ctx, actor, args, meta) => {
      const scopes = await scopesOf(ctx, meta);
      return await setRequiredFor(ctx, actor, { sessionIds: args.sessionIds as Id<"timeclockSessions">[], required: args.required as boolean }, (title, sessionId) => shownTitle(ctx, scopes, title, sessionId));
    },
  },
};
