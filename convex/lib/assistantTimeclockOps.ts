import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { isShortMeeting, SHORT_LATER_WARNING, shortMeetingWarning } from "../../shared/short-meetings";
import { effectiveScopes, emptyAssistantScopes, levelAllows, type AssistantScopes } from "../../shared/assistant-keys";
import { longDate, seriesSplits } from "../eventSeries";
import { sessionRow, sessionsFor, setRequiredFor } from "../attendanceOperations";
import { eventFollowingGroups, titleShownInApp } from "./createEventCore";
import { requiredWith, setMeetingSubteamsFor } from "../subteamAttendance";
import { requiredDetailsFor, requiredPlan, scopeFacts, setRequiredChoiceFor, type RequiredScope } from "../requiredMeetings";
import { createUnscheduledFor, todayEventsFor } from "../timeclock";
import { activeSeason, requireRole, type AppUser } from "./access";
import { appRequestKey, assistantError, nameOf, nothingToChange, page, pageOptions, plural, quoted, type Args, type RunMeta } from "./assistantOpKit";
import type { RegistryPart } from "./assistantOperations";
import { intervalMinutes } from "./attendanceReportView";
import { effectiveIntervalRows } from "./effectiveIntervals";
import { tokenHash } from "./invitationIdentity";
import { currentGroups, meetingFor } from "./subteamAttendance";
import { SHORT_SUBTEAM_MEETING, SUBTEAM_COUNTS_FROM_MS, tooShortForSubteams } from "./timeclock";
import { isOneWay, needsSaving, withChoiceFrom, wouldChange, type MeetingFacts, type Shown } from "./requiredChoice";
import { clockedInNow, sessionStudentsPage } from "./timeclockReads";

/**
 * VenomTime (Timeclock) for assistants: look-ups, starting a one-time event, choosing which meetings are Required or Not
 * required, and correcting which subteams a held meeting was for. Nothing here may clock anyone in or out, open, extend or end a calendar event, or correct attendance (who was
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
 * unopened one. A meeting started on VenomTime keeps the name typed there; a name given to it in Venom Status is hidden the same way. Every title in an Attendance answer, question or refusal goes through here.
 */
export const shownTitle = async (ctx: QueryCtx, scopes: AssistantScopes, title: string, id: string) => (await shownAs(ctx, scopes, title, id)).name;
/** shownTitle, and whether the event is hidden from this key: then it isn't told who the event is for either. */
async function shownAs(ctx: QueryCtx, scopes: AssistantScopes, title: string, id: string): Promise<Shown> {
  if (levelAllows(scopes.events, "read")) return { name: title, hidden: false };
  const sessionId = ctx.db.normalizeId("timeclockSessions", id), occurrenceId = ctx.db.normalizeId("timeclockOccurrences", id);
  const session = sessionId && await ctx.db.get(sessionId);
  const occurrence = session ? await ctx.db.get(session.occurrenceId) : occurrenceId && await ctx.db.get(occurrenceId);
  if (occurrence?.source !== "app" && !occurrence?.renamedInApp) return { name: title, hidden: false };
  return { name: session ? "Team meeting" : null, hidden: true };
}
/** sessionRow with the title this key may see. */
async function shownRow(ctx: QueryCtx, scopes: AssistantScopes, session: Doc<"timeclockSessions">) {
  const row = await sessionRow(ctx, session), { name, hidden } = await shownAs(ctx, scopes, row.title, session._id);
  return { ...row, title: name ?? row.title, hidden };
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
    ? `${they} will count toward required attendance for every student: attended for those there for 1 hour in a row during the planned time, missed for everyone else.`
    : `${they} will stop counting toward required attendance for every student, both those who came and those who missed, and become ${one ? "an Other meeting" : "Other meetings"}.`;
}

