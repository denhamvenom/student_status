import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import {
  cancelFutureFor, createSeriesFor, currentEndKey, editedMeeting, editFutureFor, futureMeetingsToAdd, meetingsToAdd, normalizedRule, plannedFutureEdit,
  requiredAmong, requireEndDateChange, requireFutureSplit, ruleFromArgs, ruleKeys, setEndDateFor, type CreateSeriesArgs, type EditFutureArgs,
} from "../eventSeries";
import { ConvexError } from "convex/values";
import { ASSISTANT_WEEKDAYS } from "../../shared/assistant-keys";
import { activeSeason, requireRole, type AppUser } from "./access";
import { assistantError, dollars, nothingToChange, pageOptions, plural, quoted, studentName, studentsOrName, type Args, type RunMeta } from "./assistantOpKit";
import { isOccurrence, occurrenceStart, ruleOf, todayKey } from "./seriesGenerate";
import { addDays, occurrencesBetween, type SeriesRule } from "./seriesRecurrence";
import { requireConnected } from "./assistantEventOps";
import type { RegistryPart } from "./assistantOperations";
import { countsRequiredLines, countsRequiredNote, requireAddRequiredAccess, requireCountsRequiredAccess } from "./assistantTimeclockOps";

/** Repeating meetings for assistants: list, create, change, cancel and change the end date. */

const VIRTUAL_PLACE = "Virtual (Discord)";
/** Meetings listed by events.series for each series. */
const NEXT_MEETINGS = 10;
/** Dates shown for a series with no end: a fixed number, so nothing depends on how far the daily job has added meetings. */
const OPEN_ENDED_DATES = 8;
/** Most meetings of one series a preview or fingerprint reads (the app changes at most 200 at once). */
const MAX_ROWS = 201;

// ---------- words ----------

