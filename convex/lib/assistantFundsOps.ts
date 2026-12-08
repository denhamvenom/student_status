import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { addTeamAmountsFor, createFundraiserFor, teamMoneyStateProblem, fundraiserStudentsFor, fundraiserTeamLinesFor, fundraiserWorkspaceFor, listFundraisersFor, postFundraiserTotalsFor, previewFundraiserRow, removeTeamAmountFor, searchFundraisersFor } from "../fundraisers";
import { activeSeason } from "./access";
import { appRequestKey, assistantError, dollars, moreOrLess, nothingToChange, pageOptions, oneLine, percent, plural, quoted, studentName, type Args, type RunMeta } from "./assistantOpKit";
import { balanceDue } from "./assistantFeesOps";
import { offsetOf, searchTerms } from "./assistantListOps";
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

async function fundraiserOrThrow(ctx: QueryCtx, args: Args) {
  const fundraiser = await ctx.db.get(fundraiserIdOf(args));
  if (!fundraiser || fundraiser.seasonId !== (await activeSeason(ctx))._id) throw new ConvexError("This fundraiser isn't in the current season. Use fundraisers.list to see the current ones.");
  return fundraiser;
}

type TeamLine = { label: string; amountCents: number; note?: string };
const teamLinesOf = (args: Args) => (args.lines as TeamLine[]).map(line => ({ label: String(line.label).trim(), amountCents: line.amountCents, ...(typeof line.note === "string" && line.note.trim() ? { note: line.note.trim() } : {}) }));
const lineKey = (line: { label: string; amountCents: number }) => `${line.label.toLocaleLowerCase("en-US")}|${line.amountCents}`;

/** The fundraiser's team money lines that still count (removed ones are history). At most 100 are ever stored. */
async function activeTeamLines(ctx: QueryCtx | MutationCtx, fundraiserId: Id<"fundraisers">) {
  return await ctx.db.query("fundraiserTeamLines").withIndex("by_fundraiserId", q => q.eq("fundraiserId", fundraiserId)).take(101);
}
/**
 * Which lines have the same name and amount as one already counted on the fundraiser, or as an earlier line in this request.
 * Refused unless allowDuplicate is true; when it is, the question marks those lines so the Coach sees them.
 */
function duplicateLines(fundraiser: Doc<"fundraisers">, existing: Doc<"fundraiserTeamLines">[], lines: TeamLine[], args: Args) {
  const seen = new Set(existing.filter(row => row.removedAt === undefined).map(lineKey));
  const duplicates = lines.map(line => { const dup = seen.has(lineKey(line)); seen.add(lineKey(line)); return dup; });
  const first = lines.findIndex((_, index) => duplicates[index]);
  if (first >= 0 && args.allowDuplicate !== true) throw assistantError("rejected", `${quoted(lines[first].label)} for ${dollars(lines[first].amountCents)} is already on ${quoted(fundraiser.name)}, or appears twice in this request.`, "If it really is a second one, send the request again with allowDuplicate: true. Nothing was changed.");
  return duplicates;
}

/** What an assistant is told when it tries to remove team money it didn't add (a person's line, another connection's, or one from before lines recorded their connection). */
export const TEAM_LINE_NOT_YOURS = "This assistant can only remove team money it added itself. Ask the Coach to remove this line on Money → Fundraisers.";

/**
 * The line a removal names, with its fundraiser, after every check that decides whether the removal may happen: it is a current line,
 * this same connection added it, it is still counted and the fundraiser is open for changes. Used by the question and by the change
 * itself, so a line this connection may not remove is refused before anything waits for the Coach.
 */
async function removableLine(ctx: QueryCtx, args: Args, meta: RunMeta) {
  const line = await ctx.db.get(args.lineId as Id<"fundraiserTeamLines">);
  const fundraiser = line ? await ctx.db.get(line.fundraiserId) : null;
  if (!line || !fundraiser || fundraiser.seasonId !== (await activeSeason(ctx))._id) throw new ConvexError("This team money line isn't in the current season. Use fundraisers.teamLines to see the current lines.");
  // Only a line this same connection added. Lines from before they recorded their connection have no id, so they are refused too.
  if (line.viaAssistantKeyId !== meta.keyId) throw assistantError("rejected", TEAM_LINE_NOT_YOURS, "Nothing was changed.");
  if (line.removedAt !== undefined) throw new ConvexError("This line was already removed. Use fundraisers.teamLines to see the current lines.");
  const problem = teamMoneyStateProblem(fundraiser.state);
  if (problem) throw new ConvexError(problem);
  return { line, fundraiser };
}

