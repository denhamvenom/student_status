import { ConvexError, v } from "convex/values";
import { ASSISTANT_OPERATIONS, isAssistantOperationName } from "../shared/assistant-keys";
import type { Doc, Id } from "./_generated/dataModel";
import { query, type QueryCtx } from "./_generated/server";
import { configured as timeclockCalendarConfigured, writeEnabled as teamCalendarWriteEnabled } from "./eventCalendar";
import { activeSeason, requireRole, viewer } from "./lib/access";
import { calendarSyncStale } from "./lib/calendarSchedule";
import { MAX_GROUP_SIZE } from "./lib/timeclock";
import { plausibleAsOf } from "./lib/mentorMeetings";
import { permissionAccepted } from "./lib/permissionCoverage";
import { permissionSigningPaused } from "./lib/permissionSigningMode";
import { chicagoCalendarDateAt, kickoffBoundaryForCompetitionYear } from "./lib/seasonCalendar";
import { eventLocation } from "./lib/transportation";
import { eventOpenForVolunteers, liveSlots, slotTimes } from "./lib/volunteerData";
import { addDays, MAX_JOBS_PER_EVENT } from "./lib/volunteerSlots";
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
 * and never before the season or account was created; it never widens access.
 *
 * Privacy: no emails, phone numbers, addresses, health data or per-student money in either return value. Students are minors.
 * Every read is indexed and bounded by `take(...)` or `.unique()`; no `.filter` on queries.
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
export const COACH_HOME_WHO_IS_HERE_LISTED = 6;
/** Chicago calendar days ahead that permission forms count as due (day 0 = today through day 14 inclusive). */
export const COACH_HOME_FORMS_WINDOW_DAYS = 14;

