import { ConvexError, v, type Infer } from "convex/values";
import { isShortMeeting } from "../shared/short-meetings";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { changeRequired, MAX_REQUIRED_CHANGES, setRequiredFor } from "./attendanceOperations";
import { seriesSplits } from "./eventSeries";
import { activeSeason, audit, isCoachOrTravelLead, maybeViewer, requireRole, viewer, type AppUser } from "./lib/access";
import { assistantJobFields, remarkAssistantJob } from "./lib/assistantAudit";
import { quoted } from "./lib/assistantOpKit";
import { publicErrorMessage, savedPublicError } from "./lib/publicErrors";
import { choiceForKey, isOneWay, meetingFacts, needsSaving, requiredRefusal, takeFromUnfinishedJobs, unfinishedRequiredJobs, withChoiceFrom, wouldChange, type MeetingFacts } from "./lib/requiredChoice";
import { verifiedKickoffAt } from "./lib/requiredMeetingDay";
import { MAX_SERIES_ROWS_SCAN } from "./lib/seriesGenerate";
import { requireTimeclockSeasonWritable, timeclockTransitionLocked } from "./lib/timeclockTransition";

/**
 * Choosing whether meetings are Required: one meeting, this and all later ones of its series, or the whole series (rules in
 * lib/requiredChoice.ts). One meeting is changed at once. For the others the choice is saved on the series first, so meetings
 * added from then on follow it, and a job goes through the meetings that exist: held ones through setRequiredFor's rules, at most
 * 7 per transaction. The job's row lists the meetings still to do, so it can stop and go on, and finishing it twice is harmless.
 * Clock times, sign-ups, notices and fees never change, and nobody is notified.
 */

const scopeValidator = v.union(v.literal("this"), v.literal("thisAndLater"), v.literal("series"));
export type RequiredScope = Infer<typeof scopeValidator>;

/** Upcoming meetings looked at in one step, besides the held ones. */
const ROWS_PER_STEP = 25;
/** A step takes seconds: a running job that hasn't moved for this long was interrupted. */
const STALLED_AFTER = 2 * 60_000;
const COACH_ONLY = "Only a Coach can change whether a meeting is Required.";
const TOO_MANY = `This series has more than ${MAX_SERIES_ROWS_SCAN} meetings here, too many to change together. Change its meetings one at a time instead.`;
const STOPPED = "Some meetings were not changed. Choose Try again to finish the rest.";

/** Every meeting a scope covers, as it is now; empty when the event is gone or too many are in its series. For the assistant. */
export async function scopeFacts(ctx: QueryCtx, eventId: Id<"events">, scope: RequiredScope): Promise<MeetingFacts[]> {
  const event = await ctx.db.get(eventId), season = event && await ctx.db.get(event.seasonId);
  return event && season ? await factsFor(ctx, await meetingsIn(ctx, event, scope) ?? [], season) : [];
}

/** The meetings a scope covers, in series order. Later means by the series' own dates, also for a meeting moved to another day. */
async function meetingsIn(ctx: QueryCtx, event: Doc<"events">, scope: RequiredScope): Promise<Doc<"events">[] | null> {
  if (scope === "this") return [event];
  const { seriesId, seriesOccurrenceKey } = event;
  if (!seriesId) return [];
  const fromKey = scope === "series" ? "" : seriesOccurrenceKey ?? "";
  const rows = await ctx.db.query("events").withIndex("by_seriesId_and_seriesOccurrenceKey", q => q.eq("seriesId", seriesId).gte("seriesOccurrenceKey", fromKey)).take(MAX_SERIES_ROWS_SCAN + 1);
  return rows.length > MAX_SERIES_ROWS_SCAN ? null : rows;
}

async function factsFor(ctx: QueryCtx, rows: Doc<"events">[], season: Doc<"seasons">): Promise<MeetingFacts[]> {
  const kickoffAt = verifiedKickoffAt(season.year), now = Date.now();
  return await Promise.all(rows.map(row => meetingFacts(ctx, row, season, kickoffAt, now)));
}