export const FUNDS_OPERATIONS: RegistryPart<"fundraisers.list" | "fundraisers.get" | "fundraisers.teamLines" | "fundraisers.create" | "fundraisers.postTotals" | "fundraisers.postTeamAmounts" | "fundraisers.removeTeamAmount"> = {
  "fundraisers.list": {
    run: async ({ ctx, actor, args }) => {
      const item = (f: Doc<"fundraisers">) => ({ fundraiserId: f._id, name: f.name, state: f.state, studentBps: f.studentBps, teamBps: f.teamBps, revision: f.revision, updatedAt: f.updatedAt });
      const terms = searchTerms(args.search);
      if (terms) {
        // A name search reads the season's fundraisers once (at most 100) and pages the matches by position.
        const limit = pageOptions(args, 30).numItems, offset = offsetOf(args.cursor);
        const found = await searchFundraisersFor(ctx, actor, terms, offset, limit);
        return { items: found.page.map(item), nextCursor: found.hasMore ? `o:${offset + limit}` : null };
      }
      const result = await listFundraisersFor(ctx, actor, pageOptions(args, 30));
      return { items: result.page.map(item), nextCursor: result.isDone ? null : result.continueCursor };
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
        totals: { grossCents: totals.grossCents, studentCreditCents: totals.travelCreditCents, teamCents: totals.teamCents, teamMoneyCents: totals.teamMoneyCents, students: totals.memberCount },
        latestPosting: job ? { state: job.state, processed: job.processed, posted: job.committed, held: job.held, updatedAt: job.updatedAt } : null,
        canPost: workspace.capabilities.canPost,
        students: {
          // hideZero leaves out students with $0 raised; the totals above are the fundraiser's, not this page's.
          items: students.page.filter(row => args.hideZero !== true || row.grossCents > 0).map(row => ({ studentId: row.studentId, name: row.name, grossCents: row.grossCents, studentCreditCents: row.travelCreditCents, teamCents: row.teamCents, moneyUpdating: row.financialState !== "ready" })),
          nextCursor: students.isDone ? null : students.continueCursor,
        },
      };
    },
  },
  "fundraisers.teamLines": {
    run: async ({ ctx, actor, args, keyId }) => {
      const fundraiserId = fundraiserIdOf(args);
      // The app's own list of lines (names, history, who removed), plus which of them this same connection added.
      const result = await fundraiserTeamLinesFor(ctx, actor, fundraiserId);
      const mine = new Set((await ctx.db.query("fundraiserTeamLines").withIndex("by_fundraiserId", q => q.eq("fundraiserId", fundraiserId)).order("desc").take(100)).filter(row => row.viaAssistantKeyId === keyId).map(row => row._id));
      return {
        items: result.lines.map(line => ({
          lineId: line._id, label: line.label, amountCents: line.amountCents, note: line.note, reason: line.reason, addedAt: line.recordedAt, addedByName: line.recordedByName,
          addedThrough: line.assistantKeyName, addedThroughThisConnection: mine.has(line._id),
          removed: line.removedAt !== null, removedAt: line.removedAt, removedByName: line.removedByName, removeReason: line.removeReason, removedThrough: line.removedAssistantKeyName,
          canRemoveWithThisConnection: line.removedAt === null && mine.has(line._id),
        })),
        totalCents: result.totalCents,
      };
    },
  },
  "fundraisers.create": {
    preview: async (_ctx, _actor, args) => {
      const { studentBps, teamBps } = splitArgs(args);
      return {
        summary: `Can I add the ${quoted(args.name)} fundraiser? Students get ${percent(studentBps)} of what they raise as Fundraising credit, and the team keeps ${percent(teamBps)}.`,
        note: [], lines: [],
      };
    },
    // A new fundraiser depends only on its name being free this season; the app checks that again when it runs.
    fingerprint: async (ctx, args) => {
      const season = await activeSeason(ctx);
      const nameKey = String(args.name).trim().toLocaleLowerCase("en-US");
      const taken = await ctx.db.query("fundraisers").withIndex("by_seasonId_and_nameKey", q => q.eq("seasonId", season._id).eq("nameKey", nameKey)).first();
      return JSON.stringify([season._id, taken?._id ?? null]);
    },
    run: async (ctx, actor, args, meta) => {
      const { studentBps, teamBps } = splitArgs(args);
      return { fundraiserId: await createFundraiserFor(ctx, actor, { name: String(args.name), studentBps, teamBps, idempotencyKey: appRequestKey(args, meta) }) };
    },
  },
  "fundraisers.postTotals": {
    preview: async (ctx, _actor, args) => {
      const fundraiser = await fundraiserOrThrow(ctx, args);
      const rows = await previewRows(ctx, fundraiser, rowsOf(args));
      const changing = rows.filter(row => row.grossDeltaCents !== 0);
      if (!changing.length) throw nothingToChange(`Nothing to post: these totals already match what ${quoted(fundraiser.name)} shows for ${plural(rows.length, "student")}.`);
      const held = changing.filter(row => row.state === "hold");
      const posted = changing.filter(row => row.state !== "hold");
      const sum = (pick: (row: (typeof rows)[number]) => number) => posted.reduce((total, row) => total + pick(row), 0);
      const who = posted.length === 1 ? `${oneLine(posted[0].name)}'s total` : `totals for ${plural(posted.length, "student")}`;
      const credit = sum(row => row.travelDeltaCents), team = sum(row => row.teamDeltaCents);
      // "more" only makes sense when something was posted for this fundraiser before; a first posting is just the amounts.
      const postedBefore = rows.some(row => row.grossCents - row.grossDeltaCents > 0);
      const amount = (cents: number) => postedBefore || cents < 0 ? moreOrLess(cents) : dollars(cents);
      const summary = posted.length
        ? `Can I post ${quoted(fundraiser.name)} ${who}: ${amount(credit)} in Fundraising credit for students and ${amount(team)} for the team?`
        : `Can I post ${quoted(fundraiser.name)} totals for ${plural(held.length, "student")}? None of them can be added yet, so no money will change.`;
      // New Fundraising credit pays the student's open fees first (in fee order), so say how much goes there, from Balance due as Money shows it.
      const payment = new Map<Id<"students">, number | "maybe">();
      for (const row of posted) {
        if (row.travelDeltaCents <= 0) continue;
        const due = await balanceDue(ctx, row.studentId);
        const pays = due === null ? "maybe" as const : Math.min(due, row.travelDeltaCents);
        if (pays === "maybe" || pays > 0) payment.set(row.studentId, pays);
      }
      const paid = [...payment.values()].filter((pays): pays is number => pays !== "maybe");
      const maybe = payment.size - paid.length;
      const paidTotal = paid.reduce((total, pays) => total + pays, 0);
      const creditNote = [
        paid.length ? `Credit pays open fees first: ${dollars(paidTotal)} goes to ${paid.length === 1 ? "1 student's" : `${paid.length} students'`} fees right away.` : "",
        maybe ? `${paid.length ? "For" : "Credit pays open fees first. For"} ${plural(maybe, "student")} whose money is still updating, open fees may be paid first.` : "",
      ].filter(Boolean).join(" ");
      const reason = `Reason: ${String(args.reason).trim()}`;
      const heldNote = held.length ? [`${held.length === 1 ? `${oneLine(held[0].name)} is` : `${plural(held.length, "student")} are`} not added yet: their Fundraising credit was already spent or moved, so it can't be lowered. A Coach sorts that out on Money.`] : [];
      return {
        summary,
        // At most two lines: with a held student too, the credit sentence joins the reason line.
        note: heldNote.length && creditNote ? [...heldNote, `${creditNote} ${reason}`] : [...heldNote, ...(creditNote ? [creditNote] : []), reason],
        lines: changing.map(row => {
          const before = { raised: row.grossCents - row.grossDeltaCents, credit: row.travelCreditCents - row.travelDeltaCents };
          const pays = payment.get(row.studentId);
          const paysText = pays === undefined ? "" : pays === "maybe" ? "; open fees may be paid first" : `; pays ${dollars(pays)} of open fees`;
          return `${oneLine(row.name)}: raised ${dollars(before.raised)} → ${dollars(row.grossCents)}, Fundraising credit ${dollars(before.credit)} → ${dollars(row.travelCreditCents)}${paysText}${row.state === "hold" ? " (not added yet)" : ""}`;
        }),
      };
    },
    // The fundraiser's revision, state and split, and each student's posted-total revision and money revision.
    fingerprint: async (ctx, args) => {
      const fundraiser = await ctx.db.get(fundraiserIdOf(args));
      if (!fundraiser) return "missing";
      const rows = await previewRows(ctx, fundraiser, rowsOf(args));
      return JSON.stringify([fundraiser.revision, fundraiser.state, fundraiser.studentBps, fundraiser.teamBps, rows.map(row => [row.studentId, row.expectedRowRevision, row.expectedFinancialRevision, row.state])]);
    },
    run: async (ctx, actor, args, meta) => {
      const fundraiser = await fundraiserOrThrow(ctx, args);
      const rows = [];
      for (const row of await previewRows(ctx, fundraiser, rowsOf(args))) {
        if (row.expectedFinancialRevision === null) throw new ConvexError(`${oneLine(row.name)}: ${row.message ?? "This student's money records are still updating. Wait a moment, then review again."}`);
        rows.push({ studentId: row.studentId, grossCents: row.grossCents, expectedRowRevision: row.expectedRowRevision, expectedFinancialRevision: row.expectedFinancialRevision });
      }
      const postingId = await postFundraiserTotalsFor(ctx, actor, { fundraiserId: fundraiser._id, expectedRevision: fundraiser.revision, rows, reason: String(args.reason), idempotencyKey: appRequestKey(args, meta) });
      return { postingId, students: rows.length, note: "Posting runs in the background, one student at a time. Use fundraisers.get to see it finish before posting more students to this fundraiser." };
    },
  },
  "fundraisers.postTeamAmounts": {
    preview: async (ctx, _actor, args) => {
      const fundraiser = await fundraiserOrThrow(ctx, args);
      const lines = teamLinesOf(args);
      const duplicates = duplicateLines(fundraiser, await activeTeamLines(ctx, fundraiser._id), lines, args);
      const total = lines.reduce((sum, line) => sum + line.amountCents, 0);
      return {
        summary: `Can I add ${dollars(total)} of team money to the ${quoted(fundraiser.name)} fundraiser (${lines.map(line => `${quoted(line.label)} ${dollars(line.amountCents)}`).join(", ")})?`,
        note: ["No student’s money will change.", `Reason: ${String(args.reason).trim()}`],
        lines: lines.map((line, index) => `${quoted(line.label)}: ${dollars(line.amountCents)}${line.note ? ` (note: ${quoted(line.note)})` : ""}${duplicates[index] ? " (the same name and amount is already on this fundraiser)" : ""}`),
      };
    },
    // The fundraiser's revision and state and every team money line it holds now: a stale approval is refused.
    fingerprint: async (ctx, args) => {
      const fundraiser = await ctx.db.get(fundraiserIdOf(args));
      if (!fundraiser) return "missing";
      const existing = await activeTeamLines(ctx, fundraiser._id);
      return JSON.stringify([fundraiser.revision, fundraiser.state, fundraiser.teamOnlyCents ?? 0, existing.map(row => [row._id, row.removedAt ?? null])]);
    },
    run: async (ctx, actor, args, meta) => {
      const fundraiser = await fundraiserOrThrow(ctx, args);
      const lines = teamLinesOf(args); const key = appRequestKey(args, meta);
      const existing = await activeTeamLines(ctx, fundraiser._id);
      // Sent again with the same key, the app returns what it already recorded, so the duplicate check applies only to a first run.
      if (!existing.some(row => row.idempotencyKey === key)) duplicateLines(fundraiser, existing, lines, args);
      const ids = await addTeamAmountsFor(ctx, actor, { fundraiserId: fundraiser._id, expectedRevision: fundraiser.revision, lines, reason: String(args.reason), idempotencyKey: key });
      return { lines: ids.length, teamMoneyCents: lines.reduce((sum, line) => sum + line.amountCents, 0), note: "Team money counts in the fundraiser's Raised and Team share. No student's money changed." };
    },
  },
  "fundraisers.removeTeamAmount": {
    preview: async (ctx, _actor, args, meta) => {
      const { line, fundraiser } = await removableLine(ctx, args, meta);
      return {
        summary: `Can I remove the team money line ${quoted(line.label)} (${dollars(line.amountCents)}) from the ${quoted(fundraiser.name)} fundraiser?`,
        note: [`The fundraiser's Raised and Team share go down by ${dollars(line.amountCents)}. No student's money changes.`, `Reason: ${String(args.reason).trim()}`],
        lines: [],
      };
    },
    // The fundraiser's revision, state and total, and whether the line is still counted: a stale approval is refused.
    fingerprint: async (ctx, args) => {
      const line = await ctx.db.get(args.lineId as Id<"fundraiserTeamLines">);
      const fundraiser = line ? await ctx.db.get(line.fundraiserId) : null;
      return JSON.stringify(line && fundraiser ? [fundraiser.revision, fundraiser.state, fundraiser.teamOnlyCents ?? 0, line.removedAt ?? null] : null);
    },
    run: async (ctx, actor, args, meta) => {
      const { line } = await removableLine(ctx, args, meta);
      await removeTeamAmountFor(ctx, actor, { lineId: line._id, reason: String(args.reason) });
      return { removed: true, label: line.label, amountCents: line.amountCents, note: "The line stays in the fundraiser's history. No student's money changed." };
    },
  },
};