/** The groups a request names, in the app's order; empty means the whole team. */
const groupsIn = (args: Args) => currentGroups((args.subteams as string[] | undefined) ?? []);
const forWords = { everyone: "the whole team", students: "specific students", mentorsOnly: "Mentors only" };
const meetingForWords = (audience: Awaited<ReturnType<typeof meetingFor>>) => audience.forWhom === "subteams" ? andList(audience.subteams) : forWords[audience.forWhom];

/** What a meeting's new groups mean for subteam attendance; `hidden`: the key can't see the event, so not whether it counted before. */
function groupsEffect(session: Doc<"timeclockSessions">, groups: string[], hidden: boolean) {
  if (!groups.length) return hidden ? "It will count toward no subteam's attendance." : "It will stop counting toward any subteam's attendance.";
  if (tooShortForSubteams(session)) return `${session.state === "open" ? SHORT_SUBTEAM_MEETING : "It won't count toward subteam attendance: it ran under 45 minutes."} It won't count toward required attendance either.`;
  return `It will count toward subteam attendance for students who were in ${groups.length === 1 ? groups[0] : "those subteams"} when it was opened and there at least 30 minutes in a row, not toward required attendance.`;
}

/** The meeting whose groups a request changes, with who it is for and whether it counts as Required, now and after it. */
async function groupsMeeting(ctx: QueryCtx, args: Args) {
  const session = await currentSession(ctx, args.sessionId as Id<"timeclockSessions">);
  const occurrence = await ctx.db.get(session.occurrenceId);
  const groups = groupsIn(args);
  return {
    session, groups, eventFollows: await eventFollowingGroups(ctx, occurrence) !== null, audience: await meetingFor(ctx, session, occurrence), next: await meetingFor(ctx, { ...session, subteams: groups }, occurrence),
    required: await requiredWith(ctx, session, occurrence, session.subteams), nextRequired: await requiredWith(ctx, session, occurrence, groups),
  };
}

const NOT_BACK = ", can't be changed back";
/** Said before marking Not required meetings that couldn't be marked Required again; empty when there are none. */
function oneWayNote(count: number, all: number) {
  if (!count) return "";
  if (all === 1) return " This can't be changed back: the meeting is Outreach or only for some people, so it can't be Required again.";
  return ` ${count} of these meetings can't be changed back: ${count === 1 ? "it is" : "they are"} Outreach or only for some people, so ${count === 1 ? "it" : "they"} can't be Required again.`;
}

/** Said before these opened meetings become Required; empty when none that can be is planned for an hour or less. */
function shortNote(changes: { scheduledStart: number; scheduledEnd: number; neverRequired?: boolean }[]) {
  const warning = shortMeetingWarning(changes.filter(meeting => !meeting.neverRequired && isShortMeeting(meeting.scheduledStart, meeting.scheduledEnd)).length, changes.length);
  return warning && ` ${warning}`;
}

/** The meetings a split keeps out of this scope; empty when there are none. */
async function splitNote(ctx: QueryCtx, series: Doc<"eventSeries"> | null, scope: RequiredScope) {
  if (!series || scope === "this") return "";
  const { before, after } = await seriesSplits(ctx, series);
  const line = (date: string, which: string) => ` This series was split on ${longDate(date)}. Meetings ${which} are a separate series and don't change here. To change them, choose one of those meetings.`;
  return `${before && scope === "series" ? line(before, "before that day") : ""}${after ? line(after, "from that day on") : ""}`;
}

/** What this key may call a meeting that may not have been opened yet; null when it may not know of it. */
const meetingAs = async (ctx: QueryCtx, scopes: AssistantScopes, meeting: MeetingFacts): Promise<Shown> =>
  levelAllows(scopes.events, "read") ? { name: meeting.title, hidden: false } : meeting.occurrenceId ? await shownAs(ctx, scopes, meeting.title, meeting.sessions[0]?.sessionId ?? meeting.occurrenceId) : { name: null, hidden: true };
const meetingName = async (ctx: QueryCtx, scopes: AssistantScopes, meeting: MeetingFacts) => (await meetingAs(ctx, scopes, meeting)).name;

