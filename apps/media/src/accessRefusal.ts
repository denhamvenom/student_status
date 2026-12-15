import { ConvexError } from "convex/values";
import type { Me, StaffRole } from "./access";

/**
 * How the server says "this account cannot use Venom Media": a ConvexError whose data starts with one of these sentences.
 * They are the server's own words (convex/lib/access.ts and convex/lib/mediaAccess.ts) and are matched, never shown.
 * accessRefusal.test.ts fails if the server changes one of them.
 */
export const ACCESS_REFUSAL_MARKERS = [
  "Your account is waiting for approval or is inactive.",
  "You do not have access to this.",
  "This email sign-in works only for its",
  "This sign-in has no email address.",
] as const;

export function isAccessRefusal(error: unknown): boolean {
  return error instanceof ConvexError && typeof error.data === "string" && ACCESS_REFUSAL_MARKERS.some(marker => (error.data as string).startsWith(marker));
}

export type Member = { name: string; role: StaffRole };

/** What a signed-in person gets, as one explicit state. */
export type AccessState =
  | { status: "checking" }
  | { status: "noAccess" }
  | { status: "failed" }
  | { status: "ready"; member: Member };

/** Turns the answer of `api.media.access.me` (data, still loading, or an error) into the state the gate shows. */
export function accessState(answer: Me | Error | undefined): AccessState {
  if (answer === undefined) return { status: "checking" };
  if (answer instanceof Error) return isAccessRefusal(answer) ? { status: "noAccess" } : { status: "failed" };
  if (answer.role === "none") return { status: "noAccess" };
  return { status: "ready", member: { name: answer.name, role: answer.role } };
}