/** A YYYY-MM-DD date as words (no time zone shift): "Jan 12, 2027", or "Tue, Jan 12, 2027" in a list of meetings. */
const dateText = (key: string) => new Date(`${key}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
const meetingText = (key: string) => new Date(`${key}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric" });
/** "18:00" → "6:00 PM". */
const timeText = (time: string) => new Date(`2000-01-01T${time}:00Z`).toLocaleTimeString("en-US", { timeZone: "UTC", hour: "numeric", minute: "2-digit" });
const listText = (items: string[]) => items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}` : items[0] ?? "";
const daysText = (weekdays: number[]) => listText([...weekdays].sort((a, b) => a - b).map(day => ASSISTANT_WEEKDAYS[day]));
const everyText = (weeks: number) => weeks === 1 ? "every week" : `every ${weeks} weeks`;
const placeText = (template: { onsite?: boolean; destination: string }) => template.onsite ? "On site (DSHS STEM Center)" : template.destination || "not set";
const quotedPlace = (place: string) => place ? quoted(place) : "none";

const NO_NOTICE = "No notice is sent to students or Parents";
// Worded so it is also right for meetings too far ahead to be on the schedule yet, which the app cancels or changes without a notice.
const TOLD = "Students and Parents are told once about meetings already on the schedule.";
const CALENDAR_UPDATED = "Team Calendar is updated.";
const FEES_KEPT = "Fees already charged are not changed; correct them on Money if needed.";
/** The first note line. `forms`: the meetings whose signed permission forms need a new signature, when there are any. */
const notice = (told: boolean, forms: string | false) => [told ? TOLD : `${NO_NOTICE}.`, forms && `Permission forms signed for ${forms} need a new signature.`].filter(Boolean).join(" ");
/** At most two note lines: the notice and forms, then everything else. */
const notes = (first: string, rest: (string | false | undefined)[]) => [first, rest.filter(Boolean).join(" ")].filter(Boolean);

// ---------- records ----------

const weekdayNumbers = (names: unknown) => (names as string[]).map(name => (ASSISTANT_WEEKDAYS as readonly string[]).indexOf(name));
const seriesIdOf = (args: Args) => args.seriesId as Id<"eventSeries">;
const hasEnd = (rule: SeriesRule) => rule.endsOnDate !== undefined || rule.maxOccurrences !== undefined;

/**
 * The meeting dates of a rule from `fromKey` on: every one when it ends (a series of 104 weekly meetings runs two years),
 * the first few when it doesn't.
 */
function ruleDates(rule: SeriesRule, fromKey: string) {
  if (rule.endsOnDate !== undefined) return ruleKeys(rule, fromKey, addDays(rule.endsOnDate, 1));
  if (rule.maxOccurrences !== undefined) return ruleKeys(rule, fromKey, addDays(rule.anchorDate, 7 * rule.intervalWeeks * rule.maxOccurrences + 7));
  return occurrencesBetween(rule, fromKey, addDays(fromKey, 7 * rule.intervalWeeks * (OPEN_ENDED_DATES + 1) + 7), OPEN_ENDED_DATES).map(occurrence => occurrence.occurrenceKey);
}

/**
 * The meetings from `fromKey` on that canceling there removes, without those somebody already canceled. Built from the
 * rule, plus the existing rows of a series that ends.
 */
function canceledMeetings(rule: SeriesRule, rows: Doc<"events">[], fromKey: string) {
  const byKey = new Map(rows.map(row => [row.seriesOccurrenceKey!, row]));
  const keys = hasEnd(rule) ? [...new Set([...byKey.keys(), ...ruleDates(rule, fromKey)])].sort() : ruleDates(rule, fromKey);
  return keys.filter(key => !byKey.get(key)?.cancelled).map(key => ({ key, ownChanges: byKey.get(key)?.seriesDetached === true }));
}
const canceledLine = ({ key, ownChanges }: { key: string; ownChanges: boolean }) => ownChanges ? `${meetingText(key)}: changed on its own, canceled too` : meetingText(key);
const scheduledCanceled = (count: number) => `${plural(count, "scheduled meeting is", "scheduled meetings are")} canceled.`;
const LATER_CANCELED = "Later meetings are canceled too.";

async function rowsBetween(ctx: QueryCtx, seriesId: Id<"eventSeries">, fromKey: string) {
  return await ctx.db.query("events").withIndex("by_seriesId_and_seriesOccurrenceKey", q => q.eq("seriesId", seriesId).gte("seriesOccurrenceKey", fromKey)).take(MAX_ROWS);
}

/**
 * The series and its meetings from `fromKey` on, as an approval depends on them. A meeting that still matches the rule
 * (the daily job adds those) says nothing the rule doesn't, so only meetings somebody canceled, changed or moved are listed.
 */
async function seriesState(ctx: QueryCtx, seriesId: Id<"eventSeries">, fromKey: string, endedCountsAsActive = false) {
  const series = await ctx.db.get(seriesId);
  if (!series) return "null";
  const rule = ruleOf(series), template = series.template;
  const changed = (await rowsBetween(ctx, series._id, fromKey)).filter(row => {
    const edit = editedMeeting(row, rule, series.name, template.destination);
    return row.cancelled || row.seriesDetached || edit.removed || edit.material;
  });
  return JSON.stringify([
    series.seasonId, endedCountsAsActive && series.status === "ended" ? "active" : series.status, series.templateRevision, series.calendarRevision ?? null, series.calendarMasterId ?? null,
    series.name, series.startDate, series.weekdays, series.intervalWeeks, series.localStartTime, series.durationMinutes, series.untilDate ?? null, series.count ?? null, series.requiredChoices ?? null,
    template.destination, template.onsite ?? false, template.mandatory ?? false, template.feeCents, template.permissionRequired,
    changed.map(row => [row._id, row.cancelled ?? false, row.seriesDetached ?? false, row.startsAt, row.endsAt, row.name, row.destination]),
  ]);
}

// ---------- events.series ----------

async function nextMeetings(ctx: QueryCtx, seriesId: Id<"eventSeries">, now: number) {
  // A few extra rows: one of today's meetings may already be over.
  const rows = await ctx.db.query("events").withIndex("by_seriesId_and_seriesOccurrenceKey", q => q.eq("seriesId", seriesId).gte("seriesOccurrenceKey", todayKey(now))).take(NEXT_MEETINGS + 5);
  return rows.filter(row => row.endsAt > now).slice(0, NEXT_MEETINGS).map(row => ({
    eventId: row._id, meetingDate: row.seriesOccurrenceKey, startsAt: row.startsAt, endsAt: row.endsAt, cancelled: row.cancelled ?? false, changedOnItsOwn: row.seriesDetached ?? false,
  }));
}

/** Only these fields: no Calendar ids or errors, student or invite ids, or template dump. */
async function seriesItem(ctx: QueryCtx, series: Doc<"eventSeries">, now: number) {
  const template = series.template;
  return {
    seriesId: series._id, name: series.name, type: template.type, place: placeText(template), weekdays: series.weekdays.map(day => ASSISTANT_WEEKDAYS[day]), everyWeeks: series.intervalWeeks,
    startTime: series.localStartTime, durationMinutes: series.durationMinutes, startDate: series.startDate, endDate: series.untilDate ?? null, meetingCount: series.count ?? null, status: series.status,
    audience: template.audienceKind ?? null, audienceSubteams: template.audienceSubteams ?? [], required: template.mandatory === true, onTeamCalendar: !!series.calendarMasterId,
    nextMeetings: await nextMeetings(ctx, series._id, now),
  };
}

// ---------- events.createSeries ----------

/** New repeating meetings for the assistant's choices: no fee, travel, overnight, permission form or FIRST requirement, and never on Team Calendar. */
function newSeries(args: Args): CreateSeriesArgs {
  if (args.endDate !== undefined && args.meetingCount !== undefined) throw assistantError("bad_request", "Send endDate or meetingCount, not both.", "Leave both out for no end date. Nothing was changed.");
  const location = args.location as "onsite" | "elsewhere" | "virtual";
  return {
    name: String(args.name), type: (args.type as CreateSeriesArgs["type"] | undefined) ?? "Team",
    ...(location === "onsite" ? { onsite: true } : {}), locationType: location === "virtual" ? "virtual" : "inPerson",
    destination: location === "virtual" ? VIRTUAL_PLACE : typeof args.destination === "string" ? args.destination : "",
    travel: "None", overnight: false, roomingEnabled: false, feeCents: 0, permissionRequired: false, firstRequired: false,
    signupMode: args.needsApproval ? "approval" : "open", allowWithdrawal: args.allowWithdrawal === true,
    ...(typeof args.capacity === "number" ? { capacity: args.capacity } : {}),
    audienceKind: args.audience as CreateSeriesArgs["audienceKind"], mandatory: args.required === true, ...(typeof args.countsRequired === "boolean" ? { countsRequired: args.countsRequired } : {}),
    ...(args.subteams ? { audienceSubteams: args.subteams as string[] } : {}), ...(args.studentIds ? { audienceStudentIds: args.studentIds as Id<"students">[] } : {}),
    rule: {
      startDate: String(args.startDate), weekdays: weekdayNumbers(args.weekdays), intervalWeeks: typeof args.everyWeeks === "number" ? args.everyWeeks : 1,
      localStartTime: String(args.startTime), durationMinutes: args.durationMinutes as number,
      ...(typeof args.endDate === "string" ? { untilDate: args.endDate } : {}), ...(typeof args.meetingCount === "number" ? { count: args.meetingCount } : {}),
    },
  };
}

async function createPreview(ctx: QueryCtx, args: Args, meta: RunMeta) {
  await requireCountsRequiredAccess(ctx, args, meta);
  const fields = newSeries(args);
  const rule = normalizedRule(ruleFromArgs(fields.rule));
  // The preview is rebuilt at approval, which can be after a meeting today has ended. A start in the past is the app's to refuse.
  const now = Date.now();
  if (fields.rule.startDate >= todayKey(now) && occurrenceStart(rule, rule.anchorDate) + rule.durationMinutes * 60_000 <= now) {
    throw assistantError("rejected", `The first meeting, on ${dateText(rule.anchorDate)}, would already be over. Ask for a later start date. Nothing was changed.`, "Send a later startDate.");
  }
  const studentNames = [];
  for (const id of fields.audienceStudentIds ?? []) studentNames.push(await studentName(ctx, id));
  const who = fields.audienceKind === "students" ? studentsOrName(studentNames)
    : fields.audienceKind === "subteams" ? `students in ${listText(fields.audienceSubteams ?? [])}` : "all students";
  const signup = fields.mandatory ? `Required signup: ${who} ${studentNames.length === 1 ? "is" : "are"} signed up automatically.`
    : `Optional signup: ${who} can sign up.${fields.signupMode === "approval" ? " A Coach or Travel Lead approves each signup." : ""}`;
  const days = fields.rule.intervalWeeks === 1 ? `every ${daysText(rule.weekdays)}` : `${everyText(fields.rule.intervalWeeks)} on ${daysText(rule.weekdays)}`;
  const dates = ruleDates(rule, rule.anchorDate);
  const size = hasEnd(rule) ? `${plural(dates.length, "meeting")}, ${dates.length === 1 ? "on" : "through"} ${dateText(dates.at(-1)!)}.` : "It has no end date.";
  const ends = rule.endsOnDate !== undefined ? dateText(rule.endsOnDate) : rule.maxOccurrences !== undefined ? `after ${plural(rule.maxOccurrences, "meeting")}` : "no end date";
  // A typed place is quoted, so it can't pass for the STEM Center.
  const typedPlace = args.location === "elsewhere" && fields.destination.trim();
  return {
    summary: `Can I create the repeating meeting ${quoted(fields.name)} ${days} at ${timeText(rule.startLocalTime)}, starting ${dateText(rule.anchorDate)}? ${size}`,
    note: [`${countsRequiredNote(args, false, rule.durationMinutes * 60_000)}${signup}`, "Its students and their Parents are told once. It is not added to Team Calendar."],
    lines: [
      ...(studentNames.length > 1 ? [`Students: ${studentNames.join(", ")}`] : []),
      ...countsRequiredLines(args), `Type: ${fields.type}`, `Place: ${typedPlace ? quoted(typedPlace) : placeText(fields)}`, `Length: ${rule.durationMinutes} minutes`,
      ...(fields.capacity !== undefined ? [`Capacity: ${fields.capacity}`] : []),
      `Students may withdraw: ${fields.allowWithdrawal ? "yes" : "no"}`,
      `Ends: ${ends}`,
      ...dates.map(key => `Meeting: ${meetingText(key)}`),
      ...(hasEnd(rule) ? [] : ["More meetings are added after these."]),
    ],
  };
}

// ---------- events.changeSeries ----------

function futureEdit(args: Args): EditFutureArgs {
  return {
    seriesId: seriesIdOf(args), fromKey: String(args.fromDate),
    ...(args.name !== undefined ? { name: String(args.name) } : {}), ...(args.destination !== undefined ? { destination: String(args.destination) } : {}),
    ...(args.startTime !== undefined ? { localStartTime: String(args.startTime) } : {}), ...(args.durationMinutes !== undefined ? { durationMinutes: args.durationMinutes as number } : {}),
    ...(args.weekdays !== undefined ? { weekdays: weekdayNumbers(args.weekdays) } : {}), ...(args.everyWeeks !== undefined ? { intervalWeeks: args.everyWeeks as number } : {}),
  };
}

/**
 * A meeting moved to today keeps its later series date. Changing the series from before it would replace or remove its Team
 * Calendar entry, which VenomTime may already list and someone may open, so the next Calendar refresh would clock them out.
 * The same goes for a meeting still being connected to an entry (requireConnected).
 * `rows` are the meetings the request covers; one already open is the app's own refusal, made before this.
 */
function requireMeetingsSettled(series: Doc<"eventSeries">, rows: Doc<"events">[], next: string) {
  for (const row of rows) if (!row.cancelled) requireConnected(row);
  const today = todayKey(Date.now());
  if (series.calendarMasterId && rows.some(row => !row.cancelled && todayKey(row.startsAt) === today)) throw new ConvexError(`One of these meetings was moved to today and is on Team Calendar, so an assistant can't change it here. Choose ${next}, or ask again tomorrow.`);
}

