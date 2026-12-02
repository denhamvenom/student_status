import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { createFundraiserFor, fundraiserStudentsFor, fundraiserWorkspaceFor, listFundraisersFor, postFundraiserTotalsFor, previewFundraiserRow } from "../fundraisers";
import { activeSeason } from "./access";
import { appRequestKey, assistantError, dollars, pageOptions, percent, plural, studentName, type Args } from "./assistantOpKit";
import type { RegistryPart } from "./assistantOperations";

/** Fundraisers (Money → Fundraisers): the same list, workspace, create and post the Coach uses. */

type TotalRow = { studentId: Id<"students">; grossCents: number };
const rowsOf = (args: Args) => args.rows as TotalRow[];
const fundraiserIdOf = (args: Args) => args.fundraiserId as Id<"fundraisers">;

function splitArgs(args: Args) {
  const studentBps = args.studentBps as number, teamBps = args.teamBps as number;
  if (studentBps + teamBps !== 10000) throw assistantError("bad_request", "studentBps and teamBps must add up to 10000 (100%).", "Fix the split, for example studentBps 6000 and teamBps 4000, and send the request again.");
  return { studentBps, teamBps };
}

/** Each row as posting would see it now, with the student's name; a row the app refuses names the student. */
async function previewRows(ctx: QueryCtx, fundraiser: Doc<"fundraisers">, rows: TotalRow[]) {
  const out = [];
  for (const row of rows) {
    const name = await studentName(ctx, row.studentId);
    try {
      out.push({ name, ...await previewFundraiserRow(ctx, fundraiser, row) });
    } catch (error) {
      if (error instanceof ConvexError && typeof error.data === "string") throw new ConvexError(`${name}: ${error.data}`);
      throw error;
    }
  }
  return out;
}

