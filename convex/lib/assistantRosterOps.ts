import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { updateRosterFor, type RosterChange } from "../admin";
import { setSecondaryAndLeadershipFor } from "../studentSubteams";
import { firstState, verifyFirstForActor } from "../firstRegistration";
import { nameOf, nothingToChange, plural, quoted, studentName, studentsOrName, type Args } from "./assistantOpKit";
import type { RegistryPart } from "./assistantOperations";

/** Roster corrections (Team → student record) and FIRST verification, through the app's own helpers. */

const ROSTER_FIELDS = ["legalName", "preferredName", "subteam", "travelTeam", "roomCategory", "active"] as const;
type RosterField = (typeof ROSTER_FIELDS)[number];
const ROSTER_LABELS: Record<RosterField, string> = { legalName: "legal name", preferredName: "preferred name", subteam: "subteam", travelTeam: "Travel Team", roomCategory: "Room type", active: "active on the roster" };

function rosterText(field: RosterField, value: unknown) {
  if (field === "travelTeam" || field === "active") return value ? "yes" : "no";
  const text = typeof value === "string" ? value.trim() : "";
  return text || "not set";
}
/** How a value reads in a question: typed text in curly quotes, "not set" as is. */
const rosterShown = (field: RosterField, value: unknown) => { const text = rosterText(field, value); return field === "legalName" || field === "preferredName" ? (text === "not set" ? text : quoted(text)) : text; };
/** Fields the assistant sent that differ from the student's record; an unchanged name never asks for a reason. */
function rosterChanges(student: Doc<"students">, args: Args) {
  return ROSTER_FIELDS.filter(field => args[field] !== undefined && rosterText(field, args[field]) !== rosterText(field, student[field]));
}
async function rosterStudent(ctx: QueryCtx, args: Args) {
  const student = await ctx.db.get(args.studentId as Id<"students">);
  if (!student) throw new ConvexError("This student is not on the current season's roster. Reload to see the current roster.");
  return student;
}
/** What a subteam or group change can set off: the membership sync signs the student up for matching required events. */
const JOINS_EVENTS = "They are signed up for any future required events for the groups they are now in, and those events' fees are added.";

type FirstRow = { studentId: Id<"students">; expectedRevision: number };
const FIRST_DETAIL = "(Team invitation accepted and Consent & Release complete in FIRST.)";

