import { chicagoDateString, TEAM_TIME_ZONE } from "../../shared/chicago-time";
import { hasVisibleText, splitCaption, splitGraphicText, visibleText, type GraphicField, type TextPart } from "./mediaFields";

// What the fields in a caption or on a graphic become (Venom Media M6). Pure, so the preview on screen and the text the server freezes at send
// come from the same code. Dates and times are Central, written as DESIGN.md 9.5 says. The time is always passed in.

const TEAM_NUMBER = "8044";
const DAY_MS = 86_400_000;

export type FillSource = {
  /** An all-day event starts at Central midnight of its first day; that midnight is not a time to show. */
  event: { name: string; startsAt: number; destination: string; locationType: "inPerson" | "virtual"; allDay: boolean } | null;
  /** The name of the directory entry chosen as the sponsor. Never typed text. */
  sponsorName: string | null;
  plannedAt: number | null;
  now: number;
};
/** The words for each field that has any. A field that is not here is missing. */
export type FieldValues = Partial<Record<GraphicField, string>>;

const dateParts = new Intl.DateTimeFormat("en-US", { timeZone: TEAM_TIME_ZONE, weekday: "short", month: "short", day: "numeric", year: "numeric" });
const timeParts = new Intl.DateTimeFormat("en-US", { timeZone: TEAM_TIME_ZONE, hour: "numeric", minute: "2-digit", hour12: true });
/** Read piece by piece, because the spaces and marks between them differ from one browser to the next. */
function piecesOf(format: Intl.DateTimeFormat, at: number): (type: Intl.DateTimeFormatPartTypes) => string {
  const pieces = format.formatToParts(at);
  return type => pieces.find(piece => piece.type === type)?.value ?? "";
}
/** "Thu, Oct 29", with the year when it is not the year of `reference`. */
function dateText(at: number, reference: number): string {
  const piece = piecesOf(dateParts, at);
  const year = piece("year") === piecesOf(dateParts, reference)("year") ? "" : `, ${piece("year")}`;
  return `${piece("weekday")}, ${piece("month")} ${piece("day")}${year}`;
}
/** "9:00 am" */
function timeText(at: number): string {
  const piece = piecesOf(timeParts, at);
  return `${piece("hour")}:${piece("minute")} ${piece("dayPeriod").toLowerCase()}`;
}
/** Whole Central calendar days, so a day of 23 or 25 hours is still one day. */
const calendarDays = (from: number, to: number) => Math.round((Date.parse(chicagoDateString(to)) - Date.parse(chicagoDateString(from))) / DAY_MS);

/**
 * `student.name` and `student.subteam` are never here: the author types those words, and they replace the field in the caption.
 * Days are counted from the planned time, or from now when there is none or it has passed: a post never goes out in the past.
 */
export function fieldValues({ event, sponsorName, plannedAt, now }: FillSource): FieldValues {
  const values: FieldValues = { "team.number": TEAM_NUMBER };
  // A name from elsewhere is one clean line, so it cannot bring a new line or a hidden character into a post.
  const set = (field: GraphicField, text: string) => { const clean = visibleText(text); if (hasVisibleText(clean)) values[field] = clean; };
  if (sponsorName !== null) set("sponsor.name", sponsorName);
  if (event) {
    const from = Math.max(plannedAt ?? now, now);
    set("event.name", event.name);
    set("event.date", dateText(event.startsAt, from));
    if (!event.allDay) set("event.time", timeText(event.startsAt));
    set("event.location", event.locationType === "virtual" ? "Online" : event.destination);
    const days = calendarDays(from, event.startsAt);
    // An all-day event is still "today" all through its first day.
    if (event.allDay ? days >= 0 : event.startsAt > from) {
      set("event.when", days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`);
      set("event.days", String(days).padStart(2, "0")); // two digits, as on the countdown graphic
    }
  }
  return values;
}

/** Whether what comes next opens the text, a line or a sentence. Quotes, dashes and emoji on the way do not count. */
function opensSentence(before: string): boolean {
  const line = before.slice(before.lastIndexOf("\n") + 1);
  let end = line.length;
  while (end > 0 && !/[\p{L}\p{N}]/u.test(line[end - 1])) end--;
  return end === 0 || /[.!?…]["'”’)\]]*\s/.test(line.slice(end));
}

export type Filled<Field extends GraphicField = GraphicField> = { text: string; missing: Field[] };

/** Each field is replaced once: words that happen to look like a field are left as words. A missing field leaves nothing behind and is named once. */
function fill<Field extends GraphicField>(parts: readonly TextPart<Field>[], values: FieldValues): Filled<Field> {
  let text = "";
  const missing: Field[] = [];
  for (const part of parts) {
    if (part.kind === "text") { text += part.text; continue; }
    const value = values[part.field];
    if (value === undefined) { if (!missing.includes(part.field)) missing.push(part.field); continue; }
    text += part.field === "event.when" && opensSentence(text) ? value[0].toUpperCase() + value.slice(1) : value;
  }
  return { text, missing };
}

export const fillCaption = (text: string, values: FieldValues) => fill(splitCaption(text), values);
export const fillGraphicText = (text: string, values: FieldValues) => fill(splitGraphicText(text), values);