/** The event a Required choice is about, by the name this key may see. One it may not know of is refused as one that doesn't exist. */
async function choiceEvent(ctx: QueryCtx, args: Args, scopes: AssistantScopes) {
  const eventId = args.eventId as Id<"events">, [meeting] = await scopeFacts(ctx, eventId, "this");
  const { name, hidden } = meeting && meeting.event.seasonId === (await activeSeason(ctx))._id ? await meetingAs(ctx, scopes, meeting) : { name: null, hidden: true };
  if (name === null) throw assistantError("not_found", "That event isn't in the current season.", "Use events.list to see this season's events.");
  return { eventId, name, hidden };
}

/** The checked plan of a Required choice and the name of every meeting in it. */
async function choicePlan(ctx: QueryCtx, actor: AppUser, args: Args, meta: RunMeta) {
  const scopes = await scopesOf(ctx, meta), { eventId, name, hidden } = await choiceEvent(ctx, args, scopes);
  const change = { eventId, required: args.required as boolean, scope: args.scope as RequiredScope };
  const plan = await requiredPlan(ctx, actor, change, async () => ({ name, hidden }));
  const meetings = [];
  for (const meeting of plan.meetings) {
    if (meeting.state !== "held" && meeting.state !== "upcoming") continue;
    const shown = await meetingName(ctx, scopes, meeting);
    if (shown === null) throw assistantError("forbidden", "Some meetings of this series are only in Venom Status, and this assistant key can't see those. Nothing was changed.", "The Coach who owns the key can give it See access to Events in Venom Status, or make this change there.");
    meetings.push({ ...meeting, name: shown });
  }
  return { ...plan, plan, change, name, meetings, all: plan.meetings };
}

async function choicePreview(ctx: QueryCtx, actor: AppUser, args: Args, meta: RunMeta) {
  const { change: { required, scope }, name, meetings, all, series, fromKey, event } = await choicePlan(ctx, actor, args, meta);
  const words = requiredWords(required), changes = meetings.filter(meeting => wouldChange(meeting, required));
  const newRule = scope !== "this" && !!series && JSON.stringify(withChoiceFrom(series.requiredChoices, fromKey, required)) !== JSON.stringify(series.requiredChoices ?? []);
  if (scope === "this" && !meetings.length) throw nothingToChange("Nothing to change: that meeting was canceled or never opened, so it doesn't count.");
  const split = await splitNote(ctx, series, scope);
  if (!newRule && !all.some(meeting => needsSaving(meeting, required))) throw nothingToChange(`Nothing to change: ${scope === "this" ? "that meeting is" : "those meetings are"} already ${words}.${split}`);
  const from = `${quoted(name)} on ${meetingDay(all.find(meeting => meeting.event._id === event._id)?.startsAt ?? event.startsAt)}`;
  const reach = scope === "series" ? `every meeting in the series of ${from}` : `${from} and all later meetings of its series`;
  const left = required ? meetings.filter(meeting => meeting.refusal && !meeting.required).length : 0;
  const follow = scope === "this" ? "" : ` Meetings added to the series later will be ${words} too.`;
  // Keeping one meeting Required changes nothing now, but it is still marked.
  const marked = scope === "this" ? meetings.filter(meeting => needsSaving(meeting, required)) : changes, short = marked.filter(meeting => meeting.short).length;
  const warning = !required ? "" : short ? shortMeetingWarning(short, marked.length) : newRule && isShortMeeting(0, series.durationMinutes * 60_000) ? SHORT_LATER_WARNING : "";
  return {
    summary: scope === "this" ? changes.length ? requiredQuestion([{ title: name, scheduledStart: changes[0].startsAt }], required) : `Can I keep ${from} ${words}, also if it moves to another day?`
      : `Can I mark ${reach} ${words}? ${changes.length ? `${plural(changes.length, "meeting")} will change.` : "No meeting there now will change."}`,
    note: [
      `${changes.length ? requiredEffect(required, changes.length === 1) : scope === "this" ? "It counts the same as now." : "No meeting there now counts differently."}${follow}${warning && ` ${warning}`}${required ? "" : oneWayNote(changes.filter(isOneWay).length, changes.length)}`,
      `No clock times, signups or fees change, and nobody is notified.${left ? ` ${plural(left, "meeting")} can't be Required (Outreach, or only for some people) and will stay as ${left === 1 ? "it is" : "they are"}.` : ""}${split}`,
    ],
    lines: changes.map(meeting => `${quoted(meeting.name)} · ${meetingDay(meeting.startsAt)}${meeting.state === "held" ? ", already held or in progress" : ""}: ${requiredWords(!required)} → ${words}${!required && isOneWay(meeting) ? NOT_BACK : ""}`),
  };
}