export const FUNDS_OPERATIONS: RegistryPart<"fundraisers.list" | "fundraisers.get" | "fundraisers.create" | "fundraisers.postTotals"> = {
  "fundraisers.list": {
    run: async ({ ctx, actor, args }) => {
      const result = await listFundraisersFor(ctx, actor, pageOptions(args, 30));
      return {
        items: result.page.map(f => ({ fundraiserId: f._id, name: f.name, state: f.state, studentBps: f.studentBps, teamBps: f.teamBps, revision: f.revision, updatedAt: f.updatedAt })),
        nextCursor: result.isDone ? null : result.continueCursor,
      };
    },
  },
  "fundraisers.get": {
    run: async ({ ctx, actor, args }) => {
      const fundraiserId = fundraiserIdOf(args);
      const workspace = await fundraiserWorkspaceFor(ctx, actor, fundraiserId);
      const students = await fundraiserStudentsFor(ctx, actor, fundraiserId, pageOptions(args, 30));
      const { fundraiser, totals, job } = workspace;
      return {
        fundraiser: { fundraiserId: fundraiser._id, name: fundraiser.name, state: fundraiser.state, studentBps: fundraiser.studentBps, teamBps: fundraiser.teamBps, revision: fundraiser.revision, updatedAt: fundraiser.updatedAt },
        totals: { grossCents: totals.grossCents, studentCreditCents: totals.travelCreditCents, teamCents: totals.teamCents, students: totals.memberCount },
        latestPosting: job ? { state: job.state, processed: job.processed, posted: job.committed, held: job.held, updatedAt: job.updatedAt } : null,
        canPost: workspace.capabilities.canPost,
        students: {
          items: students.page.map(row => ({ studentId: row.studentId, name: row.name, grossCents: row.grossCents, studentCreditCents: row.travelCreditCents, teamCents: row.teamCents, moneyUpdating: row.financialState !== "ready" })),
          nextCursor: students.isDone ? null : students.continueCursor,
        },
      };
    },
  },
  "fundraisers.create": {
    preview: async (_ctx, _actor, args) => {
      const { studentBps, teamBps } = splitArgs(args);
      return {
        summary: `Create the fundraiser "${String(args.name).trim()}" for this season. Each gross amount splits ${percent(studentBps)} to the student as Fundraising credit and ${percent(teamBps)} to the team.`,
        lines: [],
      };
    },
    // A new fundraiser depends only on its name being free this season; the app checks that again when it runs.
    fingerprint: async (ctx, args) => {
      const season = await activeSeason(ctx);
      const nameKey = String(args.name).trim().toLocaleLowerCase("en-US");
      const taken = await ctx.db.query("fundraisers").withIndex("by_seasonId_and_nameKey", q => q.eq("seasonId", season._id).eq("nameKey", nameKey)).first();
      return JSON.stringify([season._id, taken?._id ?? null]);
    },
    run: async (ctx, actor, args) => {
      const { studentBps, teamBps } = splitArgs(args);
      return { fundraiserId: await createFundraiserFor(ctx, actor, { name: String(args.name), studentBps, teamBps, idempotencyKey: appRequestKey(args) }) };
    },
  },
  "fundraisers.postTotals": {
    preview: async (ctx, _actor, args) => {
      const fundraiser = await ctx.db.get(fundraiserIdOf(args));
      if (!fundraiser) throw new ConvexError("This fundraiser isn't in the current season. Reload to see the latest.");
      const rows = await previewRows(ctx, fundraiser, rowsOf(args));
      const sum = (pick: (row: (typeof rows)[number]) => number) => rows.reduce((total, row) => total + pick(row), 0);
      const lines = rows.map(row => {
        const before = { gross: row.grossCents - row.grossDeltaCents, credit: row.travelCreditCents - row.travelDeltaCents };
        const change = row.grossDeltaCents === 0 ? "no change" : `gross ${dollars(before.gross)} → ${dollars(row.grossCents)}, Fundraising credit ${dollars(before.credit)} → ${dollars(row.travelCreditCents)}, team share ${dollars(row.teamCents)}`;
        return `${row.name}: ${change}${row.message ? `. Will be held: ${row.message}` : ""}`;
      });
      return {
        summary: `Post gross totals for ${plural(rows.length, "student")} to ${fundraiser.name} (${percent(fundraiser.studentBps)} to students, ${percent(fundraiser.teamBps)} to the team). These totals: gross ${dollars(sum(row => row.grossCents))}, student credit ${dollars(sum(row => row.travelCreditCents))}, team share ${dollars(sum(row => row.teamCents))}.`,
        lines: [...lines, `Reason: ${String(args.reason).trim()}`],
      };
    },
    // The fundraiser's revision, state and split, and each student's posted-total revision and money revision.
    fingerprint: async (ctx, args) => {
      const fundraiser = await ctx.db.get(fundraiserIdOf(args));
      if (!fundraiser) return "missing";
      const rows = await previewRows(ctx, fundraiser, rowsOf(args));
      return JSON.stringify([fundraiser.revision, fundraiser.state, fundraiser.studentBps, fundraiser.teamBps, rows.map(row => [row.studentId, row.expectedRowRevision, row.expectedFinancialRevision, row.state])]);
    },
    run: async (ctx, actor, args) => {
      const fundraiser = await ctx.db.get(fundraiserIdOf(args));
      if (!fundraiser) throw new ConvexError("This fundraiser isn't in the current season. Reload to see the latest.");
      const rows = [];
      for (const row of await previewRows(ctx, fundraiser, rowsOf(args))) {
        if (row.expectedFinancialRevision === null) throw new ConvexError(`${row.name}: ${row.message ?? "This student's money records are still updating. Wait a moment, then review again."}`);
        rows.push({ studentId: row.studentId, grossCents: row.grossCents, expectedRowRevision: row.expectedRowRevision, expectedFinancialRevision: row.expectedFinancialRevision });
      }
      const postingId = await postFundraiserTotalsFor(ctx, actor, { fundraiserId: fundraiser._id, expectedRevision: fundraiser.revision, rows, reason: String(args.reason), idempotencyKey: appRequestKey(args) });
      return { postingId, students: rows.length, note: "Posting runs in the background, one student at a time. Use fundraisers.get to see it finish before posting more students to this fundraiser." };
    },
  },
};