const addedRequired = (count: number, ends = true) => count > 0 && (ends
  ? `${plural(count, "added meeting is", "added meetings are")} Required, so ${count === 1 ? "it counts" : "they count"} toward required attendance and the 80% goal.`
  : "Added meetings are Required, so they count toward required attendance and the 80% goal.");

/** The app's checks for "this and following", what would be different, and a refusal when nothing would be. */
async function changePlan(ctx: QueryCtx, actor: AppUser, args: Args, meta: RunMeta) {
  const edit = futureEdit(args);
  const { series, rule, rows } = await requireFutureSplit(ctx, actor, edit.seriesId, edit.fromKey);
  requireMeetingsSettled(series, rows, "a later meeting to start from");
  // The app keeps an on-site series where it is and would drop a new place without a word, so the whole request is refused.
  // The place as events.series words it is not a new one.
  const place = edit.destination?.trim();
  if (series.template.onsite && place !== undefined && place !== series.template.destination && place !== placeText(series.template)) {
    throw assistantError("rejected", `${quoted(series.name)} meets at the DSHS STEM Center, so its place can't be changed here. Nothing was changed.`, "To change the other details, keep the same place (leave destination out). To meet somewhere else, a Coach makes new repeating meetings in Venom Status.");
  }
  const planned = plannedFutureEdit(series, rule, edit);
  const { after, name, destination } = planned;
  const differences: { label: string; before: string; after: string; meeting: boolean }[] = [];
  const add = (differs: boolean, label: string, before: string, next: string, meeting = true) => { if (differs) differences.push({ label, before, after: next, meeting }); };
  add(name !== series.name, "name", quoted(series.name), quoted(name));
  add(destination !== series.template.destination, "place", quotedPlace(series.template.destination), quotedPlace(destination));
  add(after.startLocalTime !== series.localStartTime, "start time", timeText(series.localStartTime), timeText(after.startLocalTime));
  add(after.durationMinutes !== series.durationMinutes, "length", `${series.durationMinutes} minutes`, `${after.durationMinutes} minutes`);
  add(daysText(after.weekdays) !== daysText(series.weekdays), "days", daysText(series.weekdays), daysText(after.weekdays), false);
  add(after.intervalWeeks !== series.intervalWeeks, "repeat", everyText(series.intervalWeeks), everyText(after.intervalWeeks), false);
  if (!differences.length) throw nothingToChange(`Nothing to change: ${quoted(series.name)} already has these details.`);
  const required = requiredAmong(series, name, futureMeetingsToAdd(rule, after, rows, edit.fromKey)).length;
  await requireAddRequiredAccess(ctx, required, meta);
  return { series, rule, rows, planned, differences, required };
}

