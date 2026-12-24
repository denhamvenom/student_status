import type { FunctionReturnType } from "convex/server";
import type { api } from "../../../convex/_generated/api";
import { TEAM_TIME_ZONE } from "../../../shared/chicago-time";
import { myPosts as copy } from "./copy";
import { agoInWords } from "./mediaLibrary";

// The words under a post's title in My posts. Dates and times are Central, written as DESIGN.md 9.5 says.

export type MyPost = FunctionReturnType<typeof api.media.posts.listMine>["page"][number];

const WEEK_MS = 7 * 86_400_000;
const central = new Intl.DateTimeFormat("en-US", { timeZone: TEAM_TIME_ZONE, weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true });

/** "Thu, Oct 29" and "9:00 am", read piece by piece because the marks between them differ from one browser to the next. */
export function centralWords(at: number, now: number): { date: string; time: string } {
  const pieces = central.formatToParts(at);
  const piece = (type: Intl.DateTimeFormatPartTypes) => pieces.find(item => item.type === type)?.value ?? "";
  const thisYear = central.formatToParts(now).find(item => item.type === "year")?.value;
  const year = piece("year") === thisYear ? "" : `, ${piece("year")}`;
  return { date: `${piece("weekday")}, ${piece("month")} ${piece("day")}${year}`, time: `${piece("hour")}:${piece("minute")} ${piece("dayPeriod").toLowerCase()}` };
}

/** The event, then the planned date and time, or when the post was last changed. */
export function metaLine({ eventName, plannedAt, updatedAt }: Pick<MyPost, "eventName" | "plannedAt" | "updatedAt">, now: number): string {
  let when: string;
  if (plannedAt !== null) {
    const { date, time } = centralWords(plannedAt, now);
    when = `${date}, ${time}`;
  } else {
    when = copy.edited(now - updatedAt < WEEK_MS ? agoInWords(updatedAt, now) : centralWords(updatedAt, now).date);
  }
  return eventName ? `${eventName} · ${when}` : when;
}
