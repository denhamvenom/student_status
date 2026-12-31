import { ConvexError, v } from "convex/values";
import { ASSISTANT_OPERATIONS, isAssistantOperationName } from "../shared/assistant-keys";
import type { Doc, Id } from "./_generated/dataModel";
import { query, type QueryCtx } from "./_generated/server";
import { configured as timeclockCalendarConfigured, writeEnabled as teamCalendarWriteEnabled } from "./eventCalendar";
import { firstState } from "./firstRegistration";
import { activeSeason, requireRole, viewer } from "./lib/access";
import { CALENDAR_STALE_MS, calendarSyncStale } from "./lib/calendarSchedule";
import { asksForSignups } from "./lib/eventAudienceRules";
import { enrollmentPending } from "./lib/eventEnrollmentState";
import { plausibleAsOf } from "./lib/mentorMeetings";
import { nextChicagoMidnightAfter } from "./lib/nextChange";
import { permissionAccepted } from "./lib/permissionCoverage";
import { permissionSigningPaused } from "./lib/permissionSigningMode";
import { chicagoCalendarDateAt, kickoffBoundaryForCompetitionYear } from "./lib/seasonCalendar";
import { MAX_GROUP_SIZE } from "./lib/timeclock";
import { eventLocation, teamTransportEnabled } from "./lib/transportation";
import { liveSlots, slotTimes } from "./lib/volunteerData";
import { collectOpenSpots, eventVolunteerCounts, OPEN_SPOTS_SUMMARY_LIMIT, type OpenSpot } from "./lib/volunteerOverview";
import { addDays } from "./lib/volunteerSlots";
import { transportSummary } from "./travel";

/**
 * Coach Home read models (DESIGN.md §17, Coach Home spec §3). Two Coach-only, bounded, minimized queries replace the 25-35
 * subscriptions the page would otherwise need. Team money (`dashboardReports.team`, including the "some student accounts
 * need review" yes/no from its failed state) and pinned announcements (`announcements.pinnedForStaffHome`) stay on their
 * existing queries.
 *
 * Access (both queries): the signed-in user's operating role is Coach (`viewer` + `requireRole(user, "coach")` from
 * lib/access, the same check as `bulkInvites.listConnectionRequests` and `assistantKeys.requireCoach`). `viewer` resolves a
 * Parent's session role first, so Travel Leads and Mentors (role "mentor"), Parents and Students are refused. Active season
 * only (`activeSeason`). `asOf` is the client's clock (queries don't read the clock), clamped by `plausibleAsOf` to the minute
 * and never before the season or account was created; it never widens access. Both answers carry `nextChangeAt`, so the page keeps
 * `asOf` still until the answer can change (docs/EFFICIENCY.md check (b), src/lib/useServerBoundary.ts).
 *
 * Privacy: no emails, phone numbers, addresses, health data or per-student money in either return value. Students are minors.
 * Every read is indexed and bounded by `take(...)` or `.unique()`; no `.filter` on queries.
 *
 * Read limits (32,000 documents, 4,096 database calls and 16 MiB per query). Everything except the per-event facts is capped at
 * about 19,500 documents and 3,200 calls together, and is read first. The per-event facts (forms, transport, rooms) then check
 * what is really left (`ctx.meta.getTransactionMetrics`) before each step and stop early with `truncated` instead of failing.
 */

// ---------- Read bounds ----------

/** Pending join requests counted (`joinRequests.by_status`, same cap as admin.listJoinRequests); above it the count shows "100+". */
export const COACH_HOME_JOIN_REQUEST_CAP = 100;
/** Events returned in Coming up. */
export const COACH_HOME_COMING_UP = 4;
/** Volunteer items returned in Volunteer needs. */
export const COACH_HOME_VOLUNTEER_ITEMS = 4;
/** Events within the 14-day permission-form window returned in Needs you. */
export const COACH_HOME_FORMS_DUE_EVENTS = 6;
/** Clocked-in students listed by name in Who's here now (the true count is returned separately). */
export const COACH_HOME_WHO_IS_HERE_LISTED = 5;
/** Chicago calendar days ahead that permission forms count as due (day 0 = today through day 14 inclusive). */
export const COACH_HOME_FORMS_WINDOW_DAYS = 14;
/** Chicago calendar days ahead that Coming up gives transport, rooms and volunteer places (day 7 inclusive, the same day rule). */
export const COACH_HOME_DETAILS_DAYS = 7;

/** Other "Needs you" counts (withdrawals, leave notices, connection and assistant requests, profile corrections, sign-ups, FIRST registrations): "100+" above this. */
const COUNT_CAP = 100;
/** Upcoming events read by start time (`events.by_seasonId_and_startsAt`), shared by Coming up, the forms window and Key dates. */
const UPCOMING_EVENTS_READ = 300;
/** Events under way read for sign-ups to approve (an event is archived when it ends, so only a few are ever under way). */
const UNDER_WAY_EVENTS_READ = 20;
/** Events whose pending sign-ups are read (one call each, every event under way and upcoming that was read), and how many at a time. */
const MAX_SIGNUP_EVENTS = UPCOMING_EVENTS_READ + UNDER_WAY_EVENTS_READ, SIGNUP_EVENTS_AT_ONCE = 25;
/** Active students of the season read once, so counting an event's sign-ups needs no read per student (the team has about 60). */
const MAX_ROSTER = 500;
/** Active students whose FIRST registration state is read at a time (one call each; the table has no index by season or status). */
const FIRST_STATES_AT_ONCE = 50;
/** Confirmed participants read per event (eventReadiness and transportSummary use 500). */
const MAX_EVENT_PARTICIPANTS = 500;
/** Permission coverage rows read per event (`permissionCoverage.by_seasonId_and_eventId`). */
const MAX_COVERAGE_ROWS = 1000;
/** Room groups read per event (eventReadiness uses 100). */
const MAX_ROOM_GROUPS = 100;
/** Calendar sync problems read per state (failed, conflict), newest start first. */
const SYNC_PROBLEMS_READ = 100;
/** Accepted forms verified between two looks at the reads that are left. permissionAccepted makes 3 calls per form. */
const FORMS_PER_CHECK = 20;
const CALLS_PER_FORM = 3;
/** The most vehicles transportSummary reads for one event. */
const MAX_EVENT_VEHICLES = 200;
/**
 * Kept free under Convex's per-query limits by every per-event step that can grow: enough for the reads each Coming up event makes
 * without a check (sign-ups, coverage, room groups and room memberships, one call each).
 */