async function changePreview(ctx: QueryCtx, actor: AppUser, args: Args, meta: RunMeta) {
  const { series, rule, rows, planned: { after, name, destination }, differences, required } = await changePlan(ctx, actor, args, meta);
  const fromKey = String(args.fromDate);
  const ends = hasEnd(rule);
  const byKey = new Map(rows.map(row => [row.seriesOccurrenceKey!, row]));
  // With an end, every meeting is listed. Without one, both rules' first dates up to where the shorter list stops, never
  // the rows: the daily job adds those while a request waits.
  const before = ruleDates(rule, fromKey), next = ruleDates(after, fromKey);
  const last = [before.at(-1)!, next.at(-1)!].sort()[0];
  const keys = [...new Set(ends ? [...byKey.keys(), ...before, ...next] : [...before, ...next].filter(key => key <= last))].sort();
  const meetingDiffers = differences.some(difference => difference.meeting);
  const moves = differences.some(difference => ["place", "start time", "length"].includes(difference.label));

  // One entry per meeting, worded the same whether or not the daily job has added it yet.
  const meetings: { key: string; change: "added" | "canceled" | "changes" | "keeps" | "same"; ownChanges: boolean }[] = [];
  for (const key of keys) {
    const row = byKey.get(key);
    if (row?.cancelled) continue;
    const ownChanges = row?.seriesDetached === true;
    let change: (typeof meetings)[number]["change"];
    if (!row && !isOccurrence(rule, key)) change = "added";
    else if (!isOccurrence(after, key)) change = "canceled";
    else if (ownChanges) change = "keeps";
    else {
      const edit = row ? editedMeeting(row, after, name, destination) : null;
      change = (edit && !edit.removed ? edit.material : meetingDiffers) ? "changes" : "same";
    }
    meetings.push({ key, change, ownChanges });
  }
  const removed = meetings.filter(meeting => meeting.change === "canceled").length;
  const added = meetings.filter(meeting => meeting.change === "added").length;

  // The app sends one notice, for the first meeting it affects: a cancellation, or a new time or place (not a new name).
  const first = meetings.find(meeting => meeting.change === "canceled" || meeting.change === "changes");
  const told = first !== undefined && (first.change === "canceled" || moves);
  const forms = series.template.permissionRequired && first !== undefined;
  const kept = rows.some(row => !row.cancelled && row.seriesDetached && isOccurrence(after, row.seriesOccurrenceKey!));
  const fee = series.template.feeCents;

  const range = `for meetings from ${dateText(fromKey)} on`;
  const [only] = differences;
  const what = only.label === "repeat" ? `how often ${quoted(series.name)} meets` : `the ${only.label} of ${quoted(series.name)}`;
  const question = differences.length > 1 ? `Can I change ${differences.length} details of ${quoted(series.name)} ${range}?`
    : only.label === "name" ? `Can I rename ${only.before} to ${only.after} ${range}?`
      : `Can I change ${what} from ${only.before} to ${only.after} ${range}?`;
  const counts = ends
    ? removed && added ? `${plural(removed, "meeting is", "meetings are")} canceled and ${added} ${added === 1 ? "is" : "are"} added.`
      : removed ? `${plural(removed, "meeting is", "meetings are")} canceled.` : added ? `${plural(added, "meeting is", "meetings are")} added.` : ""
    : removed && added ? "Meetings on dates no longer used are canceled, and meetings on new dates are added."
      : removed ? "Meetings on dates no longer used are canceled." : added ? "Meetings on new dates are added." : "";
  const words = { added: "added", canceled: "canceled", changes: "changes", keeps: "keeps its own changes", same: "no change" };
  return {
    summary: [question, counts, !ends && meetingDiffers && "It has no end date, so later meetings change too."].filter(Boolean).join(" "),
    note: notes(notice(told, forms && "these meetings"), [
      addedRequired(required, ends),
      series.calendarMasterId && CALENDAR_UPDATED,
      kept && "Meetings changed on their own keep their changes.",
      fee > 0 && added > 0 && `New meetings have the ${dollars(fee)} fee.`,
      fee > 0 && removed > 0 && FEES_KEPT,
    ]),
    lines: [
      ...(differences.length > 1 ? differences.map(difference => `${difference.label[0].toUpperCase()}${difference.label.slice(1)}: ${difference.before} → ${difference.after}`) : []),
      ...meetings.map(meeting => `${meetingText(meeting.key)}: ${meeting.change === "canceled" && meeting.ownChanges ? "changed on its own, canceled too" : words[meeting.change]}`),
      ...(ends ? [] : ["Later meetings follow this change too."]),
    ],
  };
}