/** Why the series as a whole can't be Required, as the end of a sentence; null when it can. */
const seriesRefusal = (series: Doc<"eventSeries">, fromKey: string) => requiredRefusal({ ...series.template, countsRequired: choiceForKey(series.requiredChoices, fromKey) }, series.name);

const refusalSentence = (name: string | null, refusal: string) => `${quoted(name)} ${refusal}`;

/** Why this one meeting can't be Required, as a sentence. */
function meetingRefusal(facts: MeetingFacts, name: string | null): string | null {
  if (facts.state === "canceled") return refusalSentence(name, "was canceled, so it never counts.");
  if (facts.state === "notHeld") return refusalSentence(name, "ended without being opened in VenomTime, so it doesn't count.");
  return facts.refusal && !facts.required ? refusalSentence(name, facts.refusal) : null;
}

export type RequiredPlan = { season: Doc<"seasons">; event: Doc<"events">; series: Doc<"eventSeries"> | null; fromKey: string; meetings: MeetingFacts[] };

/**
 * What setting this choice would touch, after every check that can refuse it. Used by the change itself and by the assistant's
 * preview. `shownName`: what a refusal may call the event, for a key that may not see its name.
 */
export async function requiredPlan(ctx: QueryCtx, actor: AppUser, args: { eventId: Id<"events">; required: boolean; scope: RequiredScope }, shownName: (event: Doc<"events">) => Promise<string | null> = async event => event.name): Promise<RequiredPlan> {
  if (actor.role !== "coach") throw new ConvexError(COACH_ONLY);
  const season = await activeSeason(ctx);
  await requireTimeclockSeasonWritable(ctx, season._id);
  const event = await ctx.db.get(args.eventId);
  if (!event || event.seasonId !== season._id) throw new ConvexError("This meeting isn't in this season, so nothing was changed. Reload the page and choose again.");
  const series = event.seriesId ? await ctx.db.get(event.seriesId) : null;
  if (args.scope !== "this" && !series) throw new ConvexError("This meeting doesn't repeat. Choose this meeting only.");
  const rows = await meetingsIn(ctx, event, args.scope);
  if (!rows) throw new ConvexError(TOO_MANY);
  const meetings = await factsFor(ctx, rows, season);
  const fromKey = args.scope === "thisAndLater" ? event.seriesOccurrenceKey ?? "" : "";
  if (args.required) {
    const refusal = args.scope === "this" ? meetingRefusal(meetings[0], await shownName(event)) : null;
    if (refusal) throw new ConvexError(`${refusal} Nothing was changed.`);
    const whole = series && args.scope !== "this" ? seriesRefusal(series, fromKey) : null;
    if (whole) throw new ConvexError(`${refusalSentence(await shownName(event), whole)} Nothing was changed.`);
  }
  return { season, event, series, fromKey, meetings };
}