const RESERVE_DOCUMENTS = COACH_HOME_COMING_UP * (2 * (MAX_EVENT_PARTICIPANTS + 1) + MAX_COVERAGE_ROWS + 1 + MAX_ROOM_GROUPS + 1);
const RESERVE_CALLS = 50, RESERVE_BYTES = 4 * 2 ** 20;
const MINUTE = 60_000;
/** JavaScript dates end at 8.64e15 ms; a clock past this gets the plain message, not a date error. */
const LATEST_AS_OF = 8e15;
/** Open Timeclock sessions read (as mentorClockedIn). */
const MAX_OPEN_SESSIONS = 20;
/** Open clock-ins read across those sessions in total (as mentorClockedIn). */
const MAX_OPEN_INTERVALS = 500;

// ---------- Validators ----------

const eventType = v.union(v.literal("Competition"), v.literal("Outreach"), v.literal("Team"), v.literal("Fundraiser"));

/** Permission forms for one event. "Missing" includes forms signed but still waiting for review. */
const formsCounts = v.object({
  /** Signed-up students whose form is not accepted (not signed, signed and waiting for review, or sent back for correction). */
  missing: v.number(),
  /** Signed-up students with an accepted form (`lib/permissionCoverage.permissionAccepted`, the eventReadiness rule). */
  turnedIn: v.number(),
  /** Signed-up students (= signedUp): confirmed, active, current-season students on an event with permissionRequired. */
  total: v.number(),
});

/** Count with a capped flag, shown as "100+" when capped. */
const cappedCount = v.object({ count: v.number(), capped: v.boolean() });

const formsDueEvent = v.object({
  eventId: v.id("events"),
  name: v.string(),
  startsAt: v.number(),
  forms: formsCounts,
});

const comingUpEvent = v.object({
  eventId: v.id("events"),
  name: v.string(),
  type: eventType,
  startsAt: v.number(),
  /** "tablet": started on VenomTime, so its place may be empty. */
  importedFrom: v.optional(v.literal("tablet")),
  /** Sent only as false: a tablet meeting that asks for no sign-ups (eventAudienceRules.asksForSignups). */
  asksForSignups: v.optional(v.literal(false)),
  /** `lib/transportation.eventLocation` ("On site" when onsite, else `destination`), trimmed; null when empty. */
  location: v.union(v.string(), v.null()),
  /** True when the event belongs to a repeating series (`seriesId`) or mirrors a recurring calendar event (`calendarRecurring`). */
  repeats: v.boolean(),
  /** Confirmed, active current-season students (`participants.by_eventId_and_status` confirmed, up to 500), so far while Whole Team enrollment runs. */
  signedUp: v.number(),
  /** Permission forms; null when the event needs no forms (`permissionRequired` false). */
  forms: v.union(formsCounts, v.null()),
  /**
   * Null for an event more than COACH_HOME_DETAILS_DAYS Chicago calendar days ahead: the page shows no details for it, so they
   * are not read. Otherwise travel.transportSummary: notApplicable (`teamTransportEnabled` false), ready, or open with seatsNeeded = demand - seats
   * (0 when it is open for another reason, such as a tow-capable driver still needed or Whole Team enrollment not finished).
   */
  transport: v.union(
    v.object({ state: v.literal("ready") }),
    v.object({ state: v.literal("open"), seatsNeeded: v.number() }),
    v.object({ state: v.literal("notApplicable") }),
    v.null(),
  ),
  /**
   * Null beyond COACH_HOME_DETAILS_DAYS, as transport. Otherwise rooms, as eventReadiness `rooming`: notApplicable unless overnight with rooming on; final when every room group
   * (`roomGroups.by_eventId`, up to 100) is finalized and not under review and every signed-up student is in one; else notFinal (also while
   * Whole Team enrollment is not finished).
   */
  rooms: v.union(v.literal("final"), v.literal("notFinal"), v.literal("notApplicable"), v.null()),
  /**
   * Volunteer places filled and offered across the event's live jobs and slots (lib/volunteerOverview.eventVolunteerCounts, the
   * count on the Events list); null when the event has no job, and beyond COACH_HOME_DETAILS_DAYS, as transport.
   */
  volunteerSpots: v.union(v.object({ filled: v.number(), capacity: v.number() }), v.null()),
});

const volunteerItem = v.object({
  /** "list" = a volunteer list (volunteerStaff.listLists), "eventJob" = an event job (volunteerStaff.eventJobs). */
  kind: v.union(v.literal("list"), v.literal("eventJob")),
  jobId: v.id("volunteerJobs"),
  /** Event jobs: the event, so the row can open the event's volunteer jobs; null for lists. */
  eventId: v.union(v.id("events"), v.null()),
  /** The job title (`volunteerJobs.title`). */
  name: v.string(),
  /** Event jobs: the event's name, so the client can write "Pit snacks for Week 1 Regional"; null for lists. */
  eventName: v.union(v.string(), v.null()),
  /** Places filled and offered across all of the job's upcoming slots (starting after asOf), full ones included. */
  filled: v.number(),
  capacity: v.number(),
  /** Start of the job's next slot that still has a place open; event-kind slots follow the event's start. */
  nextSpotStartsAt: v.number(),
});