// ---------- events.cancelSeries ----------

async function cancelPreview(ctx: QueryCtx, actor: AppUser, args: Args) {
  const fromKey = String(args.fromDate);
  const { series, rule, rows } = await requireFutureSplit(ctx, actor, seriesIdOf(args), fromKey);
  requireMeetingsSettled(series, rows, "a later meeting to start from");
  const ends = hasEnd(rule);
  const meetings = canceledMeetings(rule, rows, fromKey);
  const told = !ends || meetings.length > 0;
  const count = !ends ? "All meetings from that date are canceled, and no more are added." : meetings.length ? scheduledCanceled(meetings.length) : "No scheduled meetings are left to cancel.";
  return {
    summary: `Can I cancel ${quoted(series.name)} from ${dateText(fromKey)} on? ${count}`,
    note: notes(notice(told, told && series.template.permissionRequired && "these meetings"), [
      series.calendarMasterId && CALENDAR_UPDATED,
      series.template.feeCents > 0 && FEES_KEPT,
    ]),
    lines: [...meetings.map(canceledLine), ...(ends ? [] : [LATER_CANCELED])],
  };
}

/** The app's cancel, counted over every meeting of a series that ends (its own count stops a year after `fromDate`). */
async function cancelSeries(ctx: MutationCtx, actor: AppUser, args: Args) {
  const seriesId = seriesIdOf(args), fromKey = String(args.fromDate);
  const { series, rule, rows } = await requireFutureSplit(ctx, actor, seriesId, fromKey);
  requireMeetingsSettled(series, rows, "a later meeting to start from");
  const count = hasEnd(rule) ? canceledMeetings(rule, rows, fromKey).length : null;
  const result = await cancelFutureFor(ctx, actor, { seriesId, fromKey });
  return count === null ? result : { cancelled: count };
}

