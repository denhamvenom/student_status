import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { isShortMeeting } from "../../shared/short-meetings";
import type { AppUser } from "./access";
import { quoted } from "./assistantOpKit";
import { outreachForSession, outreachFromTitle, requiredForSession } from "./attendanceReports";
import { resolveAudience, type AudienceEventFields, type AudienceKind } from "./eventAudienceRules";
import { requiredFromSchedule } from "./requiredMeetingDay";
import { whoFor } from "./subteamAttendance";
import { eventForOccurrence, eventOccurrences, startsNotRequired } from "./timeclockReads";

/**
 * A Coach's saved choice of whether a meeting counts as Required (the whole team's 80% rate): `events.countsRequired`, and
 * `eventSeries.requiredChoices` for the meetings a series still adds. It is not `mandatory`, which means required sign-up. The
 * choice decides until VenomTime opens the meeting; from then on the session's requiredOverride does.
 */

export type RequiredChoices = NonNullable<Doc<"eventSeries">["requiredChoices"]>;

export function choiceForKey(choices: RequiredChoices | undefined, key: string): boolean | undefined {
  return choices?.filter(choice => choice.fromKey <= key).at(-1)?.required;
}

/** The choices after `required` is chosen for every meeting from `fromKey` on. */
export function withChoiceFrom(choices: RequiredChoices | undefined, fromKey: string, required: boolean): RequiredChoices {
  const kept = (choices ?? []).filter(choice => choice.fromKey < fromKey);
  return kept.at(-1)?.required === required ? kept : [...kept, { fromKey, required }];
}

type ChoiceFields = AudienceEventFields & { isOutreach?: boolean; countsRequired?: boolean; type: Doc<"events">["type"] };

/** Outreach before the meeting is opened. A Coach's Required choice stands when a rename alone would make the meeting Outreach. */
export function upcomingOutreach(event: ChoiceFields | null, title: string): boolean {
  return event?.isOutreach ?? (event?.countsRequired === true ? event.type === "Outreach" : outreachFromTitle(title));
}

/** Whether a meeting that VenomTime hasn't opened will count as Required. The one rule for upcoming meetings. */
export function upcomingRequired(event: Doc<"events"> | null, occurrence: Pick<Doc<"timeclockOccurrences">, "source" | "title">, start: number, kickoffAt: number | null): boolean {
  const outreach = upcomingOutreach(event, occurrence.title);
  if (outreach || event && resolveAudience(event).kind !== "everyone") return false;
  return event?.countsRequired ?? (!startsNotRequired(occurrence, event) && requiredFromSchedule(start, outreach, kickoffAt));
}

/** The marks a session gets when VenomTime opens the meeting, so that it counts as upcomingRequired said. */
export function openingMarks(event: Doc<"events"> | null, occurrence: Doc<"timeclockOccurrences">): { outreachOverride?: boolean; requiredOverride?: boolean } {
  const outreach = event?.isOutreach ?? (event?.countsRequired === true ? upcomingOutreach(event, occurrence.title) : undefined);
  const required = event && resolveAudience(event).kind !== "everyone" ? false : event?.countsRequired ?? (startsNotRequired(occurrence, event) ? false : undefined);
  return { ...(outreach !== undefined ? { outreachOverride: outreach } : {}), ...(required !== undefined ? { requiredOverride: required } : {}) };
}

const OUTREACH = "is an Outreach meeting, and Outreach is never Required.";
const WHOLE_TEAM_ONLY = "Required counts toward the whole team's 80% goal, so only a meeting for everyone can be Required.";

/** Why a meeting for only some people can't be Required, as the end of a sentence that starts with its name. Null when it is for everyone. */
export function audienceRefusal(forWhom: AudienceKind): string | null {
  switch (forWhom) {
    case "everyone": return null;
    case "mentorsOnly": return `is for Mentors only. ${WHOLE_TEAM_ONLY}`;
    case "subteams": return `is for certain subteams. ${WHOLE_TEAM_ONLY}`;
    case "students": return `is for certain students. ${WHOLE_TEAM_ONLY}`;
  }
}

