import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { updateRosterFor, type RosterChange } from "../admin";
import { setSecondaryAndLeadershipFor } from "../studentSubteams";
import { firstState, verifyFirstForActor } from "../firstRegistration";
import { nameOf, plural, studentName, type Args } from "./assistantOpKit";
import type { RegistryPart } from "./assistantOperations";

/** Roster corrections (Team → student record) and FIRST verification, through the app's own helpers. */

const ROSTER_FIELDS = ["legalName", "preferredName", "subteam", "travelTeam", "roomCategory", "active"] as const;
type RosterField = (typeof ROSTER_FIELDS)[number];
const ROSTER_LABELS: Record<RosterField, string> = { legalName: "Legal name", preferredName: "Preferred name", subteam: "Subteam", travelTeam: "Travel Team", roomCategory: "Room type", active: "Active on the roster" };

function rosterText(field: RosterField, value: unknown) {
  if (field === "travelTeam" || field === "active") return value ? "yes" : "no";
  const text = typeof value === "string" ? value.trim() : "";
  return text || "not set";
}
/** Fields the assistant sent that differ from the student's record; an unchanged name never asks for a reason. */
function rosterChanges(student: Doc<"students">, args: Args) {
  return ROSTER_FIELDS.filter(field => args[field] !== undefined && rosterText(field, args[field]) !== rosterText(field, student[field]));
}
async function rosterStudent(ctx: { db: { get: (id: Id<"students">) => Promise<Doc<"students"> | null> } }, args: Args) {
  const student = await ctx.db.get(args.studentId as Id<"students">);
  if (!student) throw new ConvexError("This student is not on the current season's roster. Reload to see the current roster.");
  return student;
}

type FirstRow = { studentId: Id<"students">; expectedRevision: number };

export const ROSTER_OPERATIONS: RegistryPart<"roster.update" | "roster.setGroups" | "first.verifyMany"> = {
  "roster.update": {
    preview: async (ctx, _actor, args) => {
      const student = await rosterStudent(ctx, args);
      const changed = rosterChanges(student, args);
      const lines = changed.map(field => `${ROSTER_LABELS[field]}: ${rosterText(field, student[field])} → ${rosterText(field, args[field])}${field === "active" && args.active === false ? " (moves them off the active roster)" : ""}`);
      const reason = typeof args.reason === "string" ? args.reason.trim() : "";
      if (!changed.length) return { summary: `No roster change for ${nameOf(student)}: the details already match.`, lines: [] };
      return { summary: `Change ${plural(changed.length, "roster detail")} for ${nameOf(student)}.`, lines: [...lines, ...(reason ? [`Reason: ${reason}`] : [])] };
    },
    // Every change is shown before and after; the profile revision catches anything else saved meanwhile.
    fingerprint: async (ctx, args) => {
      const student = await ctx.db.get(args.studentId as Id<"students">);
      return JSON.stringify([student?.profileRevision ?? 0, student?.seasonId ?? null]);
    },
    run: async (ctx, actor, args) => {
      const student = await rosterStudent(ctx, args);
      const changed = rosterChanges(student, args);
      if (!changed.length) return { changed: false };
      const change: RosterChange = { studentId: student._id, expectedRevision: student.profileRevision ?? 0, ...(typeof args.reason === "string" ? { reason: args.reason } : {}) };
      for (const field of changed) Object.assign(change, { [field]: args[field] });
      await updateRosterFor(ctx, actor, change);
      return { changed: true };
    },
  },
  "roster.setGroups": {
    preview: async (ctx, _actor, args) => {
      const student = await rosterStudent(ctx, args);
      const lines = [];
      if (args.cad !== undefined && args.cad !== (student.secondarySubteam === "CAD")) lines.push(`CAD: ${student.secondarySubteam === "CAD" ? "yes" : "no"} → ${args.cad ? "yes" : "no"}`);
      if (args.leadership !== undefined && args.leadership !== (student.leadership ?? false)) lines.push(`Leadership: ${student.leadership ? "yes" : "no"} → ${args.leadership ? "yes" : "no"}`);
      return lines.length
        ? { summary: `Change ${nameOf(student)}'s groups. They join any future required events for the groups they are now in.`, lines }
        : { summary: `No group change for ${nameOf(student)}: they already match.`, lines: [] };
    },
    fingerprint: async (ctx, args) => {
      const student = await ctx.db.get(args.studentId as Id<"students">);
      return JSON.stringify([student?.profileRevision ?? 0, student?.seasonId ?? null]);
    },
    run: async (ctx, actor, args) => {
      const student = await rosterStudent(ctx, args);
      const cad = args.cad === undefined ? student.secondarySubteam === "CAD" : args.cad === true;
      const leadership = args.leadership === undefined ? student.leadership ?? false : args.leadership === true;
      if (cad === (student.secondarySubteam === "CAD") && leadership === (student.leadership ?? false)) return { changed: false };
      await setSecondaryAndLeadershipFor(ctx, actor, { studentId: student._id, secondarySubteam: cad ? "CAD" : null, leadership, expectedRevision: student.profileRevision ?? 0 });
      return { changed: true };
    },
  },
  "first.verifyMany": {
    preview: async (ctx, _actor, args) => {
      const rows = args.students as FirstRow[];
      const lines = [];
      for (const row of rows) lines.push(await studentName(ctx, row.studentId));
      return { summary: `Mark FIRST registration verified for ${plural(rows.length, "student")}: team invitation accepted and Consent & Release complete.`, lines };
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
