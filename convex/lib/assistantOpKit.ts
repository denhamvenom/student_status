import { ConvexError } from "convex/values";
import type { PaginationOptions, PaginationResult } from "convex/server";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { AssistantErrorCode, AssistantPreview, AssistantScopes } from "../../shared/assistant-keys";
import type { AppUser } from "./access";
import { env } from "../_generated/server";
import { chargeCurrency } from "../../src/lib/charge-money";

/**
 * Shared pieces for assistant operations (convex/lib/assistantOperations.ts and the assistant*Ops.ts groups it combines).
 * Text here is shown to a Coach on the approval card, so it uses the app's own words.
 */

/** An error the HTTP layer turns into `{ error: { code, message, nextStep } }`. */
export function assistantError(code: AssistantErrorCode, message: string, nextStep: string, retryAfterMs?: number): ConvexError<{ code: AssistantErrorCode; message: string; nextStep: string; retryAfterMs?: number }> {
  return new ConvexError({ code, message, nextStep, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) });
}

export type Args = Record<string, unknown>;
/** `keyId` is the key or connection making the read, for the few reads that depend on which one it is (its own requests, the team money it added). */
export type ReadContext = { ctx: QueryCtx; actor: AppUser; args: Args; scopes: AssistantScopes; now: number; keyId: Id<"assistantKeys"> };
export type ReadOperation = { run: (input: ReadContext) => Promise<unknown> };

/**
 * A change an assistant key may ask for. To add one:
 *   1. Describe it in ASSISTANT_OPERATIONS (shared/assistant-keys.ts): category, "write", label, args.
 *   2. Give it a registry entry. `run` calls the same exported helper the app's own mutation calls, with the key's
 *      Coach as the actor (export a `somethingFor(ctx, actor, args)` from the module), so the app's permission checks
 *      and business rules apply unchanged. Never re-implement them here.
 *   3. `preview` builds, from the current records, the one sentence the Coach approves and one line per affected item.
 *      Read names, amounts and current values from the database; quote assistant-sent text only as content (a message).
 *   4. `fingerprint` captures every record the change depends on that the preview doesn't show (revisions, statuses).
 * At approval both are rebuilt; if either differs from what the Coach saw, nothing runs and the Coach is told why.
 * Before a request is stored (or previewed), `run` is also tried once and rolled back, so a change the app would refuse
 * is refused to the assistant right away with the app's own message (see trialWrite in convex/assistantKeys.ts).
 */
export type RunMeta = { keyId: Id<"assistantKeys"> };
export type WriteOperation = {
  /** `meta` says which key is asking, for a preview that must refuse what only that key may do (the same checks as `run`). */
  preview: (ctx: QueryCtx, actor: AppUser, args: Args, meta: RunMeta) => Promise<AssistantPreview>;
  fingerprint: (ctx: QueryCtx, args: Args) => Promise<string>;
  run: (ctx: MutationCtx, actor: AppUser, args: Args, meta: RunMeta) => Promise<unknown>;
};

/**
 * The server switch for assistant keys (owner decision, December 2, 2026). Off unless ASSISTANT_KEYS_ENABLED is "true",
 * so a deployment without the setting refuses every key, key creation and approval. Read through `env` (declared in
 * convex/convex.config.ts); the cast lets this build before the generated types list the new setting.
 */
export function assistantKeysEnabled() {
  return (env as Readonly<Record<string, string | undefined>>).ASSISTANT_KEYS_ENABLED === "true";
}
export const ASSISTANT_KEYS_OFF = "Assistant keys are turned off on this Venom Status deployment.";

export function pageOptions(args: Args, max = 50): PaginationOptions {
  const limit = typeof args.limit === "number" ? Math.min(args.limit, max) : 25;
  return { numItems: limit, cursor: typeof args.cursor === "string" ? args.cursor : null };
}
export function page<T, U>(result: Pick<PaginationResult<T>, "page" | "isDone" | "continueCursor">, map: (item: T) => U) {
  return { items: result.page.map(map), nextCursor: result.isDone ? null : result.continueCursor };
}

/**
 * Invisible characters that could reorder or disguise a question on screen: bidirectional controls and zero-width characters.
 * The zero-width joiner stays only where it joins two emoji into one (a family, a flag, a job).
 */
const UNSEEN = /[\u061C\u180E\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF]|(?<!\p{Extended_Pictographic}|\p{Emoji_Modifier}|\uFE0F)\u200D|\u200D(?!\p{Extended_Pictographic})/gu;
/**
 * Text the assistant typed (a fee label, an event or fundraiser name, an old or new value) as it appears in a question:
 * on one line, in curly quotes, with any quote marks inside it replaced so it can never close its own quotes.
 * Every operation's question uses this for typed text; student names come from the app's records and stay unquoted.
 */
export function quoted(text: unknown) {
  return `“${oneLine(String(text ?? "")).replace(/["“”„‟″‶❝❞〝-〟＂«»]/g, "'")}”`;
}
/** A record's text on one line (no line breaks or invisible controls), for names the app shows unquoted. */
export const oneLine = (text: string) => text.replace(UNSEEN, "").replace(/\s+/g, " ").trim();

/** The name the app shows a Coach for a student (the roster's own rule), on one line. */
export function nameOf(student: Doc<"students"> | null) {
  return student ? oneLine(student.legalName || student.preferredName || "") || "Unnamed student" : "A student who is no longer on the roster";
}
export async function studentName(ctx: QueryCtx, studentId: Id<"students">) {
  return nameOf(await ctx.db.get(studentId));
}

export const when = (time: number) => new Date(time).toLocaleString("en-US", { timeZone: "America/Chicago", dateStyle: "medium", timeStyle: "short" });
export const day = (time: number) => new Date(time).toLocaleDateString("en-US", { timeZone: "America/Chicago", dateStyle: "medium" });
export function plural(count: number, one: string, many = `${one}s`) { return `${count} ${count === 1 ? one : many}`; }
/** Money as the app shows it ($1,234.56), with the app's own formatter. */
export const dollars = (cents: number) => chargeCurrency(cents);
/** "$5.00 more", "$5.00 less" or "no change", for a change in money. */
export const moreOrLess = (cents: number) => cents === 0 ? "no change" : `${dollars(Math.abs(cents))} ${cents > 0 ? "more" : "less"}`;
/** A student count, or the student's name when there is only one. */
export const studentsOrName = (names: string[]) => names.length === 1 ? names[0] : plural(names.length, "student");
/** Basis points as a percent: 6000 → 60%, 3333 → 33.33%. */
export const percent = (bps: number) => `${(bps / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;

/**
 * The app's retry key for a change an assistant made: kept apart from keys the app's own forms make, and from other
 * assistant keys' requests (the key id is part of it).
 */
export const appRequestKey = (args: Args, meta: RunMeta) => `assistant:${meta.keyId}:${String(args.requestKey)}`;

/** A request that would change nothing is refused before it reaches the Coach. */
export function nothingToChange(message: string) {
  return assistantError("rejected", message, "Nothing was changed and nothing was sent to the Coach.");
}