/**
 * countsRequired on a new event or series decides required attendance, so it needs See and change on Attendance as well as on
 * Events. A key without it is refused, never ignored, in the preview and again when the change is made.
 */
export async function requireCountsRequiredAccess(ctx: QueryCtx, args: Args, meta: RunMeta) {
  if (args.countsRequired === undefined || levelAllows((await scopesOf(ctx, meta)).attendance, "write")) return;
  throw assistantError("forbidden", "This assistant key can't choose whether a meeting counts as Required, so nothing was created.", "Leave out countsRequired, or ask the Coach who owns the key to give it See and change on Attendance in Venom Status.");
}
/** A change that adds meetings the series makes Required needs the same access, in the preview and again when it is made. */
export async function requireAddRequiredAccess(ctx: QueryCtx, count: number, meta: RunMeta) {
  if (!count || levelAllows((await scopesOf(ctx, meta)).attendance, "write")) return;
  throw assistantError("forbidden", "This change adds meetings that count as Required, and this assistant key can't add those. Nothing was changed.", "Ask the Coach who owns the key to give it See and change on Attendance in Venom Status, or to make this change there.");
}
/** Starts the note of a new event or series, which the Coach sees without opening the details; empty when countsRequired was left out. `durationMs`: the planned length. */
export function countsRequiredNote(args: Args, one: boolean, durationMs: number) {
  if (args.countsRequired === undefined) return "";
  return args.countsRequired ? `${one ? "This meeting counts" : "These meetings count"} toward required attendance and the 80% goal. ${isShortMeeting(0, durationMs) ? `${one ? shortMeetingWarning(1, 1) : shortMeetingWarning(2, 2)} ` : ""}`
    : `${one ? "This meeting doesn't" : "These meetings don't"} count toward required attendance or the 80% goal. `;
}
/** The preview's line for countsRequired; none when it was left out. */
export const countsRequiredLines = (args: Args) => args.countsRequired === undefined ? []
  : [args.countsRequired ? "Attendance: Required. It counts toward required attendance for every student." : "Attendance: Not required. It doesn't count toward required attendance."];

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
    case "UNSCHEDULED_MONTH_LIMIT": return "No more unscheduled VenomTime events can be created this month. Save this meeting as an event in Venom Status instead: it shows in VenomTime right away, and this limit doesn't stop saved events. Or a Coach or Travel Lead can add it to the Team Calendar, then choose Refresh Calendar in VenomTime.";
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