/** `setForEvent` as this actor (the signed-in viewer, or an assistant key's Coach). `plan`: requiredPlan's, when the caller has it from this transaction. `shownTitle`: as setRequiredFor's. */
export async function setRequiredChoiceFor(ctx: MutationCtx, actor: AppUser, args: { eventId: Id<"events">; required: boolean; scope: RequiredScope }, plan?: RequiredPlan, shownTitle?: Parameters<typeof setRequiredFor>[3]): Promise<{ meetings: number; jobId: Id<"requiredChoiceJobs"> | null }> {
  requireRole(actor, "coach");
  const { season, series, fromKey, meetings } = plan ?? await requiredPlan(ctx, actor, args);
  const { required, scope } = args;
  await takeFromUnfinishedJobs(ctx, await unfinishedRequiredJobs(ctx, season._id), meetings.map(row => row.event._id));
  const changes = meetings.filter(row => wouldChange(row, required)).length;
  if (scope === "this" || !series) {
    const [facts] = meetings;
    if (facts.state === "held") await setRequiredFor(ctx, actor, { sessionIds: facts.sessions.map(session => session.sessionId), required }, shownTitle);
    // Required on an event that can't be: it isn't saved, because that alone could end the Required it counts as now.
    else if (needsSaving(facts, required)) await saveChoice(ctx, actor, facts, required);
    return { meetings: changes, jobId: null };
  }
  const requiredChoices = withChoiceFrom(series.requiredChoices, fromKey, required);
  if (JSON.stringify(requiredChoices) !== JSON.stringify(series.requiredChoices ?? [])) {
    await ctx.db.patch(series._id, { requiredChoices });
    await audit(ctx, actor, "eventSeries", series._id, "setRequiredChoice", { requiredChoices: series.requiredChoices ?? [] }, { requiredChoices });
  }
  const pending = meetings.filter(row => needsSaving(row, required)).map(row => row.event._id);
  for (const old of await ctx.db.query("requiredChoiceJobs").withIndex("by_groupKey_and_state", q => q.eq("groupKey", series._id).eq("state", "complete")).take(20)) await ctx.db.delete(old._id);
  if (!pending.length) return { meetings: 0, jobId: null };
  const now = Date.now();
  const jobId = await ctx.db.insert("requiredChoiceJobs", { ...assistantJobFields(ctx), groupKey: series._id, seasonId: season._id, actorId: actor._id, required, scope, state: "running", pending, total: pending.length, changed: 0, skipped: 0, startedAt: now, updatedAt: now });
  await ctx.scheduler.runAfter(0, internal.requiredMeetings.run, { jobId });
  return { meetings: changes, jobId };
}

async function saveChoice(ctx: MutationCtx, actor: AppUser, facts: MeetingFacts, required: boolean) {
  if (facts.event.countsRequired === required) return;
  await ctx.db.patch(facts.event._id, { countsRequired: required });
  await audit(ctx, actor, "events", facts.event._id, "setRequiredChoice", { countsRequired: facts.event.countsRequired ?? null }, { countsRequired: required });
}

/**
 * Coach: choose Required or Not required for one meeting, for it and all later ones of its series, or for the whole series.
 * `meetings`: how many change what they count as. `jobId`: the job doing it, or null when it is already done.
 */
export const setForEvent = mutation({
  args: { eventId: v.id("events"), required: v.boolean(), scope: scopeValidator },
  returns: v.object({ meetings: v.number(), jobId: v.union(v.id("requiredChoiceJobs"), v.null()) }),
  handler: async (ctx, args) => await setRequiredChoiceFor(ctx, await viewer(ctx), args),
});

export const stalled = (job: Doc<"requiredChoiceJobs">) => job.state === "running" && job.updatedAt < Date.now() - STALLED_AFTER;

/** Coach: go on with a change that stopped partway. Does nothing while it is still running or when it is finished. */
export const retry = mutation({
  args: { jobId: v.id("requiredChoiceJobs") }, returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await viewer(ctx);
    if (actor.role !== "coach") throw new ConvexError(COACH_ONLY);
    const season = await activeSeason(ctx), job = await ctx.db.get(args.jobId);
    if (!job || job.seasonId !== season._id) throw new ConvexError("This change isn't in this season. Reload the page to see the meetings as they are now.");
    await requireTimeclockSeasonWritable(ctx, season._id);
    if (job.state !== "failed" && !stalled(job)) return null;
    // The Coach who chose Try again makes the remaining changes, not the assistant key that may have started it.
    await ctx.db.patch(job._id, { state: "running", lastError: undefined, actorId: actor._id, assistantKeyId: undefined, assistantKeyName: undefined, assistantApproval: undefined, updatedAt: Date.now() });
    await audit(ctx, actor, "requiredChoiceJobs", job._id, "retryRequiredChoice", { actorId: job.actorId, assistantKeyId: job.assistantKeyId, assistantKeyName: job.assistantKeyName }, { required: job.required, scope: job.scope, left: job.pending.length });
    await ctx.scheduler.runAfter(0, internal.requiredMeetings.run, { jobId: job._id });
    return null;
  },
});

