import { describe, expect, it } from "vitest";
import { dayWordsRight, graphicDayRight } from "./mediaDay";

// Friday, January 1, 2027, noon Central. What the review page shows of these rules is in convex/media/review.test.ts.
const NOW = Date.parse("2027-01-01T18:00:00Z");
const DAY = 86_400_000;
const event = { startsAt: NOW + 9 * DAY };
const words = (text: string | null, extra: { plannedAt?: number; event?: { startsAt: number } | null } = {}) => ({ at: NOW, snapshot: { plannedAt: null, event, instagramText: text, facebookText: null, ...extra } });

describe("day words", () => {
  it.each<[string, Parameters<typeof dayWordsRight>, boolean]>([
    ["none to check", [words("Go Venom"), null, NOW + 5 * DAY], true],
    ["a Story has no text", [words(null), null, NOW + 5 * DAY], true],
    ["right on the day of sending", [words("In 9 days"), event, NOW], true],
    ["a day later", [words("In 9 days"), event, NOW + DAY], false],
    ["both moved by a day", [words("In 9 days"), { startsAt: event.startsAt + DAY }, NOW + DAY], true],
    ["filled for the planned day", [words("Tomorrow", { plannedAt: NOW + 8 * DAY }), event, NOW + 8 * DAY], true],
    ["filled for the planned day, out today", [words("Tomorrow", { plannedAt: NOW + 8 * DAY }), event, NOW], false],
    ["the event is canceled", [words("In 9 days"), { ...event, cancelled: true }, NOW], false],
    ["the event is gone", [words("In 9 days"), null, NOW], false],
    ["typed without an event, the same day", [words("See you today", { event: null }), null, NOW + 3_600_000], true],
    ["typed without an event, past Central midnight", [words("See you today", { event: null }), null, NOW + 12 * 3_600_000], false],
  ])("%s", (_name, args, right) => { expect(dayWordsRight(...args)).toBe(right); });

  it("looks at the Facebook text too", () => {
    expect(dayWordsRight({ at: NOW, snapshot: { plannedAt: null, event: null, instagramText: "Hi", facebookText: "today" } }, null, NOW + DAY)).toBe(false);
  });
});

describe("a graphic’s day count", () => {
  it.each<[string, Parameters<typeof graphicDayRight>, boolean]>([
    ["counts nothing", [undefined, event, null, NOW], true],
    ["on its day", ["2027-01-01", event, event, NOW], true],
    ["on another day", ["2027-01-01", event, event, NOW + DAY], false],
    ["the event moved to another day", ["2027-01-01", event, { startsAt: event.startsAt + DAY }, NOW], false],
    ["the event moved within its day", ["2027-01-01", event, { startsAt: event.startsAt + 60_000 }, NOW], true],
    ["the event is canceled", ["2027-01-01", event, { ...event, cancelled: true }, NOW], false],
    ["the event is gone", ["2027-01-01", event, null, NOW], false],
    ["no event", ["2027-01-01", null, null, NOW], true],
  ])("%s", (_name, args, right) => { expect(graphicDayRight(...args)).toBe(right); });
});
