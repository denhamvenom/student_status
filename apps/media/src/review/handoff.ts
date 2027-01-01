import type { Id } from "../../../../convex/_generated/dataModel";
import type { ToastTone } from "../Toasts";

// The words and Undo of a decision made on Review post, carried to the screen that opens next.

export type Undoable = { reviewIds: Id<"postReviews">[]; sentAt: number; picked: Array<[Id<"posts">, number]> };
export type Notice = { text: string; tone: ToastTone; undo?: Undoable };

let pending: Notice | null = null;

export function leaveNotice(notice: Notice): void { pending = notice; }

/** The notice left behind, once. */
export function takeNotice(): Notice | null {
  const notice = pending;
  pending = null;
  return notice;
}