/** Why a meeting (or a series) that isn't opened yet can't be Required, worded as audienceRefusal is; null when it can. */
export function requiredRefusal(event: ChoiceFields, title: string): string | null {
  if (event.isOutreach ?? (event.type === "Outreach" || upcomingOutreach(event, title))) return OUTREACH;
  return audienceRefusal(resolveAudience(event).kind);
}

/**
 * Why a meeting VenomTime opened can't be marked Required, worded as audienceRefusal is; null when it can. Who it was for
 * decides (whoFor), not who its event is for: a Coach may have corrected it. `outreach`: what its session counts as.
 */
export function heldRefusal(event: ChoiceFields | null, session: Doc<"timeclockSessions">, outreach: boolean): string | null {
  // An event of type Outreach is refused before it opens, so opening it doesn't allow it. A Coach's isOutreach: false does.
  if (outreach || event?.type === "Outreach" && event.isOutreach === undefined) return OUTREACH;
  return audienceRefusal(whoFor(session, event).forWhom);
}

/** What a refusal may call a meeting. `hidden`: the asking key can't see its event, so it isn't told who the event is for either. */
export type Shown = { name: string | null; hidden: boolean };
export const refusalSentence = ({ name, hidden }: Shown, refusal: string) => `${quoted(name)} ${hidden ? "can't be Required. A Coach can see why in Venom Status." : refusal}`;

/**
 * The Required choice for a new event or series, saved for a Coach only. From a Travel Lead or Mentor it is left out, and with no
 * choice today's rules apply. Required is refused where it can never count.
 */
export function newRequiredChoice(actor: AppUser, countsRequired: boolean | undefined, event: ChoiceFields, name: string): boolean | undefined {
  if (actor.role !== "coach" || countsRequired === undefined) return undefined;
  const refusal = countsRequired ? requiredRefusal({ ...event, countsRequired: undefined }, name) : null;
  if (refusal) throw new ConvexError(`${quoted(name)} ${refusal} Nothing was created. Choose Not required, then try again.`);
  return countsRequired;
}

/** The series' choice for a meeting it adds, or undefined when there is none or this meeting can't have it. */
export function seriesChoice(series: Doc<"eventSeries">, key: string, meeting: ChoiceFields & { name: string }): boolean | undefined {
  const required = choiceForKey(series.requiredChoices, key);
  // A series renamed to an outreach name keeps its choice; one meeting that Team Calendar names Outreach doesn't take it.
  if (required && requiredRefusal({ ...meeting, countsRequired: meeting.name === series.name ? true : undefined }, meeting.name)) return undefined;
  return required;
}

export type MeetingState = "upcoming" | "held" | "notHeld" | "canceled";
export type MeetingFacts = {
  event: Doc<"events">;
  /** held: VenomTime opened it (it may still be running). notHeld: it ended without being opened, so it never counts. */
  state: MeetingState;
  sessions: { sessionId: Id<"timeclockSessions">; required: boolean }[];
  title: string; startsAt: number;
  /** Its VenomTime row, or null when it has none (for lib/assistantTimeclockOps shownAs). */
  occurrenceId: Id<"timeclockOccurrences"> | null;
  choice: boolean | null; outreach: boolean;
  /** What counts right now: the session once held, else the upcoming rule. Always false for canceled and notHeld. */
  required: boolean;
  /** Why it can't be Required, as the end of a sentence. */
  refusal: string | null;
  /** Planned for an hour or less, so as Required it would give credit to almost nobody. */
  short: boolean;
};