export const TIMECLOCK_OPERATIONS: RegistryPart<"timeclock.today" | "timeclock.clockedIn" | "timeclock.events" | "timeclock.event" | "timeclock.createEvent" | "attendance.setMeetingGroups" | "attendance.setRequired" | "attendance.setRequiredChoice" | "attendance.requiredChoice"> = {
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
      const { oneWay: _oneWay, neverRequired: _neverRequired, hidden: _hidden, ...event } = await shownRow(ctx, scopes, session);
      return { event, items, nextCursor: isDone ? null : `u:${students[students.length - 1].studentId}` };
    },
  },
  "timeclock.createEvent": {
    // The event starts when the change is made. Approval rebuilds this text and refuses any difference, so it holds no time.
    preview: async (_ctx, actor, args) => {
      requireRole(actor, "coach");
      const groups = groupsIn(args);
      const shown = !titleShownInApp(String(args.title)) ? `Its name has a web address, so it won't be added to Events. ${groups.length ? `Students in ${andList(groups)} and their parents` : "Students and parents"} can still see the name on Attendance.`
        : groups.length ? `Students in ${groups.length === 1 ? groups[0] : "those subteams"} and their parents will see this meeting in Venom Status.` : "Students and parents will see this meeting in Venom Status.";
      return {
        summary: `Can I start the one-time VenomTime event ${quoted(args.title)} for ${groups.length ? `${andList(groups)}, lasting ` : ""}${lasts(args.durationMinutes as number)}?`,
        // At most two lines fit in a note.
        note: [`It starts as soon as this is approved, and ${groups.length ? "any student can clock in then" : "students can clock in then"}. It starts as Not required.${!groups.length ? "" : durationMs(args) < SUBTEAM_COUNTS_FROM_MS ? ` ${SHORT_SUBTEAM_MEETING}` : ` It counts toward subteam attendance only for students in ${groups.length === 1 ? groups[0] : "those subteams"} who are there at least 30 minutes in a row.`}`, `${shown} Nobody is clocked in or out by this.`],
        lines: [],
      };
    },
    // An approval asked for in one season never starts an event in the next; everything else is checked again by `run`.
    fingerprint: async ctx => JSON.stringify((await activeSeason(ctx))._id),
    run: async (ctx, actor, args, meta) => {
      requireRole(actor, "coach");
      const result = await createUnscheduledFor(ctx, actor, { title: String(args.title), durationMs: durationMs(args), subteams: groupsIn(args), key: await commandKey(args, meta), showInApp: true });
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
      const { session, groups, eventFollows, audience, next, required, nextRequired } = await groupsMeeting(ctx, args);
      const scopes = await scopesOf(ctx, meta), row = await shownRow(ctx, scopes, session);
      // A key that can't see the event isn't told who it was for, only what it asked for.
      const { hidden } = row;
      const before = meetingForWords(audience), after = hidden ? andList(groups) || forWords.everyone : meetingForWords(next);
      // A canceled meeting goes on to `run`, so it is refused with the app's own reason.
      if (session.state !== "cancelled" && currentGroups(session.subteams ?? []).join() === groups.join()) {
        throw nothingToChange(hidden ? "Nothing to change: that meeting is already set that way." : `Nothing to change: that meeting ${!groups.length && audience.forWhom !== "everyone" ? "already counts for no subteam" : `is already for ${before}`}.`);
      }
      const now = requiredWords(required), then = requiredWords(nextRequired), changes = required !== nextRequired;
      return {
        summary: `Can I change who ${quoted(row.title)} on ${meetingDay(row.scheduledStart)} was for${hidden ? "" : `, from ${before}`} to ${after}${changes ? `, and make it ${then}` : ""}?`,
        note: [
          groupsEffect(session, groups, hidden),
          `${changes ? `It is ${now} now. ${requiredEffect(nextRequired, true)}${nextRequired ? shortNote([session]) : ""}` : `It stays ${now}.`} No clock-in or clock-out times change.${eventFollows ? ` Its event in Venom Status will be for ${after} too.` : ""}`,
        ],
        lines: [`${quoted(row.title)} · ${meetingDay(row.scheduledStart)}${row.state === "open" ? ", in progress" : ""}: ${hidden ? "" : `${before} `}→ ${after}; ${changes ? `${now} → ${then}` : `stays ${now}`}`],
      };
    },
    fingerprint: async (ctx, args) => {
      const { session, eventFollows, audience, required, nextRequired } = await groupsMeeting(ctx, args);
      return JSON.stringify([session.seasonId, session._id, session.state, audience.forWhom, audience.subteams, required, nextRequired, ...(eventFollows ? ["event"] : [])]);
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
        note: [`${requiredEffect(required, changes.length === 1)}${required ? shortNote(changes) : oneWayNote(changes.filter(meeting => meeting.oneWay).length, changes.length)}`, "No clock-in or clock-out times change."],
        lines: meetings.map(meeting => `${quoted(meeting.title)} · ${meetingDay(meeting.scheduledStart)}${meeting.state === "open" ? ", in progress" : ""}: ${meeting.required === required ? `${requiredWords(required)}, stays the same` : `${requiredWords(meeting.required)} → ${requiredWords(required)}${!required && meeting.oneWay ? NOT_BACK : ""}`}`),
      };
    },
    fingerprint: async (ctx, args) => JSON.stringify([(await activeSeason(ctx))._id, (await chosenMeetings(ctx, args)).map(meeting => [meeting.sessionId, meeting.state, meeting.required, meeting.outreach, meeting.oneWay])]),
    run: async (ctx, actor, args, meta) => {
      const scopes = await scopesOf(ctx, meta);
      return await setRequiredFor(ctx, actor, { sessionIds: args.sessionIds as Id<"timeclockSessions">[], required: args.required as boolean }, (title, sessionId) => shownAs(ctx, scopes, title, sessionId));
    },
  },
  "attendance.setRequiredChoice": {
    preview: choicePreview,
    fingerprint: async (ctx, args) => {
      const eventId = args.eventId as Id<"events">, event = await ctx.db.get(eventId), series = event?.seriesId ? await ctx.db.get(event.seriesId) : null;
      return JSON.stringify([(await activeSeason(ctx))._id, series?.requiredChoices ?? null, (await scopeFacts(ctx, eventId, args.scope as RequiredScope)).map(row => [row.event._id, row.state, row.startsAt, row.choice, row.required, row.refusal])]);
    },
    run: async (ctx, actor, args, meta) => {
      const { change, plan } = await choicePlan(ctx, actor, args, meta), scopes = await scopesOf(ctx, meta);
      const { meetings, jobId } = await setRequiredChoiceFor(ctx, actor, change, plan, (title, sessionId) => shownAs(ctx, scopes, title, sessionId));
      return { meetingsChanging: meetings, finished: jobId === null };
    },
  },
  "attendance.requiredChoice": {
    run: async ({ ctx, actor, args, scopes }) => {
      requireRole(actor, "coach");
      const { eventId, name } = await choiceEvent(ctx, args, scopes), details = await requiredDetailsFor(ctx, actor, eventId);
      if (!details) throw assistantError("not_found", "That event isn't in the current season.", "Use events.list to see this season's events.");
      const { choice, required, state, decidedBy, canChange, blocker, seriesBlocker, later, splitBefore, splitAfter, job } = details;
      const counts = (scope: typeof details.series) => scope && { meetings: scope.meetings, held: scope.held, toRequired: scope.toRequired, toNotRequired: scope.toNotRequired, cannotBeRequired: scope.cannotBeRequired, oneWay: scope.oneWay, canBeRequired: scope.requiredBlocker === null };
      // Counts and progress of a series would tell a key about meetings it can't see.
      let hidden = seriesBlocker !== null && !levelAllows(scopes.events, "read");
      if (details.series) for (const meeting of await scopeFacts(ctx, eventId, "series")) if ((meeting.state === "held" || meeting.state === "upcoming") && await meetingName(ctx, scopes, meeting) === null) hidden = true;
      return {
        eventId, name, choice, required, state, decidedBy, canChange, blocker, this: counts(details.thisMeeting), thisAndLater: hidden ? null : counts(details.thisAndLater), series: hidden ? null : counts(details.series), seriesBlocker, laterChoice: later?.choice ?? null, splitBefore, splitAfter,
        job: hidden ? null : job && { scope: job.scope, required: job.required, state: job.state, total: job.total, done: job.done, changed: job.changed, skipped: job.skipped, error: job.error },
      };
    },
  },
};