/** Other "Needs you" counts (withdrawals, leave notices, connection and assistant requests): count up to 100, then "100+". */
const COUNT_CAP = 100;
/** Upcoming events read by start time (`events.by_seasonId_and_startsAt`), shared by Coming up, the forms window and Key dates. */
const UPCOMING_EVENTS_READ = 300;
/** Confirmed participants read per event (eventReadiness and transportSummary use 500). */
const MAX_EVENT_PARTICIPANTS = 500;
/** Permission coverage rows read per event (`permissionCoverage.by_seasonId_and_eventId`). */
const MAX_COVERAGE_ROWS = 1000;
/** Room groups read per event (eventReadiness uses 100). */
const MAX_ROOM_GROUPS = 100;
/** Approximate database calls spent on per-student event facts before the forms window stops adding events (truncated). */
const DETAIL_CALL_BUDGET = 2000;
/** Calendar sync problems read per state (failed, conflict), newest start first. */
const SYNC_PROBLEMS_READ = 100;
/** Volunteer lists read (volunteerStaff.listLists uses 100, newest first). */
const MAX_VOLUNTEER_LISTS = 100;
/** Event jobs read across the season, newest first. */
const MAX_EVENT_JOBS = 100;
/** Slots read per job (lib/volunteerData.liveSlots). */
const MAX_SLOTS_PER_JOB_READ = 200;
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
  /** `lib/transportation.eventLocation` ("On site" when onsite, else `destination`), trimmed; null when empty. */
  location: v.union(v.string(), v.null()),
  /** True when the event belongs to a repeating series (`seriesId`) or mirrors a recurring calendar event (`calendarRecurring`). */
  repeats: v.boolean(),
  /** Confirmed, active current-season students (`participants.by_eventId_and_status` confirmed, up to 500). */
  signedUp: v.number(),
  /** Permission forms; null when the event needs no forms (`permissionRequired` false). */
  forms: v.union(formsCounts, v.null()),
  /**
   * travel.transportSummary: notApplicable (`teamTransportEnabled` false), ready, or open with seatsNeeded = demand - seats
   * (0 when it is open for another reason, such as a tow-capable driver still needed).
   */
  transport: v.union(
    v.object({ state: v.literal("ready") }),
    v.object({ state: v.literal("open"), seatsNeeded: v.number() }),
    v.object({ state: v.literal("notApplicable") }),
  ),
  /**
   * Rooms, as eventReadiness `rooming`: notApplicable unless overnight with rooming on; final when every room group
   * (`roomGroups.by_eventId`, up to 100) is finalized and not under review and every signed-up student is in one; else notFinal.
   */
  rooms: v.union(v.literal("final"), v.literal("notFinal"), v.literal("notApplicable")),
  /**
   * Event-job volunteer spots filled/offered across the event's live slots (`volunteerJobs.by_eventId_and_removedAt`, up to 21
   * jobs, `liveSlots` per job); null when the event has no event jobs.
   */
  volunteerSlots: v.union(v.object({ filled: v.number(), capacity: v.number() }), v.null()),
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
  /** Spots filled and offered across upcoming slots (slots starting after asOf), as listLists upcomingFilled/upcomingCapacity. */
  filled: v.number(),
  capacity: v.number(),
  /** Start of the next upcoming slot, as listLists nextSlotStartsAt; event-kind slots follow the event's start. */
  nextSlotStartsAt: v.number(),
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
    /** withdrawals.pendingWithdrawals reach: `withdrawalRequests.by_status` status "pending" only (not "processing"), take 101. */
    withdrawalRequests: cappedCount,
    /**
     * withdrawals.wholeTeamLeaveNotices: `wholeTeamLeaveNotices.by_seasonId_and_dismissedAt` undismissed, take 101, keeping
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
     * eventCalendar.syncProblems: events still to end (endsAt > asOf, calendarChoice set) in `calendarSyncState` failed or
     * conflict via `events.by_seasonId_and_calendarSyncState_and_archived_and_startsAt` (newest start first, 100 per state);
     * 0 when Team Calendar writes are disabled (as that query). more = a read cap was reached.
     */
    calendarSyncProblems: v.object({ count: v.number(), more: v.boolean() }),
    /**
     * calendarState.status: `timeclockCalendarSync.by_key` "team" with `calendarSyncStale(now = asOf)`, but only when the
     * Timeclock calendar is configured (an unconfigured deployment never "stopped updating").
     */
    timeclockCalendarStale: v.boolean(),
    /**
     * Permission forms for events starting from asOf through Chicago calendar day COACH_HOME_FORMS_WINDOW_DAYS (today = day 0)
     * with at least one form missing, soonest first, at most COACH_HOME_FORMS_DUE_EVENTS. Events from the shared upcoming read,
     * not archived or cancelled, permissionRequired. The client splits them into red (within 7 days) and gold (8 to 14 days).
     */
    formsDue: v.object({
      events: v.array(formsDueEvent),
      /** True when more events in the window have (or may have) missing forms than are listed. */
      more: v.boolean(),
    }),
  }),
  /**
   * The next COACH_HOME_COMING_UP events by START time (`events.by_seasonId_and_startsAt` from asOf, up to 300 read, not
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
     * Up to COACH_HOME_VOLUNTEER_ITEMS lists and event jobs with an open spot in an upcoming slot, sorted by nextSlotStartsAt.
     * Lists: `volunteerJobs.by_seasonId_and_kind_and_removedAt` kind "list", newest 100 (as listLists). Event jobs: the same
     * index kind "eventJob", newest 100, on events still open for volunteers (`eventOpenForVolunteers`). Slots: `liveSlots`.
     */
    items: v.array(volunteerItem),
    /** Open spots (capacity - filled) across every upcoming slot of those lists and event jobs ("N volunteer slots open"). */
    openSlots: v.number(),
    /** True when a read cap was reached, so openSlots may be low. */
    truncated: v.boolean(),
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
  /** True when the upcoming-events read, a per-event read cap or the per-student read budget was reached: some counts may be low. */
  truncated: v.boolean(),
});

const whoIsHereStudent = v.object({
  /** Short name: preferred (else legal) first name plus the last-name initial and a period, e.g. "Avery P.". */
  displayName: v.string(),
  clockedInAt: v.number(),
});

const whoIsHereReturns = v.object({
  /** Distinct active, current-season students clocked in now. */
  count: v.number(),
  /** Earliest open clock-in among them; null when nobody is clocked in. */
  firstClockInAt: v.union(v.number(), v.null()),
  /** At most COACH_HOME_WHO_IS_HERE_LISTED students, earliest clock-in first. No ids, contact, health or money. */
  students: v.array(whoIsHereStudent),
  /** True when a read cap was reached, so some clocked-in students may be missing from count. */
  truncated: v.boolean(),
});

// ---------- Helpers ----------