export async function meetingFacts(ctx: QueryCtx, event: Doc<"events">, season: Doc<"seasons">, kickoffAt: number | null, now: number): Promise<MeetingFacts> {
  const occurrences = await eventOccurrences(ctx, event);
  const held: { session: Doc<"timeclockSessions">; title: string }[] = [];
  let canceledSession = false;
  for (const occurrence of occurrences) {
    const session = await ctx.db.query("timeclockSessions").withIndex("by_occurrenceId", q => q.eq("occurrenceId", occurrence._id)).unique();
    if (session?.state === "cancelled") canceledSession = true;
    else if (session) held.push({ session, title: occurrence.title });
  }
  if (held.length) {
    const sessions: MeetingFacts["sessions"] = [];
    for (const { session, title } of held) sessions.push({ sessionId: session._id, required: await requiredForSession(ctx, session, outreachForSession(session, title), season) });
    const outreach = held.some(({ session, title }) => outreachForSession(session, title));
    return {
      event, state: "held", sessions, title: held[0].title, startsAt: held[0].session.scheduledStart, occurrenceId: held[0].session.occurrenceId, choice: held[0].session.requiredOverride ?? null, outreach,
      required: sessions.some(session => session.required), refusal: held.map(({ session }) => heldRefusal(event, session, outreach)).find(refusal => refusal !== null) ?? null,
      short: held.some(({ session }) => isShortMeeting(session.scheduledStart, session.scheduledEnd)),
    };
  }
  const row = occurrences.find(occurrence => !occurrence.cancelled);
  const title = row?.title ?? event.name, startsAt = row?.scheduledStart ?? event.startsAt;
  const state = event.cancelled || canceledSession ? "canceled" : (row?.scheduledEnd ?? event.endsAt) <= now ? "notHeld" : "upcoming";
  const facts = { event, state, title, startsAt, occurrenceId: row?._id ?? null, choice: event.countsRequired ?? null, outreach: upcomingOutreach(event, title), refusal: requiredRefusal(event, title), short: isShortMeeting(startsAt, row?.scheduledEnd ?? event.endsAt) } as const;
  return { ...facts, sessions: [], required: state === "upcoming" && upcomingRequired(event, row ?? { source: event.calendarChoice === undefined ? "app" : "calendar", title }, startsAt, kickoffAt) };
}

/** Whether choosing `required` changes what this meeting counts as. */
export function wouldChange(facts: MeetingFacts, required: boolean): boolean {
  if (required && facts.refusal) return false;
  return facts.state === "held" ? facts.sessions.some(session => session.required !== required) : facts.state === "upcoming" && facts.required !== required;
}

/** Whether anything has to be saved on this meeting: a change, or only its choice so that a move or a restore can't lose it. */
export function needsSaving(facts: MeetingFacts, required: boolean): boolean {
  if (required && facts.refusal) return false;
  return facts.state === "held" ? wouldChange(facts, required) : facts.event.countsRequired !== required;
}

/** Counts as Required now, and couldn't be marked Required again after Not required. */
export const isOneWay = (facts: MeetingFacts) => facts.refusal !== null && wouldChange(facts, false);

const UNFINISHED = ["running", "failed"] as const;

/** Changes to several meetings that are running or stopped partway, in this season. */
export async function unfinishedRequiredJobs(ctx: QueryCtx, seasonId: Id<"seasons">): Promise<Doc<"requiredChoiceJobs">[]> {
  const jobs = await Promise.all(UNFINISHED.map(state => ctx.db.query("requiredChoiceJobs").withIndex("by_seasonId_and_state", q => q.eq("seasonId", seasonId).eq("state", state)).take(50)));
  return jobs.flat();
}

/** The newest choice wins: an unfinished job no longer touches these meetings, so finishing it later can't undo the choice. */
export async function takeFromUnfinishedJobs(ctx: MutationCtx, jobs: Doc<"requiredChoiceJobs">[], eventIds: Iterable<Id<"events">>) {
  const taken = new Set(eventIds);
  for (const job of jobs) {
    const pending = job.pending.filter(eventId => !taken.has(eventId));
    if (pending.length === job.pending.length) continue;
    await ctx.db.patch(job._id, { pending, updatedAt: Date.now(), ...(pending.length ? {} : { state: "complete" as const, lastError: undefined }) });
  }
}

/** takeFromUnfinishedJobs for meetings known by their VenomTime sessions. */
export async function takeSessionsFromUnfinishedJobs(ctx: MutationCtx, seasonId: Id<"seasons">, sessionIds: Id<"timeclockSessions">[]) {
  const jobs = await unfinishedRequiredJobs(ctx, seasonId);
  if (!jobs.length) return;
  const eventIds: Id<"events">[] = [];
  for (const sessionId of sessionIds) {
    const session = await ctx.db.get(sessionId), occurrence = session && await ctx.db.get(session.occurrenceId);
    const event = occurrence && await eventForOccurrence(ctx, occurrence);
    if (event) eventIds.push(event._id);
  }
  await takeFromUnfinishedJobs(ctx, jobs, eventIds);
}