// ---------- events.changeSeriesEnd ----------

async function endPlan(ctx: QueryCtx, actor: AppUser, args: Args, meta: RunMeta) {
  const endDate = String(args.endDate);
  const change = await requireEndDateChange(ctx, actor, seriesIdOf(args), endDate);
  // Only an earlier end covers any meetings.
  requireMeetingsSettled(change.series, change.rows, "a later end date");
  if (change.plan.unchanged) throw nothingToChange(`Nothing to change: ${quoted(change.series.name)} already ends on ${dateText(endDate)}.`);
  const { series, plan, now } = change;
  const added = plan.shortening ? [] : await meetingsToAdd(ctx, series, plan.rule, endDate, now), required = requiredAmong(series, series.name, added).length;
  await requireAddRequiredAccess(ctx, required, meta);
  return { ...change, endDate, added, required };
}

/**
 * The app's new end. As with cancelSeries, a series that had an end reports the number the question gave: the app's own
 * count has only the meetings already on the schedule.
 */
async function changeSeriesEnd(ctx: MutationCtx, actor: AppUser, args: Args, meta: RunMeta) {
  const { series, plan, rows, endDate } = await endPlan(ctx, actor, args, meta);
  const rule = ruleOf(series);
  const count = plan.shortening && hasEnd(rule) ? canceledMeetings(rule, rows, addDays(endDate, 1)).length : null;
  const result = await setEndDateFor(ctx, actor, { seriesId: seriesIdOf(args), endDate });
  return count === null ? result : { ...result, cancelled: count };
}