/** Refuses while a change to several meetings isn't finished, before a season is closed. One that stopped can always be ended: by Try again or a newer choice. */
export async function requireNoUnfinishedRequiredJobs(ctx: QueryCtx, seasonId: Id<"seasons">) {
  const jobs = await unfinishedRequiredJobs(ctx, seasonId), stopped = jobs.find(job => job.state === "failed" || stalled(job));
  if (stopped) throw new ConvexError("A change to which meetings are Required stopped partway. Go to Attendance, then Required meetings, and select Try again. Then confirm the season change again.");
  if (jobs.length) throw new ConvexError("Meetings are still being changed to Required or Not required. Wait until that finishes, then confirm the season change again.");
}

/** One step, and the next one after it. A step that fails changes nothing itself, and the job says so. */
export const run = internalMutation({
  args: { jobId: v.id("requiredChoiceJobs") }, returns: v.null(),
  handler: async (ctx, args) => {
    try {
      if (await ctx.runMutation(internal.requiredMeetings.step, args)) await ctx.scheduler.runAfter(0, internal.requiredMeetings.run, args);
    } catch (error) {
      const job = await ctx.db.get(args.jobId);
      if (job?.state === "running") await ctx.db.patch(job._id, { state: "failed", lastError: savedPublicError(error, STOPPED), updatedAt: Date.now() });
    }
    return null;
  },
});

/** Returns whether meetings are left. Each meeting is looked at again here: VenomTime may have opened it since the choice was made. */
export const step = internalMutation({
  args: { jobId: v.id("requiredChoiceJobs") }, returns: v.boolean(),
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.jobId);
    if (!job || job.state !== "running") return false;
    remarkAssistantJob(ctx, job);
    const actor = await ctx.db.get(job.actorId), season = await activeSeason(ctx);
    if (!actor || actor.role !== "coach" || !actor.active || actor.archivedAt !== undefined) throw new ConvexError("The person who started this is no longer a Coach here, so the rest was not changed. Another Coach can choose Try again.");
    if (season._id !== job.seasonId) throw new ConvexError("The season changed before this finished, so the rest was not changed.");
    await requireTimeclockSeasonWritable(ctx, season._id);
    const kickoffAt = verifiedKickoffAt(season.year), now = Date.now();
    let done = 0, sessions = 0, { changed, skipped } = job;
    for (const eventId of job.pending.slice(0, ROWS_PER_STEP)) {
      const event = await ctx.db.get(eventId);
      if (event && event.seasonId === season._id) {
        const facts = await meetingFacts(ctx, event, season, kickoffAt, now), changes = wouldChange(facts, job.required);
        const sessionIds = changes ? facts.sessions.filter(session => session.required !== job.required).map(session => session.sessionId) : [];
        if (sessions && sessions + sessionIds.length > MAX_REQUIRED_CHANGES) break;
        if (sessionIds.length) await changeRequired(ctx, actor, { sessionIds, required: job.required });
        else if (facts.state !== "held" && needsSaving(facts, job.required)) await saveChoice(ctx, actor, facts, job.required);
        sessions += sessionIds.length;
        if (changes) changed++;
        // It was Required-able when the choice was made, and isn't any more (for example it is now for one subteam).
        if (job.required && facts.refusal && !facts.required) skipped++;
      } else skipped++;
      done++;
    }
    const pending = job.pending.slice(done);
    await ctx.db.patch(job._id, { pending, changed, skipped, updatedAt: now, ...(pending.length ? {} : { state: "complete" as const }) });
    return pending.length > 0;
  },
});

const scopeCounts = v.object({
  /** Meetings that count (canceled ones and ones that ended unopened are left out), and how many of them were held. */
  meetings: v.number(), held: v.number(),
  /** How many would change if Required, or Not required, were chosen, and how many of those were held. */
  toRequired: v.number(), toRequiredHeld: v.number(), toNotRequired: v.number(), toNotRequiredHeld: v.number(),
  /** Of the ones Required would change, those planned for an hour or less. */
  toRequiredShort: v.optional(v.number()),
  /** Meetings Required would leave as they are, because they are Outreach or only for some people. */
  cannotBeRequired: v.number(),
  /** Of the ones Not required would change, those that couldn't be marked Required again. */
  oneWay: v.number(),
  /** Why Required can't be chosen for this scope, or null. Not required always can. */
  requiredBlocker: v.union(v.string(), v.null()),
});

