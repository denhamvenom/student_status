/**
 * Readable times for assistants (owner decision, December 8, 2026). Every result field that is a Unix-millisecond time gets a
 * sibling string in the team's time zone, next to the number: dueAt -> dueAtLocal "Tue, Dec 9, 2026, 6:00 PM CST".
 * Done once, in the shared result path (convex/lib/assistantRun.ts), never per operation.
 */

const TIME_ZONE = "America/Chicago";
/** Names that hold a time: dueAt, startsAt, createdAt, scheduledStart, showUntil, roomDeadline... */
const TIME_FIELD = /(?:At|Start|End|Until|Deadline)$/;
/** A plausible time in milliseconds: between 2000 and 2100, so a count or an amount named like a time is left alone. */
const EARLIEST_MS = Date.UTC(2000, 0, 1);
const LATEST_MS = Date.UTC(2100, 0, 1);

const formatter = new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
const NARROW_SPACES = new RegExp(`[${String.fromCharCode(0x202f)}${String.fromCharCode(0xa0)}]`, "g");

/** "Tue, Dec 9, 2026, 6:00 PM CST" (CDT in summer). Newer ICU puts a narrow no-break space before AM/PM; it becomes a plain space. */
export function chicagoLocal(ms: number): string {
  return formatter.format(new Date(ms)).replace(NARROW_SPACES, " ");
}

function isTime(key: string, value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= EARLIEST_MS && value <= LATEST_MS && TIME_FIELD.test(key);
}

/** A copy of a JSON-shaped result with a `<name>Local` string beside every time field. The number stays. */
export function withLocalTimes<T>(value: T): T {
  return walk(value, 0) as T;
}

function walk(value: unknown, depth: number): unknown {
  if (depth > 12 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(item => walk(item, depth + 1));
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(source)) {
    out[key] = walk(item, depth + 1);
    if (isTime(key, item) && !(`${key}Local` in source)) out[`${key}Local`] = chicagoLocal(item);
  }
  return out;
}