async function endPreview(ctx: QueryCtx, actor: AppUser, args: Args, meta: RunMeta) {
  const { series, plan, rows, endDate, added, required } = await endPlan(ctx, actor, args, meta);
  const current = currentEndKey(series);
  const fee = series.template.feeCents;
  const calendar = series.calendarMasterId && CALENDAR_UPDATED;
  if (plan.shortening) {
    const rule = ruleOf(series);
    const meetings = canceledMeetings(rule, rows, addDays(endDate, 1));
    const told = current === null || meetings.length > 0;
    const question = current === null
      ? `Can I end ${quoted(series.name)} on ${dateText(endDate)}? It has no end date now. All meetings after that date are canceled, and no more are added.`
      : `Can I end ${quoted(series.name)} on ${dateText(endDate)} instead of ${dateText(current)}? ${meetings.length ? scheduledCanceled(meetings.length) : "No meetings are canceled."}`;
    return {
      summary: question,
      note: notes(notice(told, told && series.template.permissionRequired && "the canceled meetings"), [calendar, fee > 0 && FEES_KEPT]),
      lines: [...meetings.map(canceledLine), ...(current === null ? [LATER_CANCELED] : [])],
    };
  }
  // Meetings an earlier, shorter end canceled are not brought back.
  const stayCanceled = (await rowsBetween(ctx, series._id, addDays(current!, 1))).some(row => row.cancelled && row.seriesOccurrenceKey! <= endDate);
  const signedUp = series.template.mandatory ? `Students are signed up for the added meetings${fee > 0 ? ` and charged ${dollars(fee)} for each` : ""}.` : fee > 0 ? `Students who sign up are charged ${dollars(fee)} for each meeting.` : "";
  return {
    summary: `Can I move the end of ${quoted(series.name)} from ${dateText(current!)} to ${dateText(endDate)}? ${added.length ? `${plural(added.length, "meeting is", "meetings are")} added.` : "No meetings are added."}`,
    note: notes(added.length ? `${NO_NOTICE} about added meetings.` : `${NO_NOTICE}.`, [addedRequired(required), added.length > 0 && signedUp, calendar, stayCanceled && "Meetings canceled earlier stay canceled."]),
    lines: added.map(meetingText),
  };
}