function countsOf(rows: MeetingFacts[], requiredBlocker: string | null): Infer<typeof scopeCounts> {
  const counted = rows.filter(row => row.state === "held" || row.state === "upcoming");
  const changing = (required: boolean) => counted.filter(row => wouldChange(row, required));
  const heldIn = (list: MeetingFacts[]) => list.filter(row => row.state === "held").length;
  const on = requiredBlocker ? [] : changing(true), off = changing(false);
  return { meetings: counted.length, held: heldIn(counted), toRequired: on.length, toRequiredHeld: heldIn(on), toRequiredShort: on.filter(row => row.short).length, toNotRequired: off.length, toNotRequiredHeld: heldIn(off), cannotBeRequired: counted.filter(row => row.refusal && !row.required).length, oneWay: off.filter(isOneWay).length, requiredBlocker };
}

const jobFields = {
  jobId: v.id("requiredChoiceJobs"), scope: v.union(v.literal("thisAndLater"), v.literal("series")), required: v.boolean(), state: v.union(v.literal("running"), v.literal("failed"), v.literal("complete")),
  total: v.number(), done: v.number(), changed: v.number(), skipped: v.number(), error: v.union(v.string(), v.null()), canRetry: v.boolean(), updatedAt: v.number(),
};

const details = v.object({
  choice: v.union(v.boolean(), v.null()), required: v.boolean(),
  state: v.union(v.literal("upcoming"), v.literal("held"), v.literal("notHeld"), v.literal("canceled")),
  decidedBy: v.union(v.literal("choice"), v.literal("weekday"), v.literal("notOnTeamCalendar"), v.literal("outreach"), v.literal("audience"), v.literal("doesNotCount")),
  canChange: v.boolean(), blocker: v.union(v.string(), v.null()),
  thisMeeting: scopeCounts, thisAndLater: v.union(scopeCounts, v.null()), series: v.union(scopeCounts, v.null()), seriesBlocker: v.union(v.string(), v.null()),
  /** What meetings the series still adds will get (`choice`: null when no one has chosen; `short`: planned for an hour or less), or null when it adds none. */
  later: v.union(v.object({ choice: v.union(v.boolean(), v.null()), short: v.optional(v.boolean()) }), v.null()),
  /** "This and following" split the series here (YYYY-MM-DD): this part begins on `splitBefore` and ends before `splitAfter`. The scopes stop there. */
  splitBefore: v.union(v.string(), v.null()), splitAfter: v.union(v.string(), v.null()),
  job: v.union(v.null(), v.object(jobFields)),
});
export type RequiredDetails = Infer<typeof details>;

function decidedBy(facts: MeetingFacts): RequiredDetails["decidedBy"] {
  if (facts.state === "canceled" || facts.state === "notHeld") return "doesNotCount";
  if (facts.outreach) return "outreach";
  if (facts.refusal && !facts.required) return "audience";
  if (facts.choice !== null) return "choice";
  return facts.state === "upcoming" && facts.event.calendarChoice === undefined && facts.event.calendarEventId === undefined ? "notOnTeamCalendar" : "weekday";
}

const jobRow = (job: Doc<"requiredChoiceJobs">) => ({ jobId: job._id, scope: job.scope, required: job.required, state: job.state, total: job.total, done: job.total - job.pending.length, changed: job.changed, skipped: job.skipped, error: job.state === "failed" ? publicErrorMessage(job.lastError) : null, canRetry: job.state === "failed" || stalled(job), updatedAt: job.updatedAt });

