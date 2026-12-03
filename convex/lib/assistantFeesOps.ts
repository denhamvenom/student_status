import { ConvexError } from "convex/values";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { createChargeFor, setChargeDueAtFor } from "../finance";
import { recordPaymentFor } from "../paymentAdministration";
import { correctChargeFor, previewChargeCorrectionFor } from "../chargeAdmin";
import { overpaymentCents, overpaymentConfirmCents } from "../../src/lib/charge-money";
import { financeRow } from "./financeRow";
import { appRequestKey, day, dollars, nothingToChange, plural, quoted, studentName, studentsOrName, when, type Args, type RunMeta } from "./assistantOpKit";
import type { AppUser } from "./access";
import type { RegistryPart } from "./assistantOperations";

/** Fees and payments (Money): Add a fee, Record payment, Correct fee and a fee's due date, through the app's own helpers. */

type Method = "cash" | "check" | "other";
type PaymentRow = { studentId: Id<"students">; amountCents: number; method: Method; reference: string; receivedAt: number; note?: string; confirmLargeOverpayment?: boolean };
type BatchRow = PaymentRow & { rowKey: string };
const METHOD_WORD: Record<Method, string> = { cash: "cash", check: "check", other: "other" };

/** Balance due as Money shows it; a student with no money records yet owes nothing. Null while their money is updating. */
export async function balanceDue(ctx: QueryCtx, studentId: Id<"students">) {
  const row = await financeRow(ctx, studentId);
  return row.dueCents ?? (row.state === "uninitialized" ? 0 : null);
}
const dueText = (cents: number | null) => cents === null ? "Balance due is updating" : `Balance due now ${dollars(cents)}`;
/** Balance due before → after a payment (never below $0, as the app computes it); "updating" while the money records are. */
const dueAfterText = (cents: number | null, paidCents: number) => cents === null ? "Balance due updating" : `Balance due ${dollars(cents)} → ${dollars(Math.max(0, cents - paidCents))}`;
const referenceText = (row: PaymentRow) => row.reference.trim() ? ` (${row.method === "check" ? "check" : "receipt"} ${quoted(row.reference)})` : "";

/**
 * The Record payment form's rule (src/lib/charge-money.ts, owner decision November 9, 2026): a payment that leaves the
 * student overpaymentConfirmCents or more over Balance due needs confirming. A Balance due still updating counts as $0, as on the form.
 */
async function requireOverpaymentConfirmed(ctx: QueryCtx, row: PaymentRow) {
  const over = overpaymentCents(row.amountCents, await balanceDue(ctx, row.studentId));
  if (over !== null && row.confirmLargeOverpayment !== true) {
    throw new ConvexError(`This payment would leave ${await studentName(ctx, row.studentId)} ${dollars(over)} over Balance due. Check the amount; if it is right, send it again with confirmLargeOverpayment: true.`);
  }
}

async function recordOne(ctx: MutationCtx, actor: AppUser, row: PaymentRow, idempotencyKey: string) {
  await requireOverpaymentConfirmed(ctx, row);
  return await recordPaymentFor(ctx, actor, { studentId: row.studentId, amountCents: row.amountCents, method: row.method, reference: row.reference, occurredAt: row.receivedAt, note: row.note ?? "", idempotencyKey });
}

const singlePayment = (args: Args): PaymentRow => ({ studentId: args.studentId as Id<"students">, amountCents: args.amountCents as number, method: args.method as Method, reference: String(args.reference), receivedAt: args.receivedAt as number, ...(typeof args.note === "string" ? { note: args.note } : {}), ...(args.confirmLargeOverpayment === true ? { confirmLargeOverpayment: true } : {}) });
const batchRowKey = (args: Args, meta: RunMeta, row: BatchRow) => `${appRequestKey(args, meta)}:${row.rowKey}`;

async function chargeContext(ctx: QueryCtx, chargeId: Id<"charges">) {
  const charge = await ctx.db.get(chargeId);
  if (!charge) throw new ConvexError("This fee no longer exists. Reload to see the latest.");
  return { charge, name: await studentName(ctx, charge.studentId) };
}

async function correctionPreview(ctx: QueryCtx, actor: AppUser, args: Args) {
  const preview = await previewChargeCorrectionFor(ctx, actor, { chargeId: args.chargeId as Id<"charges">, targetEffectiveCents: args.newAmountCents as number, kind: args.kind as "adjustment" | "cancellation" });
  if (preview.amounts.effectiveCents === preview.targetEffectiveCents) throw nothingToChange(`Nothing to change: the fee is already ${dollars(preview.targetEffectiveCents)}.`);
  // The app's review step won't let these through, so neither does the assistant: refused now with the app's message.
  if (preview.state !== "ready") throw new ConvexError(preview.message ?? "This fee can't be changed right now. Reload to see the latest, then try again.");
  return preview;
}