export const SERIES_OPERATIONS: RegistryPart<"events.series" | "events.createSeries" | "events.changeSeries" | "events.cancelSeries" | "events.changeSeriesEnd"> = {
  "events.series": {
    run: async ({ ctx, actor, args, now }) => {
      requireRole(actor, "coach");
      const season = await activeSeason(ctx);
      const result = await ctx.db.query("eventSeries").withIndex("by_seasonId_and_status", q => q.eq("seasonId", season._id)).paginate(pageOptions(args));
      const items = [];
      for (const series of result.page) items.push(await seriesItem(ctx, series, now));
      return { items, nextCursor: result.isDone ? null : result.continueCursor };
    },
  },
  "events.createSeries": {
    preview: async (ctx, _actor, args, meta) => createPreview(ctx, args, meta),
    // A new series depends on the season and the chosen students; the app checks everything again when it runs.
    fingerprint: async (ctx, args) => {
      const students = [];
      for (const id of (args.studentIds as Id<"students">[] | undefined) ?? []) { const student = await ctx.db.get(id); students.push([student?.active ?? null, student?.seasonId ?? null]); }
      return JSON.stringify([(await activeSeason(ctx))._id, students]);
    },
    run: async (ctx, actor, args, meta) => {
      await requireCountsRequiredAccess(ctx, args, meta);
      return await createSeriesFor(ctx, actor, newSeries(args));
    },
  },
  "events.changeSeries": {
    preview: changePreview,
    fingerprint: async (ctx, args) => seriesState(ctx, seriesIdOf(args), String(args.fromDate)),
    run: async (ctx, actor, args, meta) => {
      await changePlan(ctx, actor, args, meta);
      return await editFutureFor(ctx, actor, futureEdit(args));
    },
  },
  "events.cancelSeries": {
    preview: cancelPreview,
    fingerprint: async (ctx, args) => seriesState(ctx, seriesIdOf(args), String(args.fromDate)),
    run: cancelSeries,
  },
  "events.changeSeriesEnd": {
    preview: endPreview,
    // Meetings after the earlier of the two end dates are the ones a new end touches. A series whose last meeting passed
    // overnight turns from active to ended; extending it is still what was asked for.
    fingerprint: async (ctx, args) => {
      const series = await ctx.db.get(seriesIdOf(args));
      const current = series ? currentEndKey(series) : null;
      const endDate = String(args.endDate);
      return seriesState(ctx, seriesIdOf(args), addDays(current !== null && current < endDate ? current : endDate, 1), true);
    },
    run: changeSeriesEnd,
  },
};
