export type CalendarOccurrence = {
  sourceKey: string; title: string; allDay: boolean; scheduledStart?: number; scheduledEnd?: number;
  allDayStartDate?: string; allDayEndDate?: string; recurringEventId?: string;
  originalStartTime?: string; providerVersion?: string; providerUpdatedAt?: number;
  cancelled: boolean; observedAt: number; generation: number;
};

type DateField = { date?: unknown; dateTime?: unknown } | undefined;
type GoogleEvent = Record<string, unknown>;

function dateField(value: unknown): DateField {
  return value && typeof value === "object" && !Array.isArray(value) ? value as DateField : undefined;
}

/** The longest entry id VenomTime stores (timeclock.applyCalendarOccurrence). */
const MAX_SOURCE_KEY = 512;

/** Entries outside 2000 to 2100 are typing mistakes, and Chicago time can't be worked out for some of them. */
const FIRST_DATE = "2000-01-01", END_DATE = "2101-01-01";
const FIRST_MS = Date.parse(FIRST_DATE), END_MS = Date.parse(END_DATE);

/** Whether a Google entry has a start or end outside 2000 to 2100. */
export function outsideCalendarYears(event: unknown): boolean {
  const { start, end } = (event ?? {}) as GoogleEvent;
  return [dateField(start), dateField(end)].some(field => {
    if (typeof field?.date === "string") return field.date < FIRST_DATE || field.date > END_DATE;
    const at = typeof field?.dateTime === "string" ? Date.parse(field.dateTime) : NaN;
    return at < FIRST_MS || at > END_MS;
  });
}

/**
 * One Google entry as VenomTime stores it, or null when it can't be read: no usable id, a blank title, or no valid start and
 * end between 2000 and 2100. A canceled entry needs only its id. Google all-day end dates are exclusive; preserve their date form for Chicago UI.
 */
export function normalizeCalendarEvent(event: GoogleEvent, observedAt: number, generation: number): CalendarOccurrence | null {
  if (typeof event.id !== "string" || !event.id || event.id.length > MAX_SOURCE_KEY) return null;
  const start = dateField(event.start);
  const end = dateField(event.end);
  const cancelled = event.status === "cancelled";
  const allDay = typeof start?.date === "string";
  const blankTitle = typeof event.summary === "string" && !event.summary.trim();
  if (blankTitle && !cancelled) return null;
  const out: CalendarOccurrence = {
    sourceKey: event.id, title: typeof event.summary === "string" && !blankTitle ? event.summary : "Untitled event",
    allDay, cancelled, observedAt, generation,
  };
  if (typeof event.etag === "string") out.providerVersion = event.etag;
  if (typeof event.updated === "string") {
    const updated = Date.parse(event.updated);
    if (Number.isFinite(updated)) out.providerUpdatedAt = updated;
  }
  if (typeof event.recurringEventId === "string") out.recurringEventId = event.recurringEventId;
  const original = dateField(event.originalStartTime);
  if (typeof original?.dateTime === "string") out.originalStartTime = original.dateTime;
  else if (typeof original?.date === "string") out.originalStartTime = original.date;
  if (outsideCalendarYears(event)) {
    if (!cancelled) return null;
  } else if (allDay && typeof start?.date === "string" && typeof end?.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(start.date) && /^\d{4}-\d{2}-\d{2}$/.test(end.date) && end.date > start.date) {
    out.allDayStartDate = start.date;
    out.allDayEndDate = end.date;
  } else if (typeof start?.dateTime === "string" && typeof end?.dateTime === "string") {
    const a = Date.parse(start.dateTime); const b = Date.parse(end.dateTime);
    if (Number.isFinite(a) && Number.isFinite(b) && b > a) {
      out.scheduledStart = a; out.scheduledEnd = b;
    }
  }
  if (!cancelled && !(out.allDayStartDate && out.allDayEndDate) && !(out.scheduledStart && out.scheduledEnd)) return null;
  return out;
}