const attendanceRecalc = v.union(v.literal("uninitialized"), v.literal("running"), v.literal("failed"), v.literal("complete"));

const seasonPlanState = v.union(
  v.literal("draft"), v.literal("reviewing"), v.literal("draining"), v.literal("applying"),
  v.literal("verifying"), v.literal("failed"), v.literal("complete"), v.literal("cancelled"),
);

const summaryReturns = v.object({
  /** "Needs you" counts. Each count row hides at zero. */
  needsYou: v.object({
    /** admin.listJoinRequests reach: `joinRequests.by_status` pending (all seasons, as that page), take 101; capped => "100+". */
    joinRequests: cappedCount,
    /**
     * withdrawals.pendingWithdrawals reach: `withdrawalRequests.by_status` "pending", and "processing" whose money step stopped
     * (`financialOperationJobs` state "failed", shown there as "Needs Coach review"), take 101 of each, keeping requests whose student
     * and event are in this season (as that query does). One still running needs nobody, so it is not counted.
     */
    withdrawalRequests: cappedCount,
    /**
     * Active students of this season whose FIRST registration is reported done and waits for a Coach (`firstRegistrationStates.by_studentId`
     * status "awaitingVerification"). capped = more than 100, or the roster is longer than MAX_ROSTER.
     */
    firstRegistrations: cappedCount,
    /**
     * withdrawals.wholeTeamLeaveNoticesPage: `wholeTeamLeaveNotices.by_seasonId_and_dismissedAt` undismissed, newest 101, keeping
     * notices whose student and event are in this season (as that query does).
     */
    wholeTeamLeaveNotices: cappedCount,
    /** bulkInvites.listConnectionRequests: `bulkInviteConnectionRequests.by_seasonId_and_status` pending, take 101. Count only. */
    connectionRequests: cappedCount,
    /**
     * assistantKeys.listPendingRequests: this Coach's `assistantRequests.by_coachId_and_status_and_createdAt` pending, take 101,
     * excluding expired (expiresAt <= asOf), unknown operations and the "requests" category, as that query does.
     */
    assistantRequests: cappedCount,
    /**
     * workflowSummaries.profileCorrections: `profileCorrectionRequests.by_seasonId_and_status` pending, take 101, keeping requests
     * for active students of this season (as that query does).
     */
    profileCorrections: cappedCount,
    /**
     * Sign-ups the Coach can approve or decline: `participants.by_eventId_and_status` "pending" rows of students active this season,
     * on events that are not archived or cancelled. The staff Events list (workflowSummaries.waitingSignupsForEvents) also counts
     * inactive students' rows, which nobody can approve or decline. Events under way first, then the shared upcoming read, up to
     * MAX_SIGNUP_EVENTS. capped = more than 100, or the count may be short: some events, sign-ups or students were not read.
     * eventId: the first of those events with such a sign-up (one under way first, then by start time), so the page can open it: the
     * Events list shows no waiting count on a repeating series' card. eventName: that event's name. Both null when count is 0.
     */
    signupsToApprove: v.object({ count: v.number(), capped: v.boolean(), eventId: v.union(v.id("events"), v.null()), eventName: v.union(v.string(), v.null()) }),
    /**
     * eventCalendar.syncProblems: events still to end (endsAt > asOf, calendarChoice set) in `calendarSyncState` failed or
     * conflict via `events.by_seasonId_and_calendarSyncState_and_archived_and_startsAt` (newest start first, 100 per state);
     * 0 when Team Calendar writes are disabled (as that query, which lists only the first few). more = a read cap was reached.
     */
    calendarSyncProblems: v.object({ count: v.number(), more: v.boolean() }),
    /**
     * calendarState.status: `timeclockCalendarSync.by_key` "team" with `calendarSyncStale(now = asOf)`, but only when the
     * Timeclock calendar is configured (an unconfigured deployment never "stopped updating").
     */
    timeclockCalendarStale: v.boolean(),
    /**
     * Permission forms for events starting after asOf through Chicago calendar day COACH_HOME_FORMS_WINDOW_DAYS (today = day 0)
     * with at least one form missing, soonest first, at most COACH_HOME_FORMS_DUE_EVENTS. Events from the shared upcoming read,
     * not archived or cancelled, permissionRequired. An event whose Whole Team enrollment is not finished is not listed (its
     * count is not known yet, as in eventReadiness) and sets `more`. The client splits them into red (within 7 days) and gold (8 to 14 days).
     */
    formsDue: v.object({
      events: v.array(formsDueEvent),
      /** True when more events in the window have (or may have) missing forms than are listed. */
      more: v.boolean(),
    }),
  }),
  /**
   * The next COACH_HOME_COMING_UP events by START time (`events.by_seasonId_and_startsAt` after asOf, up to 300 read, not
   * archived or cancelled), one per repeating series (its earliest upcoming occurrence). Not app.listEvents.
   */
  comingUp: v.array(comingUpEvent),
  /**
   * `lib/permissionSigningMode.permissionSigningPaused` (season-wide): applies to every forms count above and in comingUp
   * ("N permission forms not open yet" wording, no fact line).
   */
  signingPaused: v.boolean(),
  volunteerNeeds: v.object({
    /**
     * Up to COACH_HOME_VOLUNTEER_ITEMS volunteer lists and event jobs that have an open spot, one row per job, soonest open spot
     * first (sorted by nextSpotStartsAt, then title).
     */
    items: v.array(volunteerItem),
    /**
     * Unfilled spots (slots with a place left, not places) from lib/volunteerOverview.collectOpenSpots, "upcoming" window, up to
     * OPEN_SPOTS_SUMMARY_LIMIT: the number the Volunteers page shows with All upcoming selected.
     */
    openSpots: v.number(),
    /** True when a limit was reached, so there are more open spots than openSpots says. */
    more: v.boolean(),
  }),
  keyDates: v.object({
    /**
     * Kickoff (Chicago midnight) from `lib/seasonCalendar.kickoffBoundaryForCompetitionYear(season.year)`; null when the date is
     * not verified. Computed, no stored field.
     */
    kickoffAt: v.union(v.number(), v.null()),
    /** First upcoming Competition event in the shared upcoming read (300 by start time); null when none. */
    nextCompetition: v.union(v.object({ eventId: v.id("events"), name: v.string(), startsAt: v.number() }), v.null()),
  }),
  seasonReminders: v.object({
    /** attendanceReportMaintenance.status: `attendanceReportBackfills.by_seasonId` state, "uninitialized" when absent. */
    attendanceRecalc,
    /**
     * seasonAdmin.overview.plan: the active season's open `seasonTransitionPlans` (`by_sourceSeasonId_and_open`; state plus
     * targetStartDate, "YYYY-MM-DD"); null when there is no plan ("Plan next season"). Not coachRoster.nextTransition.
     */
    nextSeasonPlan: v.union(v.object({ state: seasonPlanState, targetStartDate: v.string() }), v.null()),
  }),
  /**
   * True when some event facts may be incomplete: the upcoming-events or roster read, a per-event read cap or Convex's read limits
   * were reached (an unverified form counts as missing), or a listed event's Whole Team enrollment is not finished.
   */
  truncated: v.boolean(),
  /**
   * The first minute at which this answer can change just because time passed: an upcoming event or open volunteer spot starts, a
   * counted assistant request expires, a counted calendar-problem event ends, the VenomTime calendar becomes stale, or the Chicago
   * day changes. Always after the clamped asOf.
   */
  nextChangeAt: v.number(),
});