export const FEES_OPERATIONS: RegistryPart<"fees.addCharge" | "fees.recordPayment" | "fees.recordPayments" | "fees.correctCharge" | "fees.setDueDate"> = {
  "fees.addCharge": {
    preview: async (ctx, _actor, args) => {
      const event = args.eventId ? await ctx.db.get(args.eventId as Id<"events">) : null;
      const studentIds = args.studentIds as Id<"students">[];
      const names: string[] = [], lines: string[] = [];
      for (const studentId of studentIds) {
        const name = await studentName(ctx, studentId);
        names.push(name);
        lines.push(`${name}: ${dueText(await balanceDue(ctx, studentId))}`);
      }
      const details = [event ? ` for ${quoted(event.name)} (${when(event.startsAt)})` : "", args.category === "extra" ? " as an extra" : "", typeof args.dueAt === "number" ? `, due ${day(args.dueAt)}` : ""].join("");
      return {
        summary: `Can I add a ${dollars(args.amountCents as number)} ${quoted(args.label)} fee to ${studentsOrName(names)}${details}?`,
        note: [`Each student's available funds pay it at once in fee order, and Parents are notified.${studentIds.length > 1 ? ` Total added: ${dollars((args.amountCents as number) * studentIds.length)}.` : ""}`],
        lines,
      };
    },
    // Whether each student is still on the roster and (for an event fee) still signed up.
    fingerprint: async (ctx, args) => {
      const eventId = args.eventId as Id<"events"> | undefined;
      const rows = [];
      for (const studentId of args.studentIds as Id<"students">[]) {
        const student = await ctx.db.get(studentId);
        const participant = eventId ? await ctx.db.query("participants").withIndex("by_eventId_and_studentId", q => q.eq("eventId", eventId).eq("studentId", studentId)).unique() : null;
        rows.push([student?.active ?? null, student?.seasonId ?? null, participant?.status ?? null]);
      }
      return JSON.stringify(rows);
    },
    run: async (ctx, actor, args, meta) => {
      const charges = [];
      for (const studentId of args.studentIds as Id<"students">[]) {
        const chargeId = await createChargeFor(ctx, actor, {
          studentId, label: String(args.label), amountCents: args.amountCents as number, idempotencyKey: `${appRequestKey(args, meta)}:${studentId}`,
          ...(args.eventId ? { eventId: args.eventId as Id<"events"> } : {}), ...(args.category ? { category: args.category as "main" | "extra" } : {}), ...(typeof args.dueAt === "number" ? { dueAt: args.dueAt } : {}),
        });
        charges.push({ studentId, chargeId });
      }
      return { charges };
    },
  },
  "fees.recordPayment": {
    preview: async (ctx, _actor, args) => {
      const row = singlePayment(args);
      const name = await studentName(ctx, row.studentId);
      const due = await balanceDue(ctx, row.studentId);
      const over = overpaymentCents(row.amountCents, due);
      const note = row.note?.trim() ?? "";
      return {
        summary: `Can I record ${name}'s ${dollars(row.amountCents)} ${METHOD_WORD[row.method]} payment${referenceText(row)}, received ${day(row.receivedAt)}?`,
        note: [
          ...(over !== null ? [`This leaves ${name} ${dollars(over)} over Balance due.`] : []),
          ...(note ? [`Note: ${note}`] : []),
        ],
        lines: [dueAfterText(due, row.amountCents), "It pays their fees in fee order."],
      };
    },
    // The preview shows Balance due; this adds whether the student is still on the roster.
    fingerprint: async (ctx, args) => {
      const student = await ctx.db.get(args.studentId as Id<"students">);
      return JSON.stringify([student?.active ?? null, student?.seasonId ?? null]);
    },
    run: async (ctx, actor, args, meta) => ({ paymentId: await recordOne(ctx, actor, singlePayment(args), appRequestKey(args, meta)) }),
  },
  "fees.recordPayments": {
    preview: async (ctx, _actor, args) => {
      const rows = args.payments as BatchRow[];
      const methods = new Set(rows.map(row => row.method));
      const total = rows.reduce((sum, row) => sum + row.amountCents, 0);
      const lines = [];
      let over = 0;
      for (const row of rows) {
        const name = await studentName(ctx, row.studentId);
        const due = await balanceDue(ctx, row.studentId);
        if (overpaymentCents(row.amountCents, due) !== null) over++;
        lines.push(`${name}: ${dollars(row.amountCents)} ${METHOD_WORD[row.method]}${referenceText(row)}, received ${day(row.receivedAt)}. ${dueAfterText(due, row.amountCents)}${row.note?.trim() ? `. Note: ${row.note.trim()}` : ""}`);
      }
      const kind = methods.size === 1 ? `${METHOD_WORD[rows[0].method]} ` : "";
      return {
        summary: `Can I record ${plural(rows.length, `${kind}payment`)} totaling ${dollars(total)}?`,
        note: [
          `For ${plural(new Set(rows.map(row => row.studentId)).size, "student")}. Each payment pays that student's fees in fee order, and Parents are notified.`,
          ...(over ? [`${over === 1 ? "1 payment leaves its student" : `${over} payments leave their students`} ${dollars(overpaymentConfirmCents)} or more over Balance due.`] : []),
        ],
        lines,
      };
    },
    fingerprint: async (ctx, args) => {
      const states = [];
      for (const row of args.payments as BatchRow[]) {
        const student = await ctx.db.get(row.studentId);
        states.push([student?.active ?? null, student?.seasonId ?? null]);
      }
      return JSON.stringify(states);
    },
    run: async (ctx, actor, args, meta) => {
      const recorded = [];
      for (const row of args.payments as BatchRow[]) {
        try {
          recorded.push({ rowKey: row.rowKey, paymentId: await recordOne(ctx, actor, row, batchRowKey(args, meta, row)) });
        } catch (error) {
          // One refusal stops the whole request (nothing is saved); say which row it was about.
          if (error instanceof ConvexError && typeof error.data === "string") throw new ConvexError(`${await studentName(ctx, row.studentId)} (${row.rowKey}): ${error.data}`);
          throw error;
        }
      }
      return { recorded };
    },
  },
  "fees.correctCharge": {
    preview: async (ctx, actor, args) => {
      const { charge, name } = await chargeContext(ctx, args.chargeId as Id<"charges">);
      const preview = await correctionPreview(ctx, actor, args);
      const verb = preview.targetEffectiveCents < preview.amounts.effectiveCents ? "lower" : "change";
      return {
        summary: `Can I ${verb} ${name}'s ${quoted(charge.label)} fee from ${dollars(preview.amounts.effectiveCents)} to ${dollars(preview.targetEffectiveCents)}?`,
        note: [
          ...(preview.releaseRequiredCents > 0 ? [`${dollars(preview.releaseRequiredCents)} already paid goes back to ${name}'s account and pays their other fees.`] : []),
          `Reason: ${String(args.reason).trim()}`,
        ],
        lines: [`Paid so far: ${dollars(preview.amounts.appliedCents)}`, `Still owed on this fee afterwards: ${dollars(preview.targetOutstandingCents)}`],
      };
    },
    fingerprint: async (ctx, args) => {
      const charge = await ctx.db.get(args.chargeId as Id<"charges">);
      const account = charge ? await ctx.db.query("financialAccounts").withIndex("by_studentId", q => q.eq("studentId", charge.studentId)).unique() : null;
      return JSON.stringify([charge?.revision ?? null, account?.state ?? null, account?.revision ?? null]);
    },
    run: async (ctx, actor, args, meta) => {
      const preview = await correctionPreview(ctx, actor, args);
      if (preview.expectedFinancialRevision === null) throw new ConvexError("Money records or signups are still updating. Wait a moment, then review the correction again.");
      const result = await correctChargeFor(ctx, actor, {
        chargeId: preview.chargeId, kind: args.kind as "adjustment" | "cancellation", targetEffectiveCents: preview.targetEffectiveCents,
        expectedChargeRevision: preview.expectedChargeRevision, expectedFinancialRevision: preview.expectedFinancialRevision, reason: String(args.reason), idempotencyKey: appRequestKey(args, meta),
      });
      return { correctionId: result.jobId, state: result.state };
    },
  },
  "fees.setDueDate": {
    preview: async (ctx, _actor, args) => {
      const { charge, name } = await chargeContext(ctx, args.chargeId as Id<"charges">);
      const next = args.dueAt === null ? undefined : args.dueAt as number;
      if (charge.dueAt === next) throw nothingToChange(`Nothing to change: ${name}'s ${quoted(charge.label)} fee already has that due date.`);
      const before = charge.dueAt === undefined ? "the fee type's due date, if any" : day(charge.dueAt);
      const after = next === undefined ? "the fee type's due date, if any" : day(next);
      return { summary: `Can I change the due date of ${name}'s ${quoted(charge.label)} fee from ${before} to ${after}?`, note: [], lines: [] };
    },
    // The preview shows the due date before and after; this adds whether the fee is still in this season.
    fingerprint: async (ctx, args) => {
      const charge = await ctx.db.get(args.chargeId as Id<"charges">);
      const student = charge ? await ctx.db.get(charge.studentId) : null;
      return JSON.stringify([student?.seasonId ?? null, charge?.dueAt ?? null]);
    },
    run: async (ctx, actor, args) => {
      await setChargeDueAtFor(ctx, actor, { chargeId: args.chargeId as Id<"charges">, dueAt: args.dueAt as number | null });
      return { updated: true };
    },
  },
};
