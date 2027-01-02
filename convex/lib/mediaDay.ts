import { chicagoDateString } from "../../shared/chicago-time";
import type { Doc } from "../_generated/dataModel";

// Words and pictures that are right on one day only (Venom Media). Pure, so that the review page, the schedule and the publish run ask the same
// question. `live` is the event as it is now, null when it is gone; `postingAt` is when the post goes out.

const DAY_MS = 86_400_000;
type Snapshot = Doc<"postReviews">["snapshot"];
type KeptEvent = Pick<NonNullable<Snapshot["event"]>, "startsAt"> | null;
type LiveEvent = Pick<Doc<"events">, "startsAt" | "cancelled"> | null;
/** The copy kept when the post was sent. */
type KeptWords = { at: number; snapshot: Pick<Snapshot, "plannedAt" | "instagramText" | "facebookText"> & { event: KeptEvent } };

/** The words a filled field leaves behind that are right on one day only. */
const DAY_WORDS = /\b(?:today|tomorrow|in \d+ days?)\b/i;
/** Whole Central calendar days. */
const daysBetween = (from: number, to: number) => Math.round((Date.parse(chicagoDateString(to)) - Date.parse(chicagoDateString(from))) / DAY_MS);

/**
 * Whether "today", "tomorrow" and "in 9 days" in the kept texts are right for a post that goes out at `postingAt`, or there are none. The words were
 * filled for the planned day, or for the day of sending, and for the event as it was then.
 */
export function dayWordsRight({ at, snapshot: { plannedAt, event, instagramText, facebookText } }: KeptWords, live: LiveEvent, postingAt: number): boolean {
  if (![instagramText, facebookText].some(text => text !== null && DAY_WORDS.test(text))) return true;
  const filledFor = Math.max(plannedAt ?? at, at);
  if (!event) return daysBetween(filledFor, postingAt) === 0;
  // Words that count to an event that is canceled or deleted are wrong on any day.
  return live !== null && live.cancelled !== true && daysBetween(postingAt, live.startsAt) === daysBetween(filledFor, event.startsAt);
}

/** Whether a finished graphic's day count is right: it is for one Central day (`countsFrom`) and for the event's day of then. True for a file that counts nothing. */
export function graphicDayRight(countsFrom: string | undefined, event: KeptEvent, live: LiveEvent, postingAt: number): boolean {
  if (countsFrom === undefined) return true;
  const eventMoved = event !== null && (live === null || live.cancelled === true || chicagoDateString(live.startsAt) !== chicagoDateString(event.startsAt));
  return countsFrom === chicagoDateString(postingAt) && !eventMoved;
}