const whoIsHereStudent = v.object({
  /** Short name: preferred (else legal) first name plus the last-name initial and a period, e.g. "Avery P.". */
  displayName: v.string(),
});

const whoIsHereReturns = v.object({
  /** Distinct active, current-season students clocked in now. */
  count: v.number(),
  /** Earliest open clock-in among them; null when nobody is clocked in. */
  firstClockInAt: v.union(v.number(), v.null()),
  /** At most COACH_HOME_WHO_IS_HERE_LISTED students, earliest clock-in first. No clock-in times, ids, contact, health or money. */
  students: v.array(whoIsHereStudent),
  /** True when a read cap was reached, so some clocked-in students may be missing from count. */
  truncated: v.boolean(),
  /** The first minute at which this answer can change just because time passed: a session with a counted student ends, or the Chicago day changes. */
  nextChangeAt: v.number(),
});

// ---------- Helpers ----------

async function requireCoachHome(ctx: QueryCtx, asOf: number, message: string) {
  const user = await viewer(ctx);
  requireRole(user, "coach");
  const season = await activeSeason(ctx);
  const clamped = plausibleAsOf(asOf, [season._creationTime, user._creationTime]);
  if (clamped === null || clamped > LATEST_AS_OF) throw new ConvexError(message);
  // Creation times can have a fraction of a millisecond; the Chicago calendar helpers need whole ones.
  return { user, season, now: Math.ceil(clamped) };
}

/** `rows` read against the cap; `counted` is how many of them qualify (all of them when no rule is applied after the read). */
function capped(rows: number, counted = rows) {
  return { count: Math.min(counted, COUNT_CAP), capped: rows > COUNT_CAP };
}

/** The first whole minute at or after the earliest of these times still ahead, and never past the next Chicago midnight. asOf is whole minutes. */
function nextChange(now: number, times: readonly number[]): number {
  let next = nextChicagoMidnightAfter(now);
  for (const time of times) if (time > now) next = Math.min(next, Math.ceil(time / MINUTE) * MINUTE);
  return next;
}

/** Generational suffixes that can end a legal name but are never a family name (as studentHome). */
const NAME_SUFFIX = /^(jr|sr|ii|iii|iv|v|vi|2nd|3rd|4th)[.,]?$/i;

/** "Avery P.": the preferred (else legal) first name, then the last name's initial. No full surname leaves the server. */
function shortName(student: Doc<"students">): string {
  const words = (text: string | undefined) => (text ?? "").trim().split(/\s+/).filter(Boolean);
  const legal = words(student.legalName);
  const first = words(student.preferredName)[0] ?? words(student.firstName)[0] ?? legal[0] ?? "";
  const last = student.lastName?.trim() || (legal.slice(1).filter(word => !NAME_SUFFIX.test(word)).at(-1) ?? "");
  const initial = Array.from(last)[0]?.toLocaleUpperCase() ?? "";
  if (!first) return initial ? `${initial}.` : "Student";
  return initial ? `${first} ${initial}.` : first;
}

type Forms = { missing: number; turnedIn: number; total: number };

/** The season's active student ids, read once. `complete` is false when the roster is longer than MAX_ROSTER. */
async function activeRoster(ctx: QueryCtx, season: Doc<"seasons">) {
  const rows = await ctx.db.query("students").withIndex("by_seasonId_and_active", q => q.eq("seasonId", season._id).eq("active", true)).take(MAX_ROSTER + 1);
  return { ids: new Set(rows.slice(0, MAX_ROSTER).map(row => row._id)), complete: rows.length <= MAX_ROSTER };
}

/**
 * Per-request reads of event facts, cached so Coming up and the forms window never read the same event twice. Each step that can
 * grow checks `fits` first, so a very busy season is cut short (`state.truncated`) and never passes a Convex limit.
 */
