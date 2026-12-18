import { v } from "convex/values";
import { paginationOptsValidator } from "convex/server";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalQuery } from "../_generated/server";
import type { SheetLoader } from "../lib/sheetKinds";
import { SIGNUPS_PER_SLOT_READ } from "../lib/volunteerSlots";
import { currentStudentsOfParent, liveSlots, slotTimes } from "../lib/volunteerData";
import { parentDisplayName } from "../lib/parentDisplayName";
import type { Data, VolunteerSpot } from "../sheetKinds/volunteers";

/** Jobs per page of the job list, and jobs read at the same time. A job has at most 60 slots, so each job is read by its own query. */
const JOBS_PER_PAGE = 50;
const JOBS_AT_ONCE = 5;
const MAX_JOBS = 1000;

const jobKind = v.union(v.literal("list"), v.literal("eventJob"));
const spotValidator = v.object({
  jobTitle: v.string(), source: v.union(v.string(), v.null()), place: v.string(),
  kind: v.union(v.literal("week"), v.literal("day"), v.literal("time"), v.literal("event")),
  startsAt: v.union(v.number(), v.null()), endsAt: v.union(v.number(), v.null()), allDay: v.boolean(), filled: v.number(), capacity: v.number(),
  eventCanceled: v.boolean(), volunteers: v.array(v.object({ parent: v.string(), students: v.array(v.string()) })),
});

/** One bounded page of this season's live jobs of one kind (ids only; each job's spots are read by `spots`). */
export const jobs = internalQuery({
  args: { seasonId: v.id("seasons"), kind: jobKind, paginationOpts: paginationOptsValidator },
  returns: v.object({ jobIds: v.array(v.id("volunteerJobs")), isDone: v.boolean(), cursor: v.union(v.string(), v.null()) }),
  handler: async (ctx, args) => {
    const result = await ctx.db.query("volunteerJobs").withIndex("by_seasonId_and_kind_and_removedAt", q => q.eq("seasonId", args.seasonId).eq("kind", args.kind).eq("removedAt", undefined)).paginate(args.paginationOpts);
    return { jobIds: result.page.map(job => job._id), isDone: result.isDone, cursor: result.isDone ? null : result.continueCursor };
  },
});

/** Every live spot of one job with the Parents in it. Names only: no phone, email or address is read into the result. */
export const spots = internalQuery({
  args: { jobId: v.id("volunteerJobs") },
  returns: v.array(spotValidator),
  handler: async (ctx, args): Promise<VolunteerSpot[]> => {
    const job = await ctx.db.get(args.jobId);
    if (!job || job.removedAt !== undefined) return [];
    const season = await ctx.db.get(job.seasonId);
    if (!season) return [];
    const event = job.eventId ? await ctx.db.get(job.eventId) : null;
    const studentNames = new Map<Id<"appUsers">, string[]>();
    const parentName = new Map<Id<"appUsers">, string>();
    const studentsOf = async (userId: Id<"appUsers">) => {
      if (!studentNames.has(userId)) {
        const students: Doc<"students">[] = await currentStudentsOfParent(ctx, userId, season);
        studentNames.set(userId, students.map(student => student.legalName || student.preferredName).sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base", numeric: true })));
      }
      return studentNames.get(userId)!;
    };
    const nameOf = async (userId: Id<"appUsers">) => {
      if (!parentName.has(userId)) {
        // Names only, and never an email saved as a name (a Parent who signed in by email code has it until they save a name).
        const user = await ctx.db.get(userId);
        parentName.set(userId, parentDisplayName(user?.name, user?.email));
      }
      return parentName.get(userId)!;
    };
    const rows: VolunteerSpot[] = [];
    for (const slot of await liveSlots(ctx, job._id)) {
      const times = slotTimes(slot, event);
      const signups = (await ctx.db.query("volunteerSignups").withIndex("by_slotId", q => q.eq("slotId", slot._id)).take(SIGNUPS_PER_SLOT_READ)).sort((a, b) => a.createdAt - b.createdAt);
      const volunteers = [];
      for (const signup of signups) volunteers.push({ parent: await nameOf(signup.userId), students: await studentsOf(signup.userId) });
      rows.push({
        jobTitle: job.title, source: job.kind === "eventJob" ? event?.name ?? "Event removed" : null, place: job.place ?? event?.destination ?? "",
        kind: slot.kind, startsAt: times?.startsAt ?? null, endsAt: times?.endsAt ?? null, allDay: slot.allDay, filled: slot.filled, capacity: slot.capacity,
        eventCanceled: event?.cancelled === true, volunteers,
      });
    }
    return rows;
  },
});

export const load: SheetLoader<Data> = async (ctx, args) => {
  const now = Date.now();
  const jobIds: Id<"volunteerJobs">[] = [];
  for (const kind of ["list", "eventJob"] as const) {
    let cursor: string | null = null;
    for (let i = 0; ; i++) {
      if (i >= 100) throw new Error("Too many volunteer jobs to read");
      const result: { jobIds: Id<"volunteerJobs">[]; isDone: boolean; cursor: string | null } = await ctx.runQuery(internal.sheetData.volunteers.jobs, { seasonId: args.seasonId, kind, paginationOpts: { numItems: JOBS_PER_PAGE, cursor } });
      jobIds.push(...result.jobIds);
      if (result.isDone) break;
      cursor = result.cursor;
    }
  }
  if (jobIds.length > MAX_JOBS) throw new Error("Too many volunteer jobs to read");
  const spots: VolunteerSpot[] = [];
  for (let i = 0; i < jobIds.length; i += JOBS_AT_ONCE) {
    const batch: VolunteerSpot[][] = await Promise.all(jobIds.slice(i, i + JOBS_AT_ONCE).map(jobId => ctx.runQuery(internal.sheetData.volunteers.spots, { jobId })));
    for (const rows of batch) spots.push(...rows);
  }
  return { now, spots };
};
