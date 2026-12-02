import { ConvexError } from "convex/values";
import type { Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { createChargeFor, setChargeDueAtFor } from "../finance";
import { recordPaymentFor } from "../paymentAdministration";
import { correctChargeFor, previewChargeCorrectionFor } from "../chargeAdmin";
import { financeRow } from "./financeRow";
import { appRequestKey, day, dollars, nameOf, plural, studentName, when, type Args } from "./assistantOpKit";
import type { AppUser } from "./access";
import type { RegistryPart } from "./assistantOperations";

/** Fees and payments (Money): Add a fee, Record payment, Correct fee and a fee's due date, through the app's own helpers. */

/** Owner decision (November 9, 2026): Record payment asks for confirmation at $1,000 or more over Balance due. */
const LARGE_OVERPAYMENT_CENTS = 100_000;
const METHOD_LABEL: Record<string, string> = { cash: "cash", check: "check", other: "other" };

/** Balance due as Money shows it; a student with no money records yet owes nothing. Null while their money is updating. */
async function balanceDue(ctx: QueryCtx, studentId: Id<"students">) {
  const row = await financeRow(ctx, studentId);
  return row.dueCents ?? (row.state === "uninitialized" ? 0 : null);
}
const dueText = (cents: number | null) => cents === null ? "Balance due is updating" : `Balance due now ${dollars(cents)}`;

async function chargeContext(ctx: QueryCtx, chargeId: Id<"charges">) {
  const charge = await ctx.db.get(chargeId);
  if (!charge) throw new ConvexError("This fee no longer exists. Reload to see the latest.");
  return { charge, name: await studentName(ctx, charge.studentId) };
}

async function correctionPreview(ctx: QueryCtx, actor: AppUser, args: Args) {
  const preview = await previewChargeCorrectionFor(ctx, actor, { chargeId: args.chargeId as Id<"charges">, targetEffectiveCents: args.newAmountCents as number, kind: args.kind as "adjustment" | "cancellation" });
  // The app's review step won't let these through, so neither does the assistant: refused now with the app's message.
  if (preview.state !== "ready") throw new ConvexError(preview.message ?? "This fee can't be changed right now. Reload to see the latest, then try again.");
  return preview;
}

export const FEES_OPERATIONS: RegistryPart<"fees.addCharge" | "fees.recordPayment" | "fees.correctCharge" | "fees.setDueDate"> = {
  "fees.addCharge": {
    preview: async (ctx, _actor, args) => {
      const event = args.eventId ? await ctx.db.get(args.eventId as Id<"events">) : null;
      const studentIds = args.studentIds as Id<"students">[];
      const lines = [];
      for (const studentId of studentIds) lines.push(`${await studentName(ctx, studentId)}: ${dueText(await balanceDue(ctx, studentId))}`);
      const details = [event ? ` for ${event.name} (${when(event.startsAt)})` : "", args.category === "extra" ? " as an extra" : "", typeof args.dueAt === "number" ? `, due ${day(args.dueAt)}` : ""].join("");
      return { summary: `Add the fee "${String(args.label).trim()}" of ${dollars(args.amountCents as number)} to ${plural(studentIds.length, "student")}${details}. Available funds pay it at once in fee order.`, lines };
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
    run: async (ctx, actor, args) => {
      const charges = [];
      for (const studentId of args.studentIds as Id<"students">[]) {
        const chargeId = await createChargeFor(ctx, actor, {
          studentId, label: String(args.label), amountCents: args.amountCents as number, idempotencyKey: `${appRequestKey(args)}:${studentId}`,
          ...(args.eventId ? { eventId: args.eventId as Id<"events"> } : {}), ...(args.category ? { category: args.category as "main" | "extra" } : {}), ...(typeof args.dueAt === "number" ? { dueAt: args.dueAt } : {}),
        });
        charges.push({ studentId, chargeId });
      }
      return { charges };
    },
  },
  "fees.recordPayment": {
    preview: async (ctx, _actor, args) => {
      const student = await ctx.db.get(args.studentId as Id<"students">);
      const name = nameOf(student);
      const amount = args.amountCents as number, due = await balanceDue(ctx, args.studentId as Id<"students">);
      const reference = String(args.reference).trim(), note = typeof args.note === "string" ? args.note.trim() : "";
      const over = due === null ? 0 : amount - due;
      return {
        summary: `Record a ${METHOD_LABEL[String(args.method)]} payment of ${dollars(amount)} for ${name}, received ${day(args.receivedAt as number)}. It pays their fees in fee order.`,
        lines: [
          ...(reference ? [`${args.method === "check" ? "Check number" : "Check or receipt number"}: ${reference}`] : []),
          ...(note ? [`Note: ${note}`] : []),
          dueText(due),
          ...(over >= LARGE_OVERPAYMENT_CENTS ? [`This leaves ${name} ${dollars(over)} over Balance due.`] : []),
        ],
      };
    },
    // The preview shows Balance due; this adds whether the student is still on the roster.
    fingerprint: async (ctx, args) => {
      const student = await ctx.db.get(args.studentId as Id<"students">);
      return JSON.stringify([student?.active ?? null, student?.seasonId ?? null]);
    },
    run: async (ctx, actor, args) => {
      const studentId = args.studentId as Id<"students">, amount = args.amountCents as number;
      const due = await balanceDue(ctx, studentId);
      if (due !== null && amount - due >= LARGE_OVERPAYMENT_CENTS && args.confirmLargeOverpayment !== true) {
        throw new ConvexError(`This payment would leave ${await studentName(ctx, studentId)} ${dollars(amount - due)} over Balance due. Check the amount; if it is right, send the request again with confirmLargeOverpayment: true.`);
      }
      const paymentId = await recordPaymentFor(ctx, actor, { studentId, amountCents: amount, method: args.method as "cash" | "check" | "other", reference: String(args.reference), occurredAt: args.receivedAt as number, note: typeof args.note === "string" ? args.note : "", idempotencyKey: appRequestKey(args) });
      return { paymentId };
    },
  },
  "fees.correctCharge": {
    preview: async (ctx, actor, args) => {
      const { charge, name } = await chargeContext(ctx, args.chargeId as Id<"charges">);
      const preview = await correctionPreview(ctx, actor, args);
      const verb = args.kind === "cancellation" ? "Cancel part of" : "Change";
      return {
        summary: `${verb} ${name}'s fee "${charge.label}": ${dollars(preview.amounts.effectiveCents)} → ${dollars(preview.targetEffectiveCents)}.`,
        lines: [
          `Paid so far: ${dollars(preview.amounts.appliedCents)}`,
          ...(preview.releaseRequiredCents > 0 ? [`${dollars(preview.releaseRequiredCents)} already paid goes back to ${name}'s account and pays their other fees in fee order.`] : []),
          `Still owed on this fee afterwards: ${dollars(preview.targetOutstandingCents)}`,
          `Reason: ${String(args.reason).trim()}`,
        ],
      };
    },
    fingerprint: async (ctx, args) => {
      const charge = await ctx.db.get(args.chargeId as Id<"charges">);
      const account = charge ? await ctx.db.query("financialAccounts").withIndex("by_studentId", q => q.eq("studentId", charge.studentId)).unique() : null;
      return JSON.stringify([charge?.revision ?? null, account?.state ?? null, account?.revision ?? null]);
    },
    run: async (ctx, actor, args) => {
      const preview = await correctionPreview(ctx, actor, args);
      if (preview.expectedFinancialRevision === null) throw new ConvexError("Money records or signups are still updating. Wait a moment, then review the correction again.");
      const result = await correctChargeFor(ctx, actor, {
        chargeId: preview.chargeId, kind: args.kind as "adjustment" | "cancellation", targetEffectiveCents: preview.targetEffectiveCents,
        expectedChargeRevision: preview.expectedChargeRevision, expectedFinancialRevision: preview.expectedFinancialRevision, reason: String(args.reason), idempotencyKey: appRequestKey(args),
      });
      return { correctionId: result.jobId, state: result.state };
    },
  },
  "fees.setDueDate": {
    preview: async (ctx, _actor, args) => {
      const { charge, name } = await chargeContext(ctx, args.chargeId as Id<"charges">);
      const before = charge.dueAt === undefined ? "the fee type's due date, if any" : day(charge.dueAt);
      const after = args.dueAt === null ? "the fee type's due date, if any" : day(args.dueAt as number);
      return { summary: `Change the due date of ${name}'s fee "${charge.label}": ${before} → ${after}.`, lines: [] };
    },
    // The preview shows the due date before and after; this adds whether the fee is still in this season.
    fingerprint: async (ctx, args) => {
      const charge = await ctx.db.get(args.chargeId as Id<"charges">);
      const student = charge ? await ctx.db.get(charge.studentId) : null;
      return JSON.stringify([student?.seasonId ?? null]);
    },
    run: async (ctx, actor, args) => {
      await setChargeDueAtFor(ctx, actor, { chargeId: args.chargeId as Id<"charges">, dueAt: args.dueAt as number | null });
      return { updated: true };
    },
  },
};