function eventFacts(ctx: QueryCtx, season: Doc<"seasons">, roster: Awaited<ReturnType<typeof activeRoster>>) {
  const peopleCache = new Map<Id<"events">, { students: Id<"students">[]; complete: boolean }>();
  const formsCache = new Map<Id<"events">, Forms>();
  const state = { truncated: !roster.complete };

  /** True when this many more calls and documents fit under Convex's limits with the reserve kept free. */
  async function fits(calls: number, documents: number) {
    const metrics = await ctx.meta.getTransactionMetrics();
    return metrics.databaseQueries.remaining >= calls + RESERVE_CALLS && metrics.documentsRead.remaining >= documents + RESERVE_DOCUMENTS && metrics.bytesRead.remaining >= RESERVE_BYTES;
  }

  /** The event's confirmed students who are active in this season (the eventReadiness rule). */
  async function people(event: Doc<"events">) {
    const cached = peopleCache.get(event._id);
    if (cached) return cached;
    const rows = await ctx.db.query("participants").withIndex("by_eventId_and_status", q => q.eq("eventId", event._id).eq("status", "confirmed")).take(MAX_EVENT_PARTICIPANTS + 1);
    const complete = roster.complete && rows.length <= MAX_EVENT_PARTICIPANTS && !enrollmentPending(event);
    if (!complete) state.truncated = true;
    const result = { students: rows.slice(0, MAX_EVENT_PARTICIPANTS).map(row => row.studentId).filter(id => roster.ids.has(id)), complete };
    peopleCache.set(event._id, result);
    return result;
  }

  /** Same rule as eventReadiness: a form counts as turned in only when permissionAccepted; pending review stays missing. */
  async function forms(event: Doc<"events">): Promise<Forms> {
    const cached = formsCache.get(event._id);
    if (cached) return cached;
    const { students } = await people(event);
    const coverage = await ctx.db.query("permissionCoverage").withIndex("by_seasonId_and_eventId", q => q.eq("seasonId", season._id).eq("eventId", event._id)).take(MAX_COVERAGE_ROWS + 1);
    if (coverage.length > MAX_COVERAGE_ROWS) state.truncated = true;
    const accepted = new Set(coverage.slice(0, MAX_COVERAGE_ROWS).filter(row => row.state === "accepted").map(row => row.studentId));
    const toVerify = students.filter(id => accepted.has(id));
    let turnedIn = 0;
    for (let i = 0; i < toVerify.length; i++) {
      if (i % FORMS_PER_CHECK === 0 && !await fits(FORMS_PER_CHECK * CALLS_PER_FORM, FORMS_PER_CHECK * CALLS_PER_FORM)) { state.truncated = true; break; }
      if (await permissionAccepted(ctx, toVerify[i], event._id)) turnedIn += 1;
    }
    const result = { missing: students.length - turnedIn, turnedIn, total: students.length };
    formsCache.set(event._id, result);
    return result;
  }

  async function transport(event: Doc<"events">) {
    if (!teamTransportEnabled(event)) return { state: "notApplicable" as const };
    // transportSummary reads the event's sign-ups and vehicles (2 calls), then each rider and each driver.
    const most = MAX_EVENT_PARTICIPANTS + 1 + MAX_EVENT_VEHICLES + 1;
    if (!await fits(2 + most, 2 * most)) {
      state.truncated = true;
      return { state: "open" as const, seatsNeeded: 0 };
    }
    let summary: Awaited<ReturnType<typeof transportSummary>>;
    try {
      summary = await transportSummary(ctx, event);
    } catch (error) {
      // transportSummary refuses events with more than 500 sign-ups or 200 vehicles: show it as still open.
      if (!(error instanceof ConvexError)) throw error;
      state.truncated = true;
      return { state: "open" as const, seatsNeeded: 0 };
    }
    if (summary.state === "notApplicable") return { state: "notApplicable" as const };
    if (summary.state === "ready") return { state: "ready" as const };
    return { state: "open" as const, seatsNeeded: Math.max(0, summary.demand - summary.seats) };
  }

  async function rooms(event: Doc<"events">): Promise<"final" | "notFinal" | "notApplicable"> {
    if (!event.overnight || !event.roomingEnabled) return "notApplicable";
    const { students, complete } = await people(event);
    if (!complete) return "notFinal";
    const groups = await ctx.db.query("roomGroups").withIndex("by_eventId", q => q.eq("eventId", event._id)).take(MAX_ROOM_GROUPS + 1);
    if (groups.length > MAX_ROOM_GROUPS || groups.some(group => !group.finalized || group.needsReview)) return "notFinal";
    const settled = new Set(groups.map(group => group._id));
    // One read of the event's memberships (a student has at most one per event) instead of one per student.
    const memberships = await ctx.db.query("roomMemberships").withIndex("by_eventId_and_studentId", q => q.eq("eventId", event._id)).take(MAX_EVENT_PARTICIPANTS + 1);
    const roomed = new Set(memberships.filter(row => settled.has(row.groupId)).map(row => row.studentId));
    return students.every(id => roomed.has(id)) ? "final" : "notFinal";
  }

  return { people, forms, transport, rooms, fits, state };
}

/** Active students whose FIRST registration waits for a Coach, stopping once there are more than COUNT_CAP. */
async function firstRegistrationsToVerify(ctx: QueryCtx, roster: Awaited<ReturnType<typeof activeRoster>>) {
  const students = [...roster.ids];
  let waiting = 0;
  for (let i = 0; i < students.length && waiting <= COUNT_CAP; i += FIRST_STATES_AT_ONCE) {
    const states = await Promise.all(students.slice(i, i + FIRST_STATES_AT_ONCE).map(id => firstState(ctx, id)));
    waiting += states.filter(state => state?.status === "awaitingVerification").length;
  }
  return { count: Math.min(waiting, COUNT_CAP), capped: waiting > COUNT_CAP || !roster.complete };
}

