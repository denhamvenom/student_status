import { normalizeChangedPhone } from "./lib/contactValidation";
import { enrollmentPending } from "./lib/eventEnrollmentState";
import { ConvexError, v } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import { mutation, query, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { seriesProgress } from "./lib/seriesGenerate";
import { asOfFromChicagoDay, EVENT_PAGE_LIMIT, EVENT_WINDOW_LIMIT, eventWindowEnd, parentListRows, plausibleWindowStart, requireStudentOrParentCanSeeEvent, seasonEventRange, studentEventViews, studentListRows } from "./lib/eventVisibility";
import { eventDetailReturns, familyEvent, familyEventValidator, listEventsReturns, participationStatusValidator } from "./lib/eventProjection";
import { creatorCaches, eventCreatorFor } from "./lib/eventCreator";
import { seriesOf } from "./lib/mentorMeetings";
import { activeSeason, identity, linkedStudents, maybeViewer, mentorEvent, mentorStudent, privateStudent, publicStudent, studentGroups, requireRole, studentAccess, viewer as requireViewer, audit, isCoachOrTravelLead } from "./lib/access";
import { READINESS_PERMISSION, READINESS_SHIFTS, attendanceFor, financeFor, roomSelectionState, studentReadiness } from "./lib/readModels";
import { effectiveChargeCents } from "./lib/chargeObligation";
import { activeShifts, checkoffRequirements, eventShiftSignups, shiftMinimum } from "./lib/eventSignupExtras";
import { chargeCurrency } from "../src/lib/charge-money";
import { coverageFor } from "./lib/permissionCoverage";
import { fieldTripApproved } from "../src/lib/field-trip-approved";
import { v2SigningAllowed } from "./lib/permissionSigningMode";
import { permissionSigningPaused } from "./lib/permissionSigningMode";
import { transportSummary } from "./travel";
import { age18, firstStatus } from "./firstRegistration";
import { studentSetupCompleteFor } from "./setupWizard";
import { operatingRole } from "./lib/access";
import { queueJoinRequestDigest } from "./lib/notificationTriggers";
import { clearJoinAttempts, codeLimiter, googleRequiredForStudents, joinAttemptsLocked, recordFailedJoinAttempt, usableTeamCode } from "./lib/invitationCodes";
import { confirmedStudentsByEvent, participationByEvent } from "./lib/studentParticipation";

export const viewer = query({
  args: {}, returns: v.any(),
  handler: async ctx => {
    const who = await ctx.auth.getUserIdentity();
    if (!who) return { status: "signedOut", user: null, students: [], season: null };
    const user = await maybeViewer(ctx);
    if (!user) {
      // An account that exists but was turned off (a Coach archived or deactivated it) is "inactive". Someone with no account row yet is a join request: "pending".
      // getAuthUserId never throws (unlike identity), so developer, maintenance and email-less logins keep returning "pending".
      const authUserId = await getAuthUserId(ctx);
      const existing = authUserId ? await ctx.db.query("appUsers").withIndex("by_authUserId", q => q.eq("authUserId", authUserId)).unique() : null;
      if (existing && !existing.active) return { status: "inactive", user: null, students: [], season: null };
      return { status: "pending", user: null, students: [], season: null };
    }
    const season = await ctx.db.query("seasons").withIndex("by_status", q => q.eq("status", "active")).first();
    const storedUser = await ctx.db.get(user._id);
    const selection = await operatingRole(ctx, storedUser!);
    return { status: "active", availableRoles: selection.roles, operatingRole: selection.role, roleSelectionRequired: selection.roles.length > 1 && !selection.selected, user: { id: user._id, name: user.name, email: user.email, role: user.role, travelLead: user.travelLead, financialEdit: user.financialEdit, healthExport: user.healthExport ?? false, accessRevision: user.accessRevision ?? 0, theme: user.theme ?? "system" }, students: (user.role === "student" ? await linkedStudents(ctx, user) : []).map(student => ({ ...publicStudent(student), profileSetupRequired: student.profileCompletedAt === undefined, profileRevision: student.profileRevision ?? 0 })), season: season ? { _id: season._id, name: season.name, year: season.year } : null };
  },
});

export const studentProfile = query({
  args: { studentId: v.id("students") }, returns: v.any(),
  handler: async (ctx, args) => {
    const user = await requireViewer(ctx);
    return privateStudent(await studentAccess(ctx, user, args.studentId));
  },
});

export const listEvents = query({
  args: {}, returns: listEventsReturns,
  handler: async ctx => listEventsFor(ctx, await requireViewer(ctx)),
});

/**
 * The current event list for this viewer (the signed-in viewer, or an assistant key's Coach). The Coach and Travel Lead Events
 * list reads the windowed `app.staffEventsPage` (efficiency plan P2-10b). `app.listEvents` stays: event pickers, Home's
 * older-backend fallback and the assistant connector use it.
 */
export async function listEventsFor(ctx: QueryCtx, user: Doc<"appUsers">) {
    const season = await activeSeason(ctx);
    const events = await ctx.db.query("events").withIndex("by_seasonId_and_archived_and_endsAt", q => q.eq("seasonId", season._id).eq("archived", false)).take(200).then(rows => rows.sort((a, b) => a.startsAt - b.startsAt));
    if (isStaffListViewer(user)) return await staffListRows(ctx, user, events);
    // Students and Parents see only events for them: legacy events, events a student is on, or whose audience includes a student.
    // Participation is a point lookup per candidate event (by_eventId_and_studentId), so a long signup history can't hide events.
    // Same helpers as the windowed familyEventsPage and Student Home, so the rule lives in one place (lib/eventVisibility).
    if (user.role === "parent") return await parentListRows(ctx, user._id, season._id, events);
    const students = await linkedStudents(ctx, user);
    const student = students[0];
    if (!student) return [];
    return studentListRows(await studentEventViews(ctx, student, events));
}

/** A Coach, Travel Lead or Mentor: the roles that get every current event (every other role is a Student or Parent). */
function isStaffListViewer(user: Doc<"appUsers">) {
  return user.role === "coach" || user.role === "mentor";
}

/**
 * The staff event-list rows, one rule for app.listEvents and app.staffEventsPage. Coach and Travel Lead get the stored event and
 * who created it (name and role label only), read once per creator and series. Anyone else gets the Mentor projection, so the
 * full rows need the shared staff rule. Rows keep the input order.
 */
async function staffListRows(ctx: QueryCtx, user: Doc<"appUsers">, events: readonly Doc<"events">[]) {
  if (isCoachOrTravelLead(user)) {
    const caches = creatorCaches();
    const rows = [];
    for (const event of events) if (!event.archived) rows.push({ event, participation: null, createdBy: await eventCreatorFor(ctx, event, caches) });
    return rows;
  }
  return events.filter(x => !x.archived).map(event => ({ event: mentorEvent(event), participation: null }));
}

/** The browser's day, validated for an Events page (the same rule for the family and staff lists). */
function eventsPageDay(args: { asOfDay: string; after?: number; through?: number }) {
  const day = asOfFromChicagoDay(args.asOfDay);
  const bad = (value: number | undefined) => value !== undefined && !Number.isFinite(value);
  if (day === null || bad(args.after) || bad(args.through) || args.after !== undefined && args.through !== undefined && args.through <= args.after) throw new ConvexError(EVENTS_PAGE_ERROR);
  return day;
}

/**
 * One page of the season's current events (the paging contract of familyEventsPage and staffEventsPage): the first page (no
 * `after`) is the window starting on the browser's day, later pages follow `after`, a fixed page (`through`) keeps its bounds, and
 * `cut` also reports a fixed page that no longer holds its whole range.
 */
async function currentEventsPage(ctx: QueryCtx, season: Doc<"seasons">, day: number, args: { after?: number; through?: number }) {
  const fixed = args.through !== undefined;
  const page = args.after === undefined
    ? await seasonEventRange(ctx, season._id, { through: args.through ?? eventWindowEnd(plausibleWindowStart(day, season)), limit: EVENT_WINDOW_LIMIT, checkLater: true })
    : await seasonEventRange(ctx, season._id, { after: args.after, through: args.through, limit: fixed ? EVENT_WINDOW_LIMIT : EVENT_PAGE_LIMIT, checkLater: fixed });
  return { events: page.events, nextAfter: page.nextAfter, cut: page.cut || fixed && !page.complete };
}

const familyEventsPageReturns = v.object({
  rows: v.array(v.object({ event: familyEventValidator, participation: participationStatusValidator })),
  /** Pass as `after` for the next page; null when no later event exists. */
  nextAfter: v.union(v.number(), v.null()),
  /** True only when too many events share one end time to return them all; the screen then says some are missing. */
  cut: v.boolean(),
});
const staffEventsPageReturns = v.object({ rows: listEventsReturns, nextAfter: v.union(v.number(), v.null()), cut: v.boolean() });
const EVENTS_PAGE_ERROR = "Events could not load. Reload the page and try again.";

/**
 * The Student and Parent Events list, one page at a time (efficiency plan P1-5). Pages follow start time. The first page (no
 * `after`) holds the current events starting within EVENT_WINDOW_DAYS of the browser's Chicago day, events under way included;
 * "Show more events" asks for the next page with `after` set to the previous page's `nextAfter`. Once a later page exists the
 * browser also sends `through` (the next page's `after`), so every loaded page keeps fixed bounds: an event added or moved while
 * the list is open lands on exactly one page. A fixed page that no longer fits EVENT_WINDOW_LIMIT events reports `cut`.
 * Visibility is app.listEvents' rule. `participation` is the Student's own signup, or for a Parent the signup of `studentId`
 * (a linked student), so the list no longer needs app.studentDashboard.
 */
export const familyEventsPage = query({
  args: { asOfDay: v.string(), studentId: v.optional(v.id("students")), after: v.optional(v.number()), through: v.optional(v.number()) },
  returns: familyEventsPageReturns,
  handler: async (ctx, args) => {
    const user = await requireViewer(ctx);
    if (user.role !== "student" && user.role !== "parent") throw new ConvexError("This list is for Students and Parents. Reload the page to see the team's events.");
    const day = eventsPageDay(args);
    const season = await activeSeason(ctx);
    // A Parent's chosen student is authorized before any row is built.
    const chosen = user.role === "parent" && args.studentId ? await studentAccess(ctx, user, args.studentId) : null;
    const page = await currentEventsPage(ctx, season, day, args);
    const cut = page.cut;
    let rows;
    if (user.role === "parent") {
      rows = await parentListRows(ctx, user._id, season._id, page.events);
      if (chosen) {
        const statuses = await participationByEvent(ctx, chosen._id, rows.map(row => row.event._id));
        rows = rows.map(row => ({ ...row, participation: statuses.get(row.event._id)?.status ?? null }));
      }
    } else {
      const student = (await linkedStudents(ctx, user))[0];
      rows = student ? studentListRows(await studentEventViews(ctx, student, page.events)) : [];
    }
    return { rows, nextAfter: page.nextAfter, cut };
  },
});

/**
 * The Coach and Travel Lead Events list, one page at a time (efficiency plan P2-10b; Mentors have no Events screen, and get the
 * same minimized rows as from app.listEvents): the same paging contract as
 * familyEventsPage (the first page is the 60-day window on the browser's Chicago day, "Show more events" sends `after`, fixed
 * `through` bounds keep loaded pages stable, `cut` reports a page that no longer fits) over the same events, with app.listEvents'
 * rows for the role (staffListRows). Access is the same as listEvents; the role comes from the server, never from an argument.
 */
export const staffEventsPage = query({
  args: { asOfDay: v.string(), after: v.optional(v.number()), through: v.optional(v.number()) },
  returns: staffEventsPageReturns,
  handler: async (ctx, args) => {
    const user = await requireViewer(ctx);
    if (!isStaffListViewer(user)) throw new ConvexError("This list is for the team's staff. Reload the page to see your events.");
    const day = eventsPageDay(args);
    const season = await activeSeason(ctx);
    const page = await currentEventsPage(ctx, season, day, args);
    return { rows: await staffListRows(ctx, user, page.events), nextAfter: page.nextAfter, cut: page.cut };
  },
});

export const eventDetail = query({
  args: { eventId: v.id("events"), studentId: v.optional(v.id("students")) }, returns: eventDetailReturns,
  handler: async (ctx, args) => {
    const user = await requireViewer(ctx);
    const event = await ctx.db.get(args.eventId);
    const season = await activeSeason(ctx);
    if (!event || event.seasonId !== season._id) throw new ConvexError("This event is no longer available. It may have moved to Past events. Reload to see current events.");
    if (event.archived) {
      if (!isCoachOrTravelLead(user)) throw new ConvexError("This event has ended and moved to Past events. Any balance due for it stays in Money.");
      return { event, participation: null, requirements: [], readiness: null };
    }
    if (user.role === "mentor" && !user.travelLead) return { event: mentorEvent(event), participation: null, requirements: [], readiness: null };
    // Staff (Coach, Travel Lead) also get where a series meeting sits: meetings exist through a rolling window and more are
    // added automatically. `series` is null for a single event and absent for Students and Parents. `createdBy` (the creator's
    // name and role label) is staff only too.
    const staff = isCoachOrTravelLead(user);
    // The series is read once through the creator caches, so eventCreatorFor reuses it.
    const caches = creatorCaches();
    const seriesDoc = staff && event.seriesId ? await seriesOf(ctx, event.seriesId, caches.series) : null;
    const staffSeries = staff ? { series: seriesDoc ? { seriesId: seriesDoc._id, name: seriesDoc.name, status: seriesDoc.status, ...seriesProgress(seriesDoc) } : null, createdBy: await eventCreatorFor(ctx, event, caches) } : {};
    const student = args.studentId ? await studentAccess(ctx, user, args.studentId) : null;
    // Students and Parents never get a Mentors-only event, nor a targeted event outside their students' audience that none
    // of them is on; while a Parent's Family links are still being prepared, only events a linked student is on (same rule as
    // listEvents). Same message as a missing event, so ids reveal nothing.
    await requireStudentOrParentCanSeeEvent(ctx, user, event, student);
    // Students and Parents get the family projection (no Calendar sync state, Media Support or staff settings).
    const shown = user.role === "student" || user.role === "parent" ? familyEvent(event) : event;
    const requirements = await ctx.db.query("requirements").withIndex("by_eventId", q => q.eq("eventId", event._id)).take(100);
    if (!student) return { event: shown, participation: null, requirements, readiness: null, ...staffSeries };
    const readiness = await studentReadiness(ctx, event, student);
    const visibleReadiness = user.role === "parent" && await permissionSigningPaused(ctx) && readiness.state === "open" ? {...readiness, open: readiness.open.filter(item => item !== READINESS_PERMISSION), state: readiness.open.every(item => item === READINESS_PERMISSION) ? "notApplicable" as const : readiness.state} : readiness;
    return { event: shown, participation: readiness.participation, requirements, readiness: visibleReadiness, ...staffSeries };
  },
});

export const studentFinances = query({
  args: { studentId: v.id("students") }, returns: v.any(),
  handler: async (ctx, args) => {
    const user = await requireViewer(ctx);
    if (user.role === "mentor" && !user.travelLead) throw new ConvexError("Mentors can't see Money. Ask a Coach or Travel Lead for help.");
    const student = await studentAccess(ctx, user, args.studentId);
    const season = await activeSeason(ctx);
    if (student.seasonId !== season._id) throw new ConvexError("This student's account is from an earlier season. Ask a Coach for past Money records.");
    return await financeFor(ctx, student._id);
  },
});

/** @deprecated Kept unchanged for cached clients for one release; the Events list now reads participation from familyEventsPage. */
export const studentDashboard = query({
  args: { studentId: v.id("students"), asOf: v.optional(v.number()) }, returns: v.any(),
  handler: async (ctx, args) => {
    const user = await requireViewer(ctx);
    const student = await studentAccess(ctx, user, args.studentId);
    const season = await activeSeason(ctx);
    if (student.seasonId !== season._id) throw new ConvexError("This student is from an earlier season. Reload to see the current roster.");
    const finance = await financeFor(ctx, student._id);
    const events = await ctx.db.query("events").withIndex("by_seasonId_and_archived_and_endsAt", q => q.eq("seasonId", season._id).eq("archived", false)).take(200).then(rows => rows.sort((a, b) => a.startsAt - b.startsAt));
    const participations = await ctx.db.query("participants").withIndex("by_studentId", q => q.eq("studentId", student._id)).take(200);
    const rows = [];
    const todos: { eventId: Doc<"events">["_id"] | null; eventName: string; label: string; dueAt: number | null; href: string | null; responsible: "student" | "parent" | "coach"; blocked: boolean }[] = [];
    const studentSetupComplete = await studentSetupCompleteFor(ctx, student);
    const parentProfileComplete = !!student.consentProfileV2CompletedAt;
    const activeVersion = season.activePermissionVersionId ? await ctx.db.get(season.activePermissionVersionId) : null;
    const signingAvailable = user.role === "parent" && activeVersion?.formFormat === 2 && activeVersion.version === fieldTripApproved.templateVersion && await v2SigningAllowed(ctx, student._id, user._id);
    const signingPaused = await permissionSigningPaused(ctx);
    if (!studentSetupComplete) todos.push({eventId: null, eventName: "Student setup", label: user.role === "student" ? "Finish your student setup" : "Student setup needs to be finished by the student", dueAt: null, href: user.role === "student" ? "/setup" : null, responsible: "student", blocked: user.role !== "student"});
    if (!parentProfileComplete) todos.push({eventId: null, eventName: "Health information", label: user.role === "parent" ? "Finish health information" : "A parent needs to finish health information", dueAt: null, href: user.role === "parent" ? "/setup" : null, responsible: "parent", blocked: user.role !== "parent"});
    const firstRegistrationState = await firstStatus(ctx, student._id);
    const adultStudent = user.role === "student" && args.asOf !== undefined && Number.isFinite(args.asOf) && age18((await ctx.db.query("setupDrafts").withIndex("by_studentId",q=>q.eq("studentId",student._id)).unique())?.dateOfBirth ?? student.consentProfileV2?.dateOfBirth, args.asOf);
    if (firstRegistrationState !== "verified") {
      const waiting=firstRegistrationState==="awaitingVerification";
      todos.push({eventId:null,eventName:"FIRST registration and Consent & Release",label:waiting?"FIRST registration awaits Coach verification":user.role==="parent"||adultStudent?"Complete FIRST registration and Consent & Release":"Your parent completes FIRST registration.",dueAt:null,href:waiting||user.role==="student"&&!adultStudent?null:"/setup",responsible:waiting?"coach":adultStudent?"student":"parent",blocked:waiting||user.role==="student"&&!adultStudent});
    }
    for (const event of events) {
      const participation = participations.find(x => x.eventId === event._id)?.status ?? null;
      if (event.archived || event.cancelled || (!participation && event.signupMode === "assigned")) continue;
      const readiness = await studentReadiness(ctx, event, student);
      const visibleReadiness = user.role === "parent" && await permissionSigningPaused(ctx) && readiness.state === "open" ? {...readiness, open: readiness.open.filter(item => item !== READINESS_PERMISSION), state: readiness.open.every(item => item === READINESS_PERMISSION) ? "notApplicable" as const : readiness.state} : readiness;
      rows.push({ event: user.role === "student" || user.role === "parent" ? familyEvent(event) : event, participation, readiness: visibleReadiness });
      if (participation === "confirmed" && readiness.state === "open") {
        const custom = await ctx.db.query("requirements").withIndex("by_eventId", q => q.eq("eventId", event._id)).take(100);
        for (const item of readiness.open) {
          if (event.type === "Competition" && item === "FIRST registration and Consent & Release") continue;
          if (item === READINESS_PERMISSION) {
            if (signingPaused && user.role === "parent") continue;
            const coverage = await coverageFor(ctx, student._id, event._id);
            const waiting = coverage?.state === "pending" && coverage.signatureRequestedAt === undefined;
            const readyToPrepare = studentSetupComplete && parentProfileComplete && !waiting && signingAvailable;
            const label = waiting ? "Permission form submitted; waiting for Coach review" : !studentSetupComplete ? "Permission form waits for student setup" : !parentProfileComplete ? "Permission form waits for the health and contact profile" : user.role === "parent" && !signingAvailable ? "Permission signing is not available yet; ask a Coach" : user.role === "parent" ? "Review and sign the permission form" : "A parent or legal guardian needs to complete the permission form when available";
            todos.push({eventId: event._id, eventName: event.name, label, dueAt: event.startsAt, href: user.role === "parent" && readyToPrepare ? "/forms" : null, responsible: waiting || user.role === "parent" && !signingAvailable ? "coach" : "parent", blocked: !readyToPrepare || user.role !== "parent"});
            continue;
          }
          const staff = item === "Season fee maintenance is not complete" || item === "Financial records require review or are updating" || item === "Event financial records require review" || item === "Event requirements require review";
          const studentOnly = item === "FIRST registration" || item === "Room selection";
          const responsible = staff ? "coach" as const : studentOnly ? "student" as const : item === "Required payment" ? "parent" as const : "student" as const;
          const blocked = staff || user.role !== responsible;
          const label = item === "FIRST registration" && user.role === "parent" ? "Student needs to finish FIRST registration" : item === "Room selection" && user.role === "parent" ? "Student needs to choose room preferences" : item === READINESS_SHIFTS ? (user.role === "parent" ? "Student needs to pick shifts" : "Pick your shifts") : item === "Required payment" && user.role === "student" ? "Parent or guardian needs to review the payment due" : item;
          const href = blocked ? null : item === "Required payment" ? "/finances" : item === "Room selection" ? `/events/${event._id}/rooming` : item === READINESS_SHIFTS ? `/events/${event._id}#my-signup` : `/events/${event._id}`;
          todos.push({eventId: event._id, eventName: event.name, label, dueAt: custom.find(x => x.label === item)?.dueAt ?? event.startsAt, href, responsible, blocked});
        }
      }
    }
    return { student: publicStudent(student), money: finance.summary, events: rows, attendance: await attendanceFor(ctx, student), todos };
  },
});

export const teamRoster = query({
  args: {}, returns: v.any(),
  handler: async ctx => {
    const user = await requireViewer(ctx);
    if (!isCoachOrTravelLead(user)) throw new ConvexError("Only a Coach or Travel Lead can open the team roster.");
    const season = await activeSeason(ctx);
    const students = await ctx.db.query("students").withIndex("by_seasonId", q => q.eq("seasonId", season._id)).take(500);
    // Travel Lead gets the public fields plus groups and profileRevision (to call setStudentSecondaryAndLeadership); no health or contact data.
    return students.map(student => ({ ...(user.role === "coach" ? privateStudent(student) : { ...publicStudent(student), ...studentGroups(student), profileRevision: student.profileRevision ?? 0 }), fundraiserConnected: !!student.fundraiserUrl }));
  },
});

export const mentorReport = query({
  args: {}, returns: v.any(),
  handler: async ctx => {
    const user = await requireViewer(ctx);
    requireRole(user, "coach", "mentor");
    const season = await activeSeason(ctx);
    const students = await ctx.db.query("students").withIndex("by_seasonId", q => q.eq("seasonId", season._id)).take(500);
    const events = await ctx.db.query("events").withIndex("by_seasonId_and_archived_and_endsAt", q => q.eq("seasonId", season._id).eq("archived", false)).take(200).then(rows => rows.sort((a, b) => a.startsAt - b.startsAt));
    const meetings = await ctx.db.query("attendanceMeetings").withIndex("by_seasonId_and_startsAt", q => q.eq("seasonId", season._id)).take(500);
    const report = [];
    const active = students.filter(x => x.active);
    // Confirmed sign-ups read once per listed event, not each student's whole (and cut) participation history.
    const confirmed = await confirmedStudentsByEvent(ctx, events, active);
    for (const student of active) {
      report.push({ student: mentorStudent(student), attendance: await attendanceFor(ctx, student, meetings), events: events.filter(e => confirmed.get(e._id)?.has(student._id)).map(e => ({ id: e._id, name: e.name })) });
    }
    return report;
  },
});

export type ReadinessColumn = { key: string; label: string };
type ReadinessEventFields = Pick<Doc<"events">, "feeCents" | "permissionRequired" | "firstRequired" | "type" | "overnight" | "roomingEnabled" | "shiftsEnabled" | "minShiftsPerStudent">;

/**
 * The requirement columns that apply to one event, in display order. A requirement an event does not have gets no column.
 * The permission form column appears only while permission signing is open for the team. "Something to know" requirements
 * get no column (they are notes, never open). Shifts get a column when the event needs at least one shift (shiftsOffered
 * is how many active shifts the event has).
 */
export function readinessColumns(event: ReadinessEventFields, options: { signingOpen: boolean; requirements: Pick<Doc<"requirements">, "key" | "label" | "kind">[]; shiftsOffered?: number }): ReadinessColumn[] {
  return [
    ...(event.feeCents > 0 ? [{ key: "payment", label: "Payment" }] : []),
    ...(event.permissionRequired && options.signingOpen ? [{ key: "permission", label: "Permission form" }] : []),
    ...(event.type === "Competition" || event.firstRequired ? [{ key: "first", label: "FIRST registration" }] : []),
    ...checkoffRequirements(options.requirements).map(requirement => ({ key: `custom:${requirement.key}`, label: requirement.label })),
    ...(event.overnight && event.roomingEnabled ? [{ key: "room", label: "Room choice" }] : []),
    ...(shiftMinimum(event, options.shiftsOffered ?? 0) > 0 ? [{ key: "shifts", label: "Shifts" }] : []),
  ];
}

/**
 * The Event readiness list reads at most READINESS_LIST_EVENTS events. Per event it reads at most READINESS_LIST_REQUIREMENTS
 * requirements and, only when nothing else lists the event, READINESS_LIST_CHARGES charges: 100 x (25 + 25) + 100 events = 5,100
 * documents, well under Convex's 32,000-document limit (the old 200 x (100 + 50) approached it at 30,200). An event with shifts
 * turned on also reads its shift rows until it finds an active one (at most 101): 100 x 101 more in the worst case, 15,200 in all.
 */
const READINESS_LIST_EVENTS = 100;
const READINESS_LIST_REQUIREMENTS = 25;
const READINESS_LIST_CHARGES = 25;

/** Whether any of the event's charges (first 25) still has a balance due. Bounded per event. */
async function eventHasOpenCharge(ctx: QueryCtx, eventId: Id<"events">) {
  const charges = await ctx.db.query("charges").withIndex("by_eventId_and_studentId", q => q.eq("eventId", eventId)).take(READINESS_LIST_CHARGES);
  return charges.some(charge => effectiveChargeCents(charge) - charge.appliedCents > 0);
}

/** Whether the event has at least one shift that was not removed. Reads at most 101 shift rows, like activeShifts. */
async function hasActiveShift(ctx: QueryCtx, eventId: Id<"events">) {
  const rows = await ctx.db.query("eventShifts").withIndex("by_eventId_and_startsAt", q => q.eq("eventId", eventId)).take(101);
  return rows.some(shift => !shift.archived);
}

const readinessListedEvent = v.object({ _id: v.id("events"), name: v.string(), type: v.string(), startsAt: v.number(), endsAt: v.number(), requirements: v.array(v.string()), isPast: v.boolean(), hasStudents: v.boolean() });

/** Deprecated: kept for clients cached from the previous release (returns the plain array); remove in a later PR. Use `readinessEventsList`. */
export const readinessEvents = query({
  args: { asOf: v.number() },
  returns: v.array(readinessListedEvent),
  handler: async (ctx, args) => readinessEventsFor(ctx, await requireViewer(ctx), args),
});

/**
 * Events a Coach or Travel Lead has something to complete for: only those with at least one requirement or team transport. At most
 * READINESS_LIST_EVENTS events are read: the ones ending soonest from `asOf` on come first, then the most recent past ones fill what is left.
 * `more` is true when events were left out, so the screen can say so.
 */
export const readinessEventsList = query({
  args: { asOf: v.number() },
  returns: v.object({ events: v.array(readinessListedEvent), more: v.boolean() }),
  handler: async (ctx, args) => readinessEventsListFor(ctx, await requireViewer(ctx), args),
});

/** Events with readiness to complete, for this actor (the signed-in viewer, or an assistant key's Coach). Old behavior: the newest-ending 100 events. */
export async function readinessEventsFor(ctx: QueryCtx, user: Doc<"appUsers">, args: { asOf: number }) {
    if (!isCoachOrTravelLead(user)) throw new ConvexError("Only a Coach or Travel Lead can see event readiness.");
    const season = await activeSeason(ctx);
    // Newest-ending first so a long season keeps its upcoming and recent events; the list is re-sorted oldest-first below.
    const events = await ctx.db.query("events").withIndex("by_seasonId_and_archived_and_endsAt", q => q.eq("seasonId", season._id).eq("archived", false)).order("desc").take(READINESS_LIST_EVENTS);
    return readinessListed(ctx, events, args.asOf);
}

/** Same list, but the soonest events first, with a signal when events were left out. */
export async function readinessEventsListFor(ctx: QueryCtx, user: Doc<"appUsers">, args: { asOf: number }) {
    if (!isCoachOrTravelLead(user)) throw new ConvexError("Only a Coach or Travel Lead can see event readiness.");
    if (!Number.isFinite(args.asOf)) throw new ConvexError("The time to compare events against isn't a valid time.");
    const season = await activeSeason(ctx);
    // Upcoming (and running) events soonest first, so a long season never pushes the next event off the list. Past events only fill what is left, newest first.
    // One row past the limit tells whether any were left out.
    const upcoming = await ctx.db.query("events").withIndex("by_seasonId_and_archived_and_endsAt", q => q.eq("seasonId", season._id).eq("archived", false).gte("endsAt", args.asOf)).take(READINESS_LIST_EVENTS + 1);
    let more = upcoming.length > READINESS_LIST_EVENTS;
    const events = upcoming.slice(0, READINESS_LIST_EVENTS);
    if (!more) {
      const room = READINESS_LIST_EVENTS - events.length;
      const past = await ctx.db.query("events").withIndex("by_seasonId_and_archived_and_endsAt", q => q.eq("seasonId", season._id).eq("archived", false).lt("endsAt", args.asOf)).order("desc").take(room + 1);
      if (past.length > room) more = true;
      events.push(...past.slice(0, room));
    }
    return { events: await readinessListed(ctx, events, args.asOf), more };
}

/** The listed events (those with something to complete), oldest start first. */
async function readinessListed(ctx: QueryCtx, events: Doc<"events">[], asOf: number) {
    const signingOpen = !(await permissionSigningPaused(ctx));
    const listed = [];
    for (const event of events) {
      if (event.cancelled) continue;
      const requirements = await ctx.db.query("requirements").withIndex("by_eventId", q => q.eq("eventId", event._id)).take(READINESS_LIST_REQUIREMENTS);
      const shiftsOffered = event.shiftsEnabled && await hasActiveShift(ctx, event._id) ? 1 : 0;
      const columns = readinessColumns(event, { signingOpen, requirements, shiftsOffered });
      // A free event still shows Payment (as its page does) while someone owes an event charge. Only events that would otherwise be skipped pay for this read.
      if (!columns.some(column => column.key === "payment") && await eventHasOpenCharge(ctx, event._id)) columns.unshift({ key: "payment", label: "Payment" });
      // While signing is paused the form column is hidden, but the page still counts an unsigned form against readiness, so the list keeps the event too.
      const formsNotOpen = event.permissionRequired && !signingOpen;
      if (!columns.length && !event.transportEnabled && !formsNotOpen) continue;
      listed.push({ _id: event._id, name: event.name, type: event.type, startsAt: event.startsAt, endsAt: event.endsAt, requirements: [...columns.map(column => column.label), ...(formsNotOpen ? ["Permission form (not open yet)"] : []), ...(event.transportEnabled ? ["Transport"] : [])], isPast: event.endsAt < asOf, hasStudents: (await ctx.db.query("participants").withIndex("by_eventId_and_status", q => q.eq("eventId", event._id).eq("status", "confirmed")).first()) !== null });
    }
    return listed.sort((a, b) => a.startsAt - b.startsAt);
}

const leftoverHidden = new Set(["Required payment", READINESS_PERMISSION, READINESS_SHIFTS, "FIRST registration and Consent & Release", "FIRST registration", "Room selection", "This event is canceled."]);

export const eventReadiness = query({
  args: { eventId: v.id("events"), studentId: v.optional(v.id("students")) }, returns: v.any(),
  handler: async (ctx, args) => eventReadinessFor(ctx, await requireViewer(ctx), args),
});

/** One event's readiness for this viewer (the signed-in viewer, or an assistant key's Coach). */
export async function eventReadinessFor(ctx: QueryCtx, user: Doc<"appUsers">, args: { eventId: Id<"events">; studentId?: Id<"students"> }) {
    const event = await ctx.db.get(args.eventId);
    const season = await activeSeason(ctx);
    if (!event || event.seasonId !== season._id || event.archived) throw new ConvexError("This event is no longer available. It may have moved to Past events. Reload to see current events.");
    if (user.role === "student" || user.role === "parent") {
      if (!args.studentId) throw new ConvexError("Choose a student to see what's left for this event.");
      const student = await studentAccess(ctx, user, args.studentId);
      return { event: { _id: event._id, name: event.name }, students: [{ student: publicStudent(student), ...await studentReadiness(ctx, event, student) }], transportation: null, rooming: null, overall: null };
    }
    if (enrollmentPending(event)) return { event: { _id: event._id, name: event.name }, columns: [], counts: { students: 0, ready: 0, open: 0, openItems: 0 }, students: [], transportation: null, rooming: null, overall: "open", enrollmentState: event.enrollmentState, coverage: { participantsComplete: false, roomingComplete: false } };
    const participantPage = await ctx.db.query("participants").withIndex("by_eventId", q => q.eq("eventId", event._id)).take(501);
    const participantsComplete = participantPage.length <= 500;
    const participants = participantPage.slice(0, 500);
    const signingOpen = !(await permissionSigningPaused(ctx));
    const custom = await ctx.db.query("requirements").withIndex("by_eventId", q => q.eq("eventId", event._id)).take(100);
    const shifts = event.shiftsEnabled ? await activeShifts(ctx, event._id) : [];
    const shiftPlaces = event.shiftsEnabled ? await eventShiftSignups(ctx, event._id) : [];
    const minShifts = shiftMinimum(event, shifts.length);
    const base = readinessColumns(event, { signingOpen, requirements: custom, shiftsOffered: shifts.length });
    const built = [];
    for (const p of participants.filter(x => x.status === "confirmed")) {
      const student = await ctx.db.get(p.studentId);
      if (!student?.active || student.seasonId !== season._id) continue;
      const shiftCount = shiftPlaces.filter(x => x.studentId === student._id && shifts.some(s => s._id === x.shiftId)).length;
      const readiness = await studentReadiness(ctx, event, student, event.shiftsEnabled ? { shifts: { offered: shifts, places: shiftPlaces.filter(x => x.studentId === student._id) } } : {});
      // Same rule as the roster's permission chip: a signed form waiting for a Coach reads "Signed · needs review" (still not ready).
      const permissionInReview = signingOpen && readiness.permissionStatus === "missing" && (await coverageFor(ctx, student._id, event._id))?.state === "pending";
      const charges = await ctx.db.query("charges").withIndex("by_eventId_and_studentId", q => q.eq("eventId", event._id).eq("studentId", student._id)).take(101);
      const dueCents = charges.reduce((sum, charge) => sum + Math.max(0, effectiveChargeCents(charge) - charge.appliedCents), 0);
      const room = event.overnight && event.roomingEnabled ? await roomSelectionState(ctx, event._id, student._id) : null;
      built.push({ student, readiness, dueCents, room, shiftCount, permissionInReview });
    }
    // Payment shows for a free event too when a student still owes an event charge.
    const columns: ReadinessColumn[] = [...base];
    if (!columns.some(c => c.key === "payment") && built.some(b => b.readiness.open.includes("Required payment"))) columns.unshift({ key: "payment", label: "Payment" });
    const leftovers = (open: string[]) => open.filter(item => !leftoverHidden.has(item) && !checkoffRequirements(custom).some(r => r.label === item));
    if (built.some(b => leftovers(b.readiness.open).length)) columns.push({ key: "review", label: "Needs review" });
    const rowsBuilt = built.map(({ student, readiness, dueCents, room, shiftCount, permissionInReview }) => {
      const cells = columns.map(column => {
        const cell = (done: boolean, doneText: string, openText: string) => ({ key: column.key, state: done ? "done" as const : "open" as const, text: done ? doneText : openText });
        if (column.key === "payment") return cell(!readiness.open.includes("Required payment"), "Paid", dueCents > 0 ? `Owes ${chargeCurrency(dueCents)}` : "Payment not complete");
        if (column.key === "permission") return cell(readiness.permissionStatus !== "missing", "Signed", permissionInReview ? "Signed · needs review" : "Not signed yet");
        if (column.key === "shifts") { const text = `${shiftCount} signed up (${minShifts} needed)`; return cell(!readiness.open.includes(READINESS_SHIFTS), text, text); }
        if (column.key === "first") {
          if (event.type === "Competition") return cell(readiness.firstRegistrationState === "verified", "Verified", readiness.firstRegistrationState === "awaitingVerification" ? "Waiting for Coach approval" : "Not finished");
          return cell(!readiness.open.includes("FIRST registration"), "Done", "Not marked done");
        }
        if (column.key === "room") return cell(!readiness.open.includes("Room selection"), "Chosen", room?.membership ? "Room group not final yet" : "No room choice yet");
        if (column.key === "review") { const items = leftovers(readiness.open); return cell(items.length === 0, "Nothing to review", items.join("; ")); }
        return cell(!readiness.open.includes(column.label), "Done", "Not done");
      });
      const openCells = cells.filter(item => item.state === "open");
      // While signing is paused the Permission form column is hidden, but a required unsigned form still keeps the student from being ready.
      // The per-student reason stays server-side while paused: rows carry only the combined state and count, the page gets an event-level count.
      const awaitingForm = event.permissionRequired && !signingOpen && readiness.permissionStatus === "missing";
      const openCount = openCells.length + (awaitingForm ? 1 : 0);
      return { awaitingForm, shiftCount, row: { student: publicStudent(student), state: openCount ? "open" as const : "ready" as const, open: openCells.map(item => columns.find(c => c.key === item.key)!.label), cells, openCount, participation: readiness.participation, ...(signingOpen ? { permissionStatus: readiness.permissionStatus } : {}), firstRegistrationState: readiness.firstRegistrationState } };
    });
    const studentsAwaitingForms = rowsBuilt.filter(item => item.awaitingForm).length;
    const permissionFormsClosed = studentsAwaitingForms > 0;
    const rows = rowsBuilt.map(item => ({ ...item.row, ...(event.shiftsEnabled ? { shiftCount: item.shiftCount } : {}) }));
    const counts = { students: rows.length, ready: rows.filter(x => x.state === "ready").length, open: rows.filter(x => x.state === "open").length, openItems: rows.reduce((sum, row) => sum + row.open.length, 0) };
    const transportation = participantsComplete ? await transportSummary(ctx, event) : null;
    const roomGroupPage = await ctx.db.query("roomGroups").withIndex("by_eventId", q => q.eq("eventId", event._id)).take(101);
    const roomingComplete = roomGroupPage.length <= 100;
    const groups = roomGroupPage.slice(0, 100);
    const memberships = await Promise.all(rows.map(x => ctx.db.query("roomMemberships").withIndex("by_eventId_and_studentId", q => q.eq("eventId", event._id).eq("studentId", x.student._id)).unique()));
    const roomingCovered = memberships.every(m => m && groups.some(g => g._id === m.groupId && g.finalized && !g.needsReview));
    const rooming = !event.overnight || !event.roomingEnabled ? { state: "notApplicable", open: 0 } : { state: roomingComplete && participantsComplete && groups.every(x => x.finalized && !x.needsReview) && roomingCovered ? "ready" : "open", open: groups.filter(x => !x.finalized || x.needsReview).length + memberships.filter(x => !x).length };
    const overall = event.cancelled || !participantsComplete || !roomingComplete || counts.open || transportation?.state === "open" || rooming.state === "open" ? "open" : "ready";
    if (user.role === "mentor" && !user.travelLead) return { event: { _id: event._id, name: event.name }, columns: [], counts: null, students: [], transportation: null, rooming: null, overall };
    return { event: { _id: event._id, name: event.name }, columns, counts, students: rows.sort((a, b) => (a.state === "open" ? -1 : 1) - (b.state === "open" ? -1 : 1)), transportation, rooming, overall, permissionFormsClosed, studentsAwaitingForms, shifts: event.shiftsEnabled ? { minimum: minShifts, total: shifts.length } : null, notes: custom.filter(r => r.kind === "info").map(r => ({ key: r.key, label: r.label, instructions: r.instructions ?? null, url: r.url ?? null })), coverage: { participantsComplete, roomingComplete } };
}

export const updateStudentProfile = mutation({
  args: { studentId: v.id("students"), expectedRevision: v.number(), preferredName: v.optional(v.string()), shirtSize: v.optional(v.string()), emergencyName: v.optional(v.string()), emergencyRelationship: v.optional(v.string()), emergencyPhone: v.optional(v.string()), allergies: v.optional(v.object({ state: v.union(v.literal("unknown"), v.literal("none"), v.literal("reported")), text: v.optional(v.string()) })), medications: v.optional(v.object({ state: v.union(v.literal("unknown"), v.literal("none"), v.literal("reported")), text: v.optional(v.string()) })), otcAuthorization: v.optional(v.union(v.literal("yes"), v.literal("contact"), v.literal("no"))) }, returns: v.null(),
  handler: async (ctx, args) => {
    const user = await requireViewer(ctx);
    const student = await studentAccess(ctx, user, args.studentId);
    if ((student.profileRevision ?? 0) !== args.expectedRevision) throw new ConvexError("Profile changed since you opened it. Reload to see the latest, then try again.");
    const before = privateStudent(student);
    const changes: Partial<Doc<"students">> = {};
    if (args.preferredName !== undefined) {
      if (user.role === "mentor") throw new ConvexError("Mentors can't change a preferred name. Ask a Coach.");
      const name = args.preferredName.trim();
      if (!name || name.length > 80) throw new ConvexError("Enter a preferred name (up to 80 characters).");
      changes.preferredName = name;
    }
    if (args.shirtSize !== undefined) {
      if (user.role !== "student" && user.role !== "coach" && user.role !== "parent") throw new ConvexError("Only the student, a parent or a Coach can change shirt size.");
      if (!["XS", "S", "M", "L", "XL", "2XL", "3XL"].includes(args.shirtSize.trim())) throw new ConvexError("Choose a valid shirt size.");
      changes.shirtSize = args.shirtSize.trim();
    }
    const privateEdit = args.emergencyName !== undefined || args.emergencyRelationship !== undefined || args.emergencyPhone !== undefined || args.allergies !== undefined || args.medications !== undefined || args.otcAuthorization !== undefined;
    if (privateEdit && user.role !== "coach" && user.role !== "parent") throw new ConvexError("Only a parent or a Coach can change Health information and emergency contacts.");
    if (args.otcAuthorization !== undefined) throw new ConvexError("Over-the-counter medication choices are no longer on this profile. Reload the page, then save again.");
    if (args.emergencyName !== undefined) changes.emergencyName = args.emergencyName.trim();
    if (args.emergencyRelationship !== undefined) changes.emergencyRelationship = args.emergencyRelationship.trim();
    if (args.emergencyPhone !== undefined) changes.emergencyPhone = normalizeChangedPhone(args.emergencyPhone, student.emergencyPhone, "Emergency contact phone");
    if (args.allergies !== undefined) changes.allergies = args.allergies;
    if (args.medications !== undefined) changes.medications = args.medications;
    if (privateEdit && student.consentProfileV2CompletedAt !== undefined) changes.consentProfileV2CompletedAt = undefined;
    changes.profileRevision = (student.profileRevision ?? 0) + 1;
    if (privateEdit) {
      const setupDraft = await ctx.db.query("setupDrafts").withIndex("by_studentId", q => q.eq("studentId", student._id)).unique();
      if (setupDraft) await ctx.db.delete(setupDraft._id);
    }
    await ctx.db.patch(student._id, changes);
    await audit(ctx, user, "students", student._id, "updateProfile", before, changes);
    return null;
  },
});

export const setTheme = mutation({
  args: { theme: v.union(v.literal("light"), v.literal("dark"), v.literal("system")) }, returns: v.null(),
  handler: async (ctx, args) => { const user = await requireViewer(ctx); await ctx.db.patch(user._id, { theme: args.theme }); return null; },
});

/** The signed-in applicant sees only their current-season request. */
export const joinStatus = query({
  args: {},
  returns: v.object({ status: v.union(v.literal("none"), v.literal("pending"), v.literal("declined"), v.literal("approved")) }),
  handler: async ctx => {
    const who = await identity(ctx);
    const season = await activeSeason(ctx);
    const latest = await ctx.db.query("joinRequests").withIndex("by_authUserId", q => q.eq("authUserId", who.authUserId)).order("desc").first();
    return { status: latest?.seasonId === season._id ? latest.status : "none" as const };
  },
});

export const requestJoin = mutation({
  args: { code: v.string(), firstName: v.string(), lastName: v.string() }, returns: v.union(v.id("joinRequests"), v.null()),
  handler: async (ctx, args) => {
    const who = await identity(ctx);
    if (await ctx.db.query("adultEmailIdentities").withIndex("by_authUserId", q => q.eq("authUserId", who.authUserId)).unique()) throw new ConvexError(googleRequiredForStudents);
    if (await ctx.db.query("parentEmailIdentities").withIndex("by_authUserId", q => q.eq("authUserId", who.authUserId)).unique()) throw new ConvexError(googleRequiredForStudents);
    const season = await activeSeason(ctx);
    const latest = await ctx.db.query("joinRequests").withIndex("by_authUserId", q => q.eq("authUserId", who.authUserId)).order("desc").first();
    const existing = latest?.seasonId === season._id ? latest : null;
    if (existing?.status === "pending") return existing._id;
    if (existing?.status === "approved") return null;
    const now = Date.now();
    if (await joinAttemptsLocked(ctx, who.authUserId, now)) return null;
    // Same per-account limits as checkInvitationCode, so team codes cannot be guessed faster here.
    if (!(await codeLimiter.limit(ctx, "studentCodeAttempts", { key: who.authUserId })).ok || !(await codeLimiter.limit(ctx, "studentCodeDailyAttempts", { key: who.authUserId })).ok) return null;
    if (!(await usableTeamCode(ctx, args.code, season._id, now))) {
      await recordFailedJoinAttempt(ctx, who.authUserId, now);
      return null;
    }
    await clearJoinAttempts(ctx, who.authUserId);
    const firstName = args.firstName.trim(); const lastName = args.lastName.trim();
    if (!firstName || !lastName || firstName.length > 80 || lastName.length > 80) throw new ConvexError("Enter your first and last name, each under 80 characters.");
    if (existing) {
      await ctx.db.patch(existing._id, { email: who.email.toLowerCase(), firstName, lastName, status: "pending", createdAt: now, decidedAt: undefined, decidedBy: undefined });
      await queueJoinRequestDigest(ctx);
      return existing._id;
    }
    const requestId = await ctx.db.insert("joinRequests", { authUserId: who.authUserId, email: who.email.toLowerCase(), firstName, lastName, seasonId: season._id, status: "pending", createdAt: now });
    await queueJoinRequestDigest(ctx);
    return requestId;
  },
});