async function requireCoachHome(ctx: QueryCtx, asOf: number, message: string) {
  const user = await viewer(ctx);
  requireRole(user, "coach");
  const season = await activeSeason(ctx);
  const now = plausibleAsOf(asOf, [season._creationTime, user._creationTime]);
  if (now === null) throw new ConvexError(message);
  return { user, season, now };
}

function capped(rows: number) {
  return { count: Math.min(rows, COUNT_CAP), capped: rows > COUNT_CAP };
}

/** "Avery P.": the preferred (else legal) first name, then the last name's initial. No full surname leaves the server. */
function shortName(student: Doc<"students">): string {
  const words = (text: string | undefined) => (text ?? "").trim().split(/\s+/).filter(Boolean);
  const legal = words(student.legalName);
  const first = words(student.preferredName)[0] ?? words(student.firstName)[0] ?? legal[0] ?? "";
  const last = student.lastName?.trim() || (legal.length > 1 ? legal[legal.length - 1] : "");
  const initial = Array.from(last)[0]?.toLocaleUpperCase() ?? "";
  if (!first) return initial ? `${initial}.` : "Student";
  return initial ? `${first} ${initial}.` : first;
}

type EventPeople = { students: Doc<"students">[]; complete: boolean };
type Forms = { missing: number; turnedIn: number; total: number };

/** Per-request reads of event facts, cached so Coming up and the forms window never read the same event twice. */
function eventFacts(ctx: QueryCtx, season: Doc<"seasons">) {
  const studentCache = new Map<Id<"students">, Doc<"students"> | null>();
  const peopleCache = new Map<Id<"events">, EventPeople>();
  const formsCache = new Map<Id<"events">, Forms>();
  const state = { calls: 0, truncated: false };

  async function people(event: Doc<"events">): Promise<EventPeople> {
    const cached = peopleCache.get(event._id);
    if (cached) return cached;
    const rows = await ctx.db.query("participants").withIndex("by_eventId_and_status", q => q.eq("eventId", event._id).eq("status", "confirmed")).take(MAX_EVENT_PARTICIPANTS + 1);
    state.calls += 1;
    const complete = rows.length <= MAX_EVENT_PARTICIPANTS;
    if (!complete) state.truncated = true;
    const students: Doc<"students">[] = [];
    for (const row of rows.slice(0, MAX_EVENT_PARTICIPANTS)) {
      let student = studentCache.get(row.studentId);
      if (student === undefined) {
        student = await ctx.db.get(row.studentId);
        studentCache.set(row.studentId, student);
        state.calls += 1;
      }
      if (student && student.active && student.seasonId === season._id) students.push(student);
    }
    const result = { students, complete };
    peopleCache.set(event._id, result);
    return result;
  }

  /** Same rule as eventReadiness: a form counts as turned in only when permissionAccepted; pending review stays missing. */
  async function forms(event: Doc<"events">): Promise<Forms> {
    const cached = formsCache.get(event._id);
    if (cached) return cached;
    const { students } = await people(event);
    const coverage = await ctx.db.query("permissionCoverage").withIndex("by_seasonId_and_eventId", q => q.eq("seasonId", season._id).eq("eventId", event._id)).take(MAX_COVERAGE_ROWS + 1);
    state.calls += 1;
    if (coverage.length > MAX_COVERAGE_ROWS) state.truncated = true;
    const acceptedState = new Set(coverage.slice(0, MAX_COVERAGE_ROWS).filter(row => row.state === "accepted").map(row => row.studentId));
    let turnedIn = 0;
    for (const student of students) {
      if (!acceptedState.has(student._id)) continue;
      state.calls += 3;
      if (await permissionAccepted(ctx, student._id, event._id)) turnedIn += 1;
    }
    const result = { missing: students.length - turnedIn, turnedIn, total: students.length };
    formsCache.set(event._id, result);
    return result;
  }

  async function transport(event: Doc<"events">) {
    let summary: Awaited<ReturnType<typeof transportSummary>>;
    try {
      summary = await transportSummary(ctx, event);
    } catch (error) {
      // transportSummary refuses events with more than 500 sign-ups or 200 vehicles: show it as still open.
      if (!(error instanceof ConvexError)) throw error;
      state.truncated = true;
      return { state: "open" as const, seatsNeeded: 0 };
    }
    state.calls += 2 + summary.ridingStudents;
    if (summary.state === "notApplicable") return { state: "notApplicable" as const };
    if (summary.state === "ready") return { state: "ready" as const };
    return { state: "open" as const, seatsNeeded: Math.max(0, summary.demand - summary.seats) };
  }

  async function rooms(event: Doc<"events">): Promise<"final" | "notFinal" | "notApplicable"> {
    if (!event.overnight || !event.roomingEnabled) return "notApplicable";
    const { students, complete } = await people(event);
    const page = await ctx.db.query("roomGroups").withIndex("by_eventId", q => q.eq("eventId", event._id)).take(MAX_ROOM_GROUPS + 1);
    state.calls += 1 + students.length;
    if (!complete || page.length > MAX_ROOM_GROUPS) return "notFinal";
    const settled = new Set(page.filter(group => group.finalized && !group.needsReview).map(group => group._id));
    if (settled.size !== page.length) return "notFinal";
    for (const student of students) {
      const membership = await ctx.db.query("roomMemberships").withIndex("by_eventId_and_studentId", q => q.eq("eventId", event._id).eq("studentId", student._id)).unique();
      if (!membership || !settled.has(membership.groupId)) return "notFinal";
    }
    return "final";
  }

  async function volunteerSlots(event: Doc<"events">) {
    const jobs = await ctx.db.query("volunteerJobs").withIndex("by_eventId_and_removedAt", q => q.eq("eventId", event._id).eq("removedAt", undefined)).take(MAX_JOBS_PER_EVENT + 1);
    state.calls += 1 + jobs.length;
    const eventJobs = jobs.filter(job => job.kind === "eventJob" && job.seasonId === season._id);
    if (eventJobs.length === 0) return null;
    if (jobs.length > MAX_JOBS_PER_EVENT) state.truncated = true;
    let filled = 0, capacity = 0;
    for (const job of eventJobs) {
      for (const slot of await liveSlots(ctx, job._id)) { filled += slot.filled; capacity += slot.capacity; }
    }
    return { filled, capacity };
  }

  return { people, forms, transport, rooms, volunteerSlots, state };
}