/** Open volunteer spots, counted as the Volunteers page counts them. `changesAt`: the start times that change this answer. */
async function volunteerNeeds(ctx: QueryCtx, season: Doc<"seasons">, now: number) {
  const { spots, more } = await collectOpenSpots(ctx, season, now, "upcoming", OPEN_SPOTS_SUMMARY_LIMIT);
  // Spots come soonest first, so a job's first spot here is its next open one.
  const next = new Map<Id<"volunteerJobs">, OpenSpot & { startsAt: number }>();
  for (const spot of spots) {
    if (next.size >= COACH_HOME_VOLUNTEER_ITEMS) break;
    if (spot.startsAt !== null && !next.has(spot.jobId)) next.set(spot.jobId, { ...spot, startsAt: spot.startsAt });
  }
  const changesAt = spots.flatMap(spot => spot.startsAt ?? []);
  const items = [];
  for (const spot of next.values()) {
    const event = spot.eventId ? await ctx.db.get(spot.eventId) : null;
    let filled = 0, capacity = 0;
    for (const slot of await liveSlots(ctx, spot.jobId)) {
      const startsAt = slotTimes(slot, event)?.startsAt;
      if (startsAt === undefined || startsAt <= now) continue;
      filled += slot.filled;
      capacity += slot.capacity;
      changesAt.push(startsAt);
    }
    items.push({ kind: spot.jobKind, jobId: spot.jobId, eventId: spot.eventId, name: spot.jobTitle, eventName: spot.eventName, filled, capacity, nextSpotStartsAt: spot.startsAt });
  }
  return { needs: { items, openSpots: spots.length, more }, changesAt };
}

/**
 * Pending sign-ups of active students on these events (soonest first) and the first event that has one. Reading stops once more than
 * COUNT_CAP rows were read, whoever they belong to, so inactive students' rows never raise the read limit. `allRead` is false when
 * the caller left events out.
 */
async function signupsToApprove(ctx: QueryCtx, events: readonly Doc<"events">[], allRead: boolean, roster: Awaited<ReturnType<typeof activeRoster>>) {
  const most = Math.min(events.length, MAX_SIGNUP_EVENTS);
  let eventsRead = 0, rowsRead = 0, waiting = 0, pageCut = false, first: Doc<"events"> | null = null;
  while (eventsRead < most && rowsRead <= COUNT_CAP) {
    const batch = events.slice(eventsRead, Math.min(eventsRead + SIGNUP_EVENTS_AT_ONCE, most));
    const pages = await Promise.all(batch.map(event => ctx.db.query("participants").withIndex("by_eventId_and_status", q => q.eq("eventId", event._id).eq("status", "pending")).take(COUNT_CAP + 1)));
    for (const [i, page] of pages.entries()) {
      const active = page.filter(row => roster.ids.has(row.studentId));
      rowsRead += page.length;
      waiting += active.length;
      if (page.length > COUNT_CAP) pageCut = true;
      if (active.length > 0) first ??= batch[i];
    }
    eventsRead += batch.length;
  }
  return { count: Math.min(waiting, COUNT_CAP), capped: waiting > COUNT_CAP || pageCut || eventsRead < events.length || !allRead || !roster.complete, eventId: first?._id ?? null, eventName: first?.name ?? null };
}

// ---------- Queries ----------

/**
 * Every count and per-event fact on Coach Home except Team money and pinned announcements. Coach only, active season,
 * bounded reads (see each field). Minimized: counts, event facts and volunteer totals; no names of students or adults.
 */