export const ROSTER_OPERATIONS: RegistryPart<"roster.update" | "roster.setGroups" | "first.verifyMany"> = {
  "roster.update": {
    preview: async (ctx, _actor, args) => {
      const student = await rosterStudent(ctx, args);
      const name = nameOf(student);
      const changed = rosterChanges(student, args);
      if (!changed.length) throw nothingToChange(`Nothing to change: ${name}'s roster details already match.`);
      const reason = typeof args.reason === "string" ? args.reason.trim() : "";
      const joins = changed.includes("subteam") || (changed.includes("active") && args.active === true);
      const one = changed.length === 1 ? changed[0] : null;
      const summary = one === "travelTeam" ? `Can I ${args.travelTeam ? `put ${name} on` : `take ${name} off`} the Travel Team?`
        : one === "active" ? `Can I ${args.active ? `bring ${name} back onto` : `move ${name} off`} the active roster?`
        : one ? `Can I change ${name}'s ${ROSTER_LABELS[one]} from ${rosterShown(one, student[one])} to ${rosterShown(one, args[one])}?`
        : `Can I change ${plural(changed.length, "roster detail")} for ${name}?`;
      return {
        summary,
        note: [
          ...(joins ? [JOINS_EVENTS] : changed.includes("active") ? [`${name} moves off the active roster.`] : []),
          ...(reason ? [`Reason: ${reason}`] : []),
        ],
        lines: changed.length === 1 ? [] : changed.map(field => `${ROSTER_LABELS[field][0].toUpperCase()}${ROSTER_LABELS[field].slice(1)}: ${rosterShown(field, student[field])} → ${rosterShown(field, args[field])}`),
      };
    },
    // Every change is shown before and after; the profile revision catches anything else saved meanwhile.
    fingerprint: async (ctx, args) => {
      const student = await ctx.db.get(args.studentId as Id<"students">);
      return JSON.stringify([student?.profileRevision ?? 0, student?.seasonId ?? null]);
    },
    run: async (ctx, actor, args) => {
      const student = await rosterStudent(ctx, args);
      const changed = rosterChanges(student, args);
      if (!changed.length) throw nothingToChange(`Nothing to change: ${nameOf(student)}'s roster details already match.`);
      const change: RosterChange = { studentId: student._id, expectedRevision: student.profileRevision ?? 0, ...(typeof args.reason === "string" ? { reason: args.reason } : {}) };
      for (const field of changed) Object.assign(change, { [field]: args[field] });
      await updateRosterFor(ctx, actor, change);
      return { changed: true };
    },
  },
  "roster.setGroups": {
    preview: async (ctx, _actor, args) => {
      const student = await rosterStudent(ctx, args);
      const name = nameOf(student);
      const moves: string[] = [];
      if (args.cad !== undefined && args.cad !== (student.secondarySubteam === "CAD")) moves.push(args.cad ? "add them to CAD" : "take them out of CAD");
      if (args.leadership !== undefined && args.leadership !== (student.leadership ?? false)) moves.push(args.leadership ? "add them to Leadership" : "take them out of Leadership");
      if (!moves.length) throw nothingToChange(`Nothing to change: ${name}'s groups already match.`);
      return { summary: `Can I change ${name}'s groups: ${moves.join(" and ")}?`, note: [JOINS_EVENTS], lines: [] };
    },
    fingerprint: async (ctx, args) => {
      const student = await ctx.db.get(args.studentId as Id<"students">);
      return JSON.stringify([student?.profileRevision ?? 0, student?.seasonId ?? null]);
    },
    run: async (ctx, actor, args) => {
      const student = await rosterStudent(ctx, args);
      const cad = args.cad === undefined ? student.secondarySubteam === "CAD" : args.cad === true;
      const leadership = args.leadership === undefined ? student.leadership ?? false : args.leadership === true;
      if (cad === (student.secondarySubteam === "CAD") && leadership === (student.leadership ?? false)) throw nothingToChange(`Nothing to change: ${nameOf(student)}'s groups already match.`);
      await setSecondaryAndLeadershipFor(ctx, actor, { studentId: student._id, secondarySubteam: cad ? "CAD" : null, leadership, expectedRevision: student.profileRevision ?? 0 });
      return { changed: true };
    },
  },
  "first.verifyMany": {
    preview: async (ctx, _actor, args) => {
      const rows = args.students as FirstRow[];
      const names = [];
      let verified = 0;
      for (const row of rows) {
        names.push(await studentName(ctx, row.studentId));
        if ((await firstState(ctx, row.studentId))?.status === "verified") verified++;
      }
      if (verified === rows.length) throw nothingToChange(`Nothing to change: FIRST registration is already verified for ${studentsOrName(names)}.`);
      return { summary: `Can I mark FIRST registration verified for ${studentsOrName(names)}? ${FIRST_DETAIL}`, note: [], lines: rows.length === 1 ? [] : names };
    },
    fingerprint: async (ctx, args) => {
      const states = [];
      for (const row of args.students as FirstRow[]) {
        const state = await firstState(ctx, row.studentId);
        states.push([state?.status ?? "needsCompletion", state?.revision ?? 0]);
      }
      return JSON.stringify(states);
    },
    run: async (ctx, actor, args) => {
      const verified = [];
      for (const row of args.students as FirstRow[]) {
        try {
          verified.push({ studentId: row.studentId, revision: await verifyFirstForActor(ctx, actor, { studentId: row.studentId, expectedRevision: row.expectedRevision, teamAccepted: true, consentRelease: true }) });
        } catch (error) {
          // One refusal stops the whole request (nothing is saved); say which student it was about.
          if (error instanceof ConvexError && typeof error.data === "string") throw new ConvexError(`${await studentName(ctx, row.studentId)}: ${error.data}`);
          throw error;
        }
      }
      return { verified };
    },
  },
};
