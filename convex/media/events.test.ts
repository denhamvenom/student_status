/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mediaFixture, type Who } from "../../testMediaFixture";

const modules = import.meta.glob("/convex/**/*.ts");
const NOW = Date.parse("2027-01-01T18:00:00Z"), DAY = 86_400_000;
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

type Listed = Array<Record<string, unknown> & { name: string }>;
const list = (f: Awaited<ReturnType<typeof mediaFixture>>, who: Who = "editor", now = NOW) => f.query<Listed>(who, "media/events:forMedia", { now });

it("lists this season's current events from 60 days back, soonest first", async () => {
  const f = await mediaFixture(modules);
  await f.event({ name: "Later", startsAt: NOW + 200 * DAY });
  await f.event({ name: "60 days ago", startsAt: NOW - 60 * DAY });
  await f.event({ name: "Too long ago", startsAt: NOW - 60 * DAY - 1 });
  await f.event({ name: "Archived", archived: true });
  await f.event({ name: "Canceled", cancelled: true });
  await f.event({ name: "Last season", seasonId: f.lastSeasonId });
  expect((await list(f)).map(event => event.name)).toEqual(["60 days ago", "Later"]);
});

it("returns only what a Mentor sees of an event", async () => {
  const f = await mediaFixture(modules);
  await f.event({ feeCents: 12_300, travel: "Bus at 5", calendarEventId: "calendar-secret", createdBy: f.ids.coach });
  const [event] = await list(f);
  expect(Object.keys(event).sort()).toEqual(["_id", "allDay", "cancelled", "destination", "endsAt", "enrollmentState", "locationType", "mediaSupportRequested", "name", "startsAt", "type"]);
});

it("says which events are all day", async () => {
  const f = await mediaFixture(modules);
  await f.event({ name: "Day", startsAt: Date.parse("2027-01-10T06:00:00Z"), endsAt: Date.parse("2027-01-11T06:00:00Z"), calendarAllDayStartDate: "2027-01-10", calendarAllDayEndDate: "2027-01-11" });
  await f.event({ name: "Meeting", startsAt: NOW + 20 * DAY });
  expect((await list(f)).map(event => [event.name, event.allDay])).toEqual([["Day", true], ["Meeting", false]]);
});

it.each<[Who, string[]]>([["editor", ["Mentors only"]], ["kid", []]])("shows %s the Mentors-only events they may know about", async (who, names) => {
  const f = await mediaFixture(modules);
  await f.event({ name: "Mentors only", audienceKind: "mentorsOnly" });
  expect((await list(f, who)).map(event => event.name)).toEqual(names);
});