export const summary = query({
  args: { asOf: v.number() },
  returns: summaryReturns,
  handler: async (ctx, args) => {
    const { user, season, now } = await requireCoachHome(ctx, args.asOf, "Home could not load. Reload the page and try again.");
    let truncated = false;
    // The times that change this answer without any data changing (see nextChangeAt).
    const changesAt: number[] = [];

    // ----- Needs you: counts -----
    const joinRows = await ctx.db.query("joinRequests").withIndex("by_status", q => q.eq("status", "pending")).take(COACH_HOME_JOIN_REQUEST_CAP + 1);
    const withdrawalRows = await ctx.db.query("withdrawalRequests").withIndex("by_status", q => q.eq("status", "pending")).take(COUNT_CAP + 1);
    const inSeason = async (row: { studentId: Id<"students">; eventId: Id<"events"> }) => {
      const [student, event] = await Promise.all([ctx.db.get(row.studentId), ctx.db.get(row.eventId)]);
      return student?.seasonId === season._id && event?.seasonId === season._id;
    };
    const processingRows = await ctx.db.query("withdrawalRequests").withIndex("by_status", q => q.eq("status", "processing")).take(COUNT_CAP + 1);
    const jobs = await Promise.all(processingRows.map(row => row.jobId ? ctx.db.get(row.jobId) : null));
    const stoppedRows = processingRows.filter((_, i) => jobs[i]?.state === "failed");
    const withdrawals = (await Promise.all([...withdrawalRows, ...stoppedRows].map(inSeason))).filter(Boolean).length;
    const noticeRows = await ctx.db.query("wholeTeamLeaveNotices").withIndex("by_seasonId_and_dismissedAt", q => q.eq("seasonId", season._id).eq("dismissedAt", undefined)).order("desc").take(COUNT_CAP + 1);
    const notices = (await Promise.all(noticeRows.map(inSeason))).filter(Boolean).length;
    const connectionRows = await ctx.db.query("bulkInviteConnectionRequests").withIndex("by_seasonId_and_status", q => q.eq("seasonId", season._id).eq("status", "pending")).take(COUNT_CAP + 1);
    const assistantRows = await ctx.db.query("assistantRequests").withIndex("by_coachId_and_status_and_createdAt", q => q.eq("coachId", user._id).eq("status", "pending")).take(COUNT_CAP + 1);
    const assistantWaiting = assistantRows.filter(row => row.expiresAt > now && isAssistantOperationName(row.operation) && ASSISTANT_OPERATIONS[row.operation].category !== "requests");
    changesAt.push(...assistantWaiting.map(row => row.expiresAt));

    const correctionRows = await ctx.db.query("profileCorrectionRequests").withIndex("by_seasonId_and_status", q => q.eq("seasonId", season._id).eq("status", "pending")).take(COUNT_CAP + 1);
    const corrections = (await Promise.all(correctionRows.map(row => ctx.db.get(row.studentId)))).filter(student => student?.active && student.seasonId === season._id).length;

    let syncCount = 0, syncMore = false;
    if (teamCalendarWriteEnabled()) {
      for (const syncState of ["failed", "conflict"] as const) {
        const rows = await ctx.db.query("events").withIndex("by_seasonId_and_calendarSyncState_and_archived_and_startsAt", q => q.eq("seasonId", season._id).eq("calendarSyncState", syncState).eq("archived", false)).order("desc").take(SYNC_PROBLEMS_READ + 1);
        if (rows.length > SYNC_PROBLEMS_READ) syncMore = true;
        const problems = rows.slice(0, SYNC_PROBLEMS_READ).filter(event => event.endsAt > now && event.calendarChoice !== undefined);
        syncCount += problems.length;
        changesAt.push(...problems.map(event => event.endsAt));
      }
    }

    const calendarConfigured = timeclockCalendarConfigured();
    const calendarRow = await ctx.db.query("timeclockCalendarSync").withIndex("by_key", q => q.eq("key", "team")).unique();
    const timeclockCalendarStale = calendarConfigured && calendarSyncStale({ now, configured: calendarConfigured, lastSuccessAt: calendarRow?.lastSuccessAt, error: calendarRow?.lastError });
    if (calendarConfigured && !timeclockCalendarStale && calendarRow?.lastSuccessAt !== undefined) changesAt.push(calendarRow.lastSuccessAt + CALENDAR_STALE_MS);

    // ----- Season reminders -----
    const backfill = await ctx.db.query("attendanceReportBackfills").withIndex("by_seasonId", q => q.eq("seasonId", season._id)).unique();
    const plan = await ctx.db.query("seasonTransitionPlans").withIndex("by_sourceSeasonId_and_open", q => q.eq("sourceSeasonId", season._id).eq("open", true)).unique();

    // ----- Volunteer needs (before the event facts, which use whatever reads are left) -----
    const volunteer = await volunteerNeeds(ctx, season, now);
    changesAt.push(...volunteer.changesAt);

    // ----- Upcoming events (shared by Coming up, the forms window and Key dates) -----
    const upcomingPage = await ctx.db.query("events").withIndex("by_seasonId_and_startsAt", q => q.eq("seasonId", season._id).gt("startsAt", now)).take(UPCOMING_EVENTS_READ + 1);
    if (upcomingPage.length > UPCOMING_EVENTS_READ) truncated = true;
    const upcoming = upcomingPage.slice(0, UPCOMING_EVENTS_READ).filter(event => !event.archived && !event.cancelled);
    if (upcoming.length > 0) changesAt.push(upcoming[0].startsAt);
    // Events under way stay on the Events list until they are archived, so an event that starts keeps its waiting sign-ups in the count.
    const underWayPage = await ctx.db.query("events").withIndex("by_seasonId_and_archived_and_startsAt", q => q.eq("seasonId", season._id).eq("archived", false).lte("startsAt", now)).order("desc").take(UNDER_WAY_EVENTS_READ + 1);
    const underWay = underWayPage.slice(0, UNDER_WAY_EVENTS_READ).filter(event => !event.cancelled).reverse();
    const roster = await activeRoster(ctx, season);
    const signups = await signupsToApprove(ctx, [...underWay, ...upcoming], underWayPage.length <= UNDER_WAY_EVENTS_READ && upcomingPage.length <= UPCOMING_EVENTS_READ, roster);
    const firstRegistrations = await firstRegistrationsToVerify(ctx, roster);
    const facts = eventFacts(ctx, season, roster);
    const signingPaused = await permissionSigningPaused(ctx);

    const comingUpEvents: Doc<"events">[] = [];
    const seenSeries = new Set<Id<"eventSeries">>();
    for (const event of upcoming) {
      if (comingUpEvents.length >= COACH_HOME_COMING_UP) break;
      if (event.seriesId) {
        if (seenSeries.has(event.seriesId)) continue;
        seenSeries.add(event.seriesId);
      }
      comingUpEvents.push(event);
    }
    const today = chicagoCalendarDateAt(now);
    const detailsEndDate = addDays(today, COACH_HOME_DETAILS_DAYS);
    const detailed = new Set(comingUpEvents.filter(event => chicagoCalendarDateAt(event.startsAt) <= detailsEndDate).map(event => event._id));
    const volunteerCounts = new Map((await eventVolunteerCounts(ctx, season, [...detailed])).map(row => [row.eventId, { filled: row.filled, capacity: row.capacity }]));
    const comingUp = [];
    for (const event of comingUpEvents) {
      const { students } = await facts.people(event);
      comingUp.push({
        eventId: event._id, name: event.name, type: event.type, startsAt: event.startsAt,
        location: eventLocation(event).trim() || null,
        repeats: event.seriesId !== undefined || event.calendarRecurring === true,
        signedUp: students.length,
        forms: event.permissionRequired ? await facts.forms(event) : null,
        transport: detailed.has(event._id) ? await facts.transport(event) : null,
        rooms: detailed.has(event._id) ? await facts.rooms(event) : null,
        volunteerSpots: volunteerCounts.get(event._id) ?? null,
        ...(event.importedFrom !== undefined ? { importedFrom: event.importedFrom } : {}),
        ...(asksForSignups(event) ? {} : { asksForSignups: false as const }),
      });
    }

    // ----- Needs you: permission forms in the 14-day window (Chicago calendar days) -----
    const windowEndDate = addDays(today, COACH_HOME_FORMS_WINDOW_DAYS);
    const formsDueEvents = [];
    let formsMore = false;
    for (const event of upcoming) {
      if (chicagoCalendarDateAt(event.startsAt) > windowEndDate) break;
      if (!event.permissionRequired) continue;
      if (enrollmentPending(event)) { formsMore = true; continue; }
      if (formsDueEvents.length >= COACH_HOME_FORMS_DUE_EVENTS) { formsMore = true; break; }
      if (!await facts.fits(2, MAX_EVENT_PARTICIPANTS + MAX_COVERAGE_ROWS + 2)) { formsMore = true; truncated = true; break; }
      const forms = await facts.forms(event);
      if (forms.missing > 0) formsDueEvents.push({ eventId: event._id, name: event.name, startsAt: event.startsAt, forms });
    }

    // ----- Key dates -----
    const kickoff = kickoffBoundaryForCompetitionYear(season.year);
    const competition = upcoming.find(event => event.type === "Competition");

    return {
      needsYou: {
        joinRequests: { count: Math.min(joinRows.length, COACH_HOME_JOIN_REQUEST_CAP), capped: joinRows.length > COACH_HOME_JOIN_REQUEST_CAP },
        // Either page cut, or the two together above the cap.
        withdrawalRequests: capped(Math.max(withdrawalRows.length, processingRows.length, withdrawals), withdrawals),
        firstRegistrations,
        wholeTeamLeaveNotices: capped(noticeRows.length, notices),
        connectionRequests: capped(connectionRows.length),
        assistantRequests: capped(assistantRows.length, assistantWaiting.length),
        profileCorrections: capped(correctionRows.length, corrections),
        signupsToApprove: signups,
        calendarSyncProblems: { count: syncCount, more: syncMore },
        timeclockCalendarStale,
        formsDue: { events: formsDueEvents, more: formsMore },
      },
      comingUp,
      signingPaused,
      volunteerNeeds: volunteer.needs,
      keyDates: {
        kickoffAt: "kickoffAt" in kickoff ? kickoff.kickoffAt : null,
        nextCompetition: competition ? { eventId: competition._id, name: competition.name, startsAt: competition.startsAt } : null,
      },
      seasonReminders: {
        attendanceRecalc: backfill?.state ?? "uninitialized" as const,
        nextSeasonPlan: plan ? { state: plan.state, targetStartDate: plan.targetStartDate } : null,
      },
      truncated: truncated || facts.state.truncated,
      nextChangeAt: nextChange(now, changesAt),
    };
  },
});