async function volunteerNeeds(ctx: QueryCtx, season: Doc<"seasons">, now: number) {
  let truncated = false, openSlots = 0;
  const items: { kind: "list" | "eventJob"; jobId: Id<"volunteerJobs">; eventId: Id<"events"> | null; name: string; eventName: string | null; filled: number; capacity: number; nextSlotStartsAt: number }[] = [];
  const eventCache = new Map<Id<"events">, Doc<"events"> | null>();

  async function add(job: Doc<"volunteerJobs">, event: Doc<"events"> | null) {
    const slots = await liveSlots(ctx, job._id);
    if (slots.length >= MAX_SLOTS_PER_JOB_READ) truncated = true;
    const upcoming = slots
      .map(slot => ({ slot, times: slotTimes(slot, event) }))
      .filter((row): row is { slot: typeof row.slot; times: NonNullable<typeof row.times> } => row.times !== null && row.times.startsAt > now)
      .sort((a, b) => a.times.startsAt - b.times.startsAt);
    if (upcoming.length === 0) return;
    const filled = upcoming.reduce((sum, row) => sum + row.slot.filled, 0);
    const capacity = upcoming.reduce((sum, row) => sum + row.slot.capacity, 0);
    const open = upcoming.reduce((sum, row) => sum + Math.max(0, row.slot.capacity - row.slot.filled), 0);
    openSlots += open;
    if (open > 0) items.push({ kind: job.kind, jobId: job._id, eventId: event?._id ?? null, name: job.title, eventName: event?.name ?? null, filled, capacity, nextSlotStartsAt: upcoming[0].times.startsAt });
  }

  const lists = await ctx.db.query("volunteerJobs").withIndex("by_seasonId_and_kind_and_removedAt", q => q.eq("seasonId", season._id).eq("kind", "list").eq("removedAt", undefined)).order("desc").take(MAX_VOLUNTEER_LISTS + 1);
  if (lists.length > MAX_VOLUNTEER_LISTS) truncated = true;
  for (const job of lists.slice(0, MAX_VOLUNTEER_LISTS)) await add(job, null);

  const eventJobs = await ctx.db.query("volunteerJobs").withIndex("by_seasonId_and_kind_and_removedAt", q => q.eq("seasonId", season._id).eq("kind", "eventJob").eq("removedAt", undefined)).order("desc").take(MAX_EVENT_JOBS + 1);
  if (eventJobs.length > MAX_EVENT_JOBS) truncated = true;
  for (const job of eventJobs.slice(0, MAX_EVENT_JOBS)) {
    if (!job.eventId) continue;
    let event = eventCache.get(job.eventId);
    if (event === undefined) { event = await ctx.db.get(job.eventId); eventCache.set(job.eventId, event); }
    if (!eventOpenForVolunteers(event, season, now)) continue;
    await add(job, event);
  }

  items.sort((a, b) => a.nextSlotStartsAt - b.nextSlotStartsAt || a.name.localeCompare(b.name));
  return { items: items.slice(0, COACH_HOME_VOLUNTEER_ITEMS), openSlots, truncated };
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

    // ----- Needs you: counts -----
    const joinRows = await ctx.db.query("joinRequests").withIndex("by_status", q => q.eq("status", "pending")).take(COACH_HOME_JOIN_REQUEST_CAP + 1);
    const withdrawalRows = await ctx.db.query("withdrawalRequests").withIndex("by_status", q => q.eq("status", "pending")).take(COUNT_CAP + 1);
    const noticeRows = await ctx.db.query("wholeTeamLeaveNotices").withIndex("by_seasonId_and_dismissedAt", q => q.eq("seasonId", season._id).eq("dismissedAt", undefined)).take(COUNT_CAP + 1);
    let notices = 0;
    for (const notice of noticeRows) {
      const [student, event] = await Promise.all([ctx.db.get(notice.studentId), ctx.db.get(notice.eventId)]);
      if (student?.seasonId === season._id && event?.seasonId === season._id) notices += 1;
    }
    const connectionRows = await ctx.db.query("bulkInviteConnectionRequests").withIndex("by_seasonId_and_status", q => q.eq("seasonId", season._id).eq("status", "pending")).take(COUNT_CAP + 1);
    const assistantRows = await ctx.db.query("assistantRequests").withIndex("by_coachId_and_status_and_createdAt", q => q.eq("coachId", user._id).eq("status", "pending")).take(COUNT_CAP + 1);
    const assistantWaiting = assistantRows.filter(row => row.expiresAt > now && isAssistantOperationName(row.operation) && ASSISTANT_OPERATIONS[row.operation].category !== "requests").length;

    let syncCount = 0, syncMore = false;
    if (teamCalendarWriteEnabled()) {
      for (const syncState of ["failed", "conflict"] as const) {
        const rows = await ctx.db.query("events").withIndex("by_seasonId_and_calendarSyncState_and_archived_and_startsAt", q => q.eq("seasonId", season._id).eq("calendarSyncState", syncState).eq("archived", false)).order("desc").take(SYNC_PROBLEMS_READ + 1);
        if (rows.length > SYNC_PROBLEMS_READ) syncMore = true;
        syncCount += rows.slice(0, SYNC_PROBLEMS_READ).filter(event => event.endsAt > now && event.calendarChoice !== undefined).length;
      }
    }

    const calendarConfigured = timeclockCalendarConfigured();
    const calendarRow = await ctx.db.query("timeclockCalendarSync").withIndex("by_key", q => q.eq("key", "team")).unique();
    const timeclockCalendarStale = calendarConfigured && calendarSyncStale({ now, configured: calendarConfigured, lastSuccessAt: calendarRow?.lastSuccessAt, error: calendarRow?.lastError });

    // ----- Upcoming events (shared by Coming up, the forms window and Key dates) -----
    const upcomingPage = await ctx.db.query("events").withIndex("by_seasonId_and_startsAt", q => q.eq("seasonId", season._id).gte("startsAt", now)).take(UPCOMING_EVENTS_READ + 1);
    if (upcomingPage.length > UPCOMING_EVENTS_READ) truncated = true;
    const upcoming = upcomingPage.slice(0, UPCOMING_EVENTS_READ).filter(event => !event.archived && !event.cancelled);
    const facts = eventFacts(ctx, season);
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
    const comingUp = [];
    for (const event of comingUpEvents) {
      const { students } = await facts.people(event);
      comingUp.push({
        eventId: event._id, name: event.name, type: event.type, startsAt: event.startsAt,
        location: eventLocation(event).trim() || null,
        repeats: event.seriesId !== undefined || event.calendarRecurring === true,
        signedUp: students.length,
        forms: event.permissionRequired ? await facts.forms(event) : null,
        transport: await facts.transport(event),
        rooms: await facts.rooms(event),
        volunteerSlots: await facts.volunteerSlots(event),
      });
    }

    // ----- Needs you: permission forms in the 14-day window (Chicago calendar days) -----
    const windowEndDate = addDays(chicagoCalendarDateAt(now), COACH_HOME_FORMS_WINDOW_DAYS);
    const formsDueEvents = [];
    let formsMore = false;
    for (const event of upcoming) {
      if (chicagoCalendarDateAt(event.startsAt) > windowEndDate) break;
      if (!event.permissionRequired) continue;
      if (formsDueEvents.length >= COACH_HOME_FORMS_DUE_EVENTS) { formsMore = true; break; }
      if (facts.state.calls >= DETAIL_CALL_BUDGET) { formsMore = true; truncated = true; break; }
      const forms = await facts.forms(event);
      if (forms.missing > 0) formsDueEvents.push({ eventId: event._id, name: event.name, startsAt: event.startsAt, forms });
    }

    // ----- Key dates -----
    const kickoff = kickoffBoundaryForCompetitionYear(season.year);
    const competition = upcoming.find(event => event.type === "Competition");

    // ----- Season reminders -----
    const backfill = await ctx.db.query("attendanceReportBackfills").withIndex("by_seasonId", q => q.eq("seasonId", season._id)).unique();
    const plan = await ctx.db.query("seasonTransitionPlans").withIndex("by_sourceSeasonId_and_open", q => q.eq("sourceSeasonId", season._id).eq("open", true)).unique();

    const volunteer = await volunteerNeeds(ctx, season, now);

    return {
      needsYou: {
        joinRequests: { count: Math.min(joinRows.length, COACH_HOME_JOIN_REQUEST_CAP), capped: joinRows.length > COACH_HOME_JOIN_REQUEST_CAP },
        withdrawalRequests: capped(withdrawalRows.length),
        wholeTeamLeaveNotices: capped(notices),
        connectionRequests: capped(connectionRows.length),
        assistantRequests: capped(assistantWaiting),
        calendarSyncProblems: { count: syncCount, more: syncMore },
        timeclockCalendarStale,
        formsDue: { events: formsDueEvents, more: formsMore },
      },
      comingUp,
      signingPaused,
      volunteerNeeds: volunteer,
      keyDates: {
        kickoffAt: "kickoffAt" in kickoff ? kickoff.kickoffAt : null,
        nextCompetition: competition ? { eventId: competition._id, name: competition.name, startsAt: competition.startsAt } : null,
      },
      seasonReminders: {
        attendanceRecalc: backfill?.state ?? "uninitialized" as const,
        nextSeasonPlan: plan ? { state: plan.state, targetStartDate: plan.targetStartDate } : null,
      },
      truncated: truncated || facts.state.truncated,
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
    let intervalsRead = 0;
    for (const session of sessions.slice(0, MAX_OPEN_SESSIONS)) {
      if (now >= session.effectiveEnd) continue;
      const budget = Math.min(MAX_GROUP_SIZE * 2, MAX_OPEN_INTERVALS - intervalsRead);
      if (budget <= 0) { truncated = true; break; }
      const open = await ctx.db.query("timeclockIntervals").withIndex("by_sessionId_and_outAt", q => q.eq("sessionId", session._id).eq("outAt", undefined)).take(budget + 1);
      if (open.length > budget) truncated = true;
      intervalsRead += Math.min(open.length, budget);
      for (const interval of open.slice(0, budget)) {
        const earlier = clockedIn.get(interval.studentId);
        if (earlier === undefined || interval.inAt < earlier) clockedIn.set(interval.studentId, interval.inAt);
      }
    }
    const here: { displayName: string; clockedInAt: number }[] = [];
    for (const [studentId, clockedInAt] of clockedIn) {
      const student = await ctx.db.get(studentId);
      if (!student || !student.active || student.seasonId !== season._id) continue;
      here.push({ displayName: shortName(student), clockedInAt });
    }
    here.sort((a, b) => a.clockedInAt - b.clockedInAt || a.displayName.localeCompare(b.displayName));
    return {
      count: here.length,
      firstClockInAt: here[0]?.clockedInAt ?? null,
      students: here.slice(0, COACH_HOME_WHO_IS_HERE_LISTED),
      truncated,
    };
  },
});
