import { chicagoDateString } from "../../shared/chicago-time";
import type { SheetKindDefinition } from "../lib/sheetKinds";
import type { SheetTab } from "../lib/sheetRows";
import { formatChicagoDay, formatChicagoTime } from "../lib/reminderSchedule";

/** One Parent in one spot: names only. `students` are the Parent's current students on this season's roster. */
export type VolunteerPerson = { parent: string; students: string[] };
/**
 * One live spot (a slot of a Volunteer list or of an event job). `source` is the event's name for an event job and null for a list.
 * `startsAt` and `endsAt` are null only when an event job's event no longer exists.
 */
export type VolunteerSpot = {
  jobTitle: string; source: string | null; place: string; kind: "week" | "day" | "time" | "event";
  startsAt: number | null; endsAt: number | null; allDay: boolean; filled: number; capacity: number;
  eventCanceled: boolean; volunteers: VolunteerPerson[];
};
/** `now` is when the data was read; it decides Past and Started. */
export type Data = { now: number; spots: readonly VolunteerSpot[] };

export const SPOT_STATUSES = ["Open", "Full", "Started", "Past", "Event canceled", "No date"] as const;
export type SpotStatus = (typeof SPOT_STATUSES)[number];

/**
 * Where a spot stands. An event that was canceled wins over everything. Then no date, Past (ended), Started (begun, so Parents can no
 * longer sign up or cancel, but not over yet: a Full spot that has started still says Full), Full, otherwise Open.
 */
export function spotStatus(spot: Pick<VolunteerSpot, "startsAt" | "endsAt" | "filled" | "capacity" | "eventCanceled">, now: number): SpotStatus {
  if (spot.eventCanceled) return "Event canceled";
  if (spot.startsAt === null || spot.endsAt === null) return "No date";
  if (spot.endsAt <= now) return "Past";
  if (spot.filled >= spot.capacity) return "Full";
  return spot.startsAt <= now ? "Started" : "Open";
}

/** "Mon, Jan 12, 2027" (America/Chicago). */
const dayText = (ms: number) => `${formatChicagoDay(ms)}, ${chicagoDateString(ms).slice(0, 4)}`;

/** "Week of Mon, Jan 12, 2027" for a week; otherwise the day. Blank when the spot has no date. */
export function spotDate(spot: Pick<VolunteerSpot, "kind" | "startsAt">): string {
  if (spot.startsAt === null) return "";
  return spot.kind === "week" ? `Week of ${dayText(spot.startsAt)}` : dayText(spot.startsAt);
}

/** "All day", "4:00 to 6:00 PM", "11:00 AM to 2:00 PM", or "4:00 PM to Tue, Jan 13, 11:00 AM" when it ends on another day. Blank without a date. */
export function spotTime(spot: Pick<VolunteerSpot, "startsAt" | "endsAt" | "allDay">): string {
  if (spot.allDay) return "All day";
  if (spot.startsAt === null || spot.endsAt === null) return "";
  const start = formatChicagoTime(spot.startsAt), end = formatChicagoTime(spot.endsAt);
  if (chicagoDateString(spot.startsAt) !== chicagoDateString(spot.endsAt)) return `${start} to ${formatChicagoDay(spot.endsAt)}, ${end}`;
  return `${start.slice(-2) === end.slice(-2) ? start.slice(0, -3) : start} to ${end}`;
}

const personText = (person: VolunteerPerson) => person.students.length ? `${person.parent} (${person.students.join(", ")})` : person.parent;
const byName = (a: string, b: string) => a.localeCompare(b, "en", { sensitivity: "base", numeric: true });
const byStart = (a: VolunteerSpot, b: VolunteerSpot) => (a.startsAt ?? Infinity) - (b.startsAt ?? Infinity) || byName(a.jobTitle, b.jobTitle);
const place = (spot: VolunteerSpot) => spot.place;
const where = (spot: VolunteerSpot) => spot.source ?? "Volunteer list";

export function volunteerTabs(data: Data): SheetTab[] {
  const spots = [...data.spots].sort(byStart);
  const families: { person: VolunteerPerson; spot: VolunteerSpot }[] = [];
  for (const spot of spots) for (const person of spot.volunteers) families.push({ person, spot });
  // Same Parent stays together; stable, so a Parent's own spots stay in date order.
  families.sort((a, b) => byName(a.person.parent, b.person.parent));
  return [
    {
      title: "Spots",
      rows: [
        ["Job", "Volunteer list or event", "Place", "Date", "Time", "Filled", "Needed", "Volunteers", "Status"],
        ...spots.map(spot => [
          spot.jobTitle, where(spot), place(spot), spotDate(spot), spotTime(spot), spot.filled, spot.capacity,
          spot.volunteers.map(personText).join("; "), spotStatus(spot, data.now),
        ]),
      ],
    },
    {
      title: "Families",
      rows: [
        ["Parent", "Students", "Job", "Volunteer list or event", "Place", "Date", "Time", "Status"],
        ...families.map(({ person, spot }) => [
          person.parent, person.students.join(", "), spot.jobTitle, where(spot), place(spot), spotDate(spot), spotTime(spot), spotStatus(spot, data.now),
        ]),
      ],
    },
  ];
}

/** Every live volunteer spot this season and who signed up, names only (General folder). */
export const definition: SheetKindDefinition<Data> = {
  kind: "volunteers", folder: "general", scope: "team", ready: true, label: "Volunteers",
  title: info => `Volunteers - ${info.seasonName}`,
  build: volunteerTabs,
};