/**
 * Who's here now: students clocked in at Timeclock, team-wide. Coach only, active season. A team-wide copy of
 * mentorClockedIn.mySubteamClockedIn's bounded reads: OPEN `timeclockSessions.by_seasonId_and_state` (up to 20) and their open
 * `timeclockIntervals.by_sessionId_and_outAt` (no clock-out, up to 500 in total), then each student (active, current season).
 * A session past its effective end (now = clamped asOf) is treated as closed.
 */
export const whoIsHere = query({
  args: { asOf: v.number() },
  returns: whoIsHereReturns,
  handler: async (ctx, args) => {
    const { season, now } = await requireCoachHome(ctx, args.asOf, "Clocked-in students could not load. Reload the page and try again.");
    let truncated = false;
    const sessions = await ctx.db.query("timeclockSessions").withIndex("by_seasonId_and_state", q => q.eq("seasonId", season._id).eq("state", "open")).take(MAX_OPEN_SESSIONS + 1);
    if (sessions.length > MAX_OPEN_SESSIONS) truncated = true;
    // Earliest open clock-in per student (a student holds one open clock-in at a time; this only guards odd data).
    const clockedIn = new Map<Id<"students">, number>();
    // Each open session's end and its clocked-in students: only a session that shows someone counted can change the answer by ending.
    const openSessions: { effectiveEnd: number; studentIds: Id<"students">[] }[] = [];
    let intervalsRead = 0;
    for (const session of sessions.slice(0, MAX_OPEN_SESSIONS)) {
      if (now >= session.effectiveEnd) continue;
      const budget = Math.min(MAX_GROUP_SIZE * 2, MAX_OPEN_INTERVALS - intervalsRead);
      if (budget <= 0) { truncated = true; break; }
      const open = await ctx.db.query("timeclockIntervals").withIndex("by_sessionId_and_outAt", q => q.eq("sessionId", session._id).eq("outAt", undefined)).take(budget + 1);
      if (open.length > budget) truncated = true;
      intervalsRead += Math.min(open.length, budget);
      openSessions.push({ effectiveEnd: session.effectiveEnd, studentIds: open.slice(0, budget).map(interval => interval.studentId) });
      for (const interval of open.slice(0, budget)) {
        const earlier = clockedIn.get(interval.studentId);
        if (earlier === undefined || interval.inAt < earlier) clockedIn.set(interval.studentId, interval.inAt);
      }
    }
    const counted = new Set<Id<"students">>();
    const here: { displayName: string; clockedInAt: number }[] = [];
    for (const [studentId, clockedInAt] of clockedIn) {
      const student = await ctx.db.get(studentId);
      if (!student || !student.active || student.seasonId !== season._id) continue;
      counted.add(studentId);
      here.push({ displayName: shortName(student), clockedInAt });
    }
    here.sort((a, b) => a.clockedInAt - b.clockedInAt || a.displayName.localeCompare(b.displayName));
    return {
      count: here.length,
      firstClockInAt: here[0]?.clockedInAt ?? null,
      students: here.slice(0, COACH_HOME_WHO_IS_HERE_LISTED).map(({ displayName }) => ({ displayName })),
      truncated,
      nextChangeAt: nextChange(now, openSessions.filter(session => session.studentIds.some(id => counted.has(id))).map(session => session.effectiveEnd)),
    };
  },
});