async function jobFor(ctx: QueryCtx, event: Doc<"events">): Promise<RequiredDetails["job"]> {
  // An unfinished job is also shown on a meeting that an edit has since moved to a new series.
  const unfinished = (await unfinishedRequiredJobs(ctx, event.seasonId)).filter(job => job.groupKey === event.seriesId || job.pending.includes(event._id));
  const job = unfinished.sort((a, b) => b.startedAt - a.startedAt)[0] ?? (event.seriesId ? await ctx.db.query("requiredChoiceJobs").withIndex("by_groupKey_and_state", q => q.eq("groupKey", event.seriesId!).eq("state", "complete")).order("desc").first() : null);
  return job && jobRow(job);
}

/** What a Coach or Travel Lead sees about Required on one event of this season, or null. */
export async function requiredDetailsFor(ctx: QueryCtx, actor: AppUser, eventId: Id<"events">): Promise<RequiredDetails | null> {
  if (!isCoachOrTravelLead(actor)) return null;
  const event = await ctx.db.get(eventId);
  const season = event && await ctx.db.get(event.seasonId);
  if (!event || season?.status !== "active") return null;
  const series = event.seriesId ? await ctx.db.get(event.seriesId) : null;
  const rows = series ? await meetingsIn(ctx, event, "series") : null;
  const [facts] = await factsFor(ctx, [event], season);
  const all = rows && await factsFor(ctx, rows, season);
  const key = event.seriesOccurrenceKey ?? "";
  const refusal = (fromKey: string) => { const found = series && seriesRefusal(series, fromKey); return found ? refusalSentence(series.name, found) : null; };
  const splits = series ? await seriesSplits(ctx, series) : { before: null, after: null };
  const blocker = actor.role !== "coach" ? COACH_ONLY : await timeclockTransitionLocked(ctx, season._id) ? "The season is being updated, so this can't change right now. Try again after the season change is finished." : null;
  return {
    choice: facts.choice, required: facts.required, state: facts.state, decidedBy: decidedBy(facts), canChange: blocker === null, blocker,
    thisMeeting: countsOf([facts], meetingRefusal(facts, facts.title)),
    thisAndLater: all && countsOf(all.filter(row => (row.event.seriesOccurrenceKey ?? "") >= key), refusal(key)), series: all && countsOf(all, refusal("")), seriesBlocker: series && !rows ? TOO_MANY : null,
    later: series && series.status !== "ended" && series.status !== "cancelled" ? { choice: series.requiredChoices?.at(-1)?.required ?? null, short: isShortMeeting(0, series.durationMinutes * 60_000) } : null,
    splitBefore: splits.before, splitAfter: splits.after,
    job: await jobFor(ctx, event),
  };
}

/** For the event page: the choice, what counts right now, what can change and how many meetings each scope would change. */
export const forEvent = query({
  args: { eventId: v.id("events") }, returns: v.union(details, v.null()),
  handler: async (ctx, args) => { const actor = await maybeViewer(ctx); return actor && await requiredDetailsFor(ctx, actor, args.eventId); },
});

/** At most this many are listed; the ones that haven't moved for longest come first, so a stopped one is never left out for a running one. */
const MAX_LISTED_CHANGES = 20;

/**
 * For the Attendance page: this season's changes to several meetings that are running or stopped, with the series' name. A stopped
 * one holds up a season change, and its meetings may all be over, so it can be finished here. A Coach's only; anyone else gets none.
 */
export const unfinishedChanges = query({
  args: {}, returns: v.array(v.object({ ...jobFields, name: v.union(v.string(), v.null()) })),
  handler: async ctx => {
    if ((await maybeViewer(ctx))?.role !== "coach") return [];
    const season = await ctx.db.query("seasons").withIndex("by_status", q => q.eq("status", "active")).first();
    if (!season) return [];
    const jobs = (await unfinishedRequiredJobs(ctx, season._id)).sort((a, b) => a.updatedAt - b.updatedAt).slice(0, MAX_LISTED_CHANGES);
    return await Promise.all(jobs.map(async job => {
      const seriesId = ctx.db.normalizeId("eventSeries", job.groupKey), series = seriesId && await ctx.db.get(seriesId);
      return { ...jobRow(job), name: series?.name ?? (job.pending.length ? (await ctx.db.get(job.pending[0]))?.name : null) ?? null };
    }));
  },
});
