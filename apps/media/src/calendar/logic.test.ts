import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chicagoDateString } from "../../../../shared/chicago-time";
import { byDay, counts, daysShown, eventsByDay, gridHours, isDay, minuteOfDay, nextEvent, opensTo, placeByTime, rangeLabel, rangeOf, stateFrom, stepped, type CalendarEvent, type Entry, type View } from "./logic";

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

const full = (id: string, time: number, extra: Partial<Extract<Entry, { view: "full" }>> = {}): Entry => ({ view: "full", id: id as never, title: id, type: "post", platforms: ["instagram"], status: "approved", time, mine: true, authorName: "Alex Example", authorTeamLabel: null, picture: null, ...extra });
const limited = (time: number, status: Entry["status"] = "approved"): Entry => ({ view: "limited", title: "Other", type: "post", platforms: ["instagram"], status, time });
const event = (name: string, startsAt: number, endsAt: number, allDay = false): CalendarEvent => ({ _id: name as never, name, type: "Competition", startsAt, endsAt, destination: "", locationType: "inPerson", cancelled: false, mediaSupportRequested: false, enrollmentState: "complete", allDay });

describe("the range asked for", () => {
  // Central time is UTC-5 until Nov 1, 2026 at 2 am, then UTC-6 until Mar 14, 2027 at 2 am.
  it.each([
    ["a week across the end of daylight saving", "week", "2026-10-28", Date.UTC(2026, 9, 26, 5), Date.UTC(2026, 10, 2, 6)],
    ["a week across its start", "week", "2027-03-10", Date.UTC(2027, 2, 8, 6), Date.UTC(2027, 2, 15, 5)],
    ["a list of one month's days", "list", "2026-12-17", Date.UTC(2026, 11, 1, 6), Date.UTC(2027, 0, 1, 6)],
    // November 2026 starts on a Sunday, so its grid starts on Oct 26 and ends on Sunday, Dec 6.
    ["a month in whole weeks", "month", "2026-11-05", Date.UTC(2026, 9, 26, 5), Date.UTC(2026, 11, 7, 6)],
  ] as const)("is %s", (_case, view, anchor, from, to) => {
    expect(rangeOf(daysShown(view, anchor))).toEqual({ from, to });
  });

  it("is never over the 62 days the server takes, for any view of any month", () => {
    for (let month = 0; month < 36; month++) {
      const anchor = new Date(Date.UTC(2026, month, 15)).toISOString().slice(0, 10);
      for (const view of ["week", "month", "list"] as View[]) {
        const { from, to } = rangeOf(daysShown(view, anchor));
        expect(to - from).toBeLessThanOrEqual(62 * DAY_MS);
        expect(to).toBeGreaterThan(from);
      }
    }
  });

  it("starts each week on Monday, also over a month and a year edge", () => {
    expect(daysShown("week", "2027-01-03")).toEqual(["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03"]);
  });
});

describe("the range's name", () => {
  it.each([
    ["week", "2026-10-28", "Oct 26 – Nov 1, 2026"],
    ["week", "2026-12-30", "Dec 28, 2026 – Jan 3, 2027"],
    ["month", "2026-12-30", "December 2026"],
    ["list", "2027-01-01", "January 2027"],
  ] as const)("of the %s view at %s is %s", (view, anchor, words) => {
    expect(rangeLabel(view, anchor)).toBe(words);
  });
});

describe("stepping", () => {
  const today = "2026-12-30";
  it("moves a week at a time, and a month to its first day or to today", () => {
    expect(stepped("week", "2026-12-30", 1, today)).toBe("2027-01-06");
    expect(stepped("month", "2026-12-30", -1, today)).toBe("2026-11-01");
    expect(stepped("month", "2027-01-31", -1, today)).toBe("2026-12-30");
    // From Jan 31 one month on is February, never March.
    expect(stepped("list", "2027-01-31", 1, today)).toBe("2027-02-01");
  });
});

describe("what the address says", () => {
  const read = (query: string, phone = false) => stateFrom(new URLSearchParams(query), "2026-12-30", phone);
  it("starts on the week on a wide screen and on the list on a phone, at today, with every status", () => {
    expect(read("")).toEqual({ view: "week", day: "2026-12-30", status: "all" });
    expect(read("", true)).toEqual({ view: "list", day: "2026-12-30", status: "all" });
  });
  it("keeps what is chosen", () => {
    expect(read("view=month&day=2027-02-03&status=failed", true)).toEqual({ view: "month", day: "2027-02-03", status: "failed" });
  });
  it("leaves out what is not real", () => {
    expect(read("view=year&day=2027-02-30&status=cancelled")).toEqual({ view: "week", day: "2026-12-30", status: "all" });
    expect(isDay("2027-13-01")).toBe(false);
    expect(isDay("junk")).toBe(false);
  });
});

describe("placing by Central time", () => {
  it("puts a post on its Central day, not its UTC one", () => {
    // 3:00 UTC on Dec 31 is 9 pm on Dec 30 in Central time.
    const days = byDay([full("late", Date.UTC(2026, 11, 31, 3))]);
    expect([...days.keys()]).toEqual(["2026-12-30"]);
  });

  it("reads the clock on the wall on both sides of a daylight saving change", () => {
    expect(minuteOfDay(Date.UTC(2026, 9, 31, 14))).toBe(9 * 60);
    expect(minuteOfDay(Date.UTC(2026, 10, 2, 15))).toBe(9 * 60);
    expect(minuteOfDay(Date.UTC(2027, 2, 14, 8, 30))).toBe(3 * 60 + 30);
  });

  it("keeps the usual hours, and widens them for a post outside them", () => {
    expect(gridHours([])).toEqual({ first: 7, end: 21 });
    // 5:30 am and 11 pm Central, in December (UTC-6).
    expect(gridHours([full("early", Date.UTC(2026, 11, 30, 11, 30)), full("late", Date.UTC(2026, 11, 31, 5))])).toEqual({ first: 5, end: 24 });
  });

  it("puts posts that would cover each other side by side, and later ones back at full width", () => {
    const at = (hour: number, minute = 0) => Date.UTC(2026, 11, 30, hour + 6, minute);
    const placed = placeByTime([full("c", at(12)), full("a", at(9)), full("b", at(9, 30)), full("d", at(9, 55))]);
    expect(placed.map(item => [item.entry.title, item.lane, item.lanes])).toEqual([["a", 0, 2], ["b", 1, 2], ["d", 0, 2], ["c", 0, 1]]);
  });
});

describe("events", () => {
  const days = daysShown("week", "2026-12-30");
  it("are on every day they touch, and an end at midnight belongs to the day before", () => {
    // All day Jan 1 and 2 (Central midnight to Central midnight), and a meeting on Dec 30.
    const found = eventsByDay([event("Camp", Date.UTC(2027, 0, 1, 6), Date.UTC(2027, 0, 3, 6), true), event("Meet", Date.UTC(2026, 11, 30, 23), Date.UTC(2026, 11, 31, 1))], days);
    expect([...found].map(([day, list]) => [day, list.map(item => item.name)])).toEqual([["2026-12-30", ["Meet"]], ["2027-01-01", ["Camp"]], ["2027-01-02", ["Camp"]]]);
  });

  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(Date.UTC(2026, 11, 30, 18)); });
  afterEach(() => { vi.useRealTimers(); });

  const kickoff = event("Kickoff", Date.UTC(2027, 0, 9, 15), Date.UTC(2027, 0, 9, 20));

  it("name the next one and count the Central days to it", () => {
    expect(chicagoDateString(Date.now())).toBe("2026-12-30");
    expect(nextEvent([kickoff], Date.now())).toEqual({ name: "Kickoff", days: 10 });
  });

  it("call one that is on now today, and pass over one that has ended", () => {
    const over = event("Over", Date.now() - 3 * HOUR_MS, Date.now() - HOUR_MS);
    const on = event("On", Date.now() - HOUR_MS, Date.now() + HOUR_MS);
    expect(nextEvent([over, kickoff], Date.now())).toEqual({ name: "Kickoff", days: 10 });
    expect(nextEvent([kickoff, on, over], Date.now())).toEqual({ name: "On", days: 0 });
    expect(nextEvent([over], Date.now())).toBeNull();
  });

  it("keeps an all-day event for the whole of its last day", () => {
    const allDay = event("Camp", Date.UTC(2026, 11, 29, 6), Date.UTC(2026, 11, 31, 6), true);
    vi.setSystemTime(Date.UTC(2026, 11, 31, 5, 59));
    expect(nextEvent([allDay], Date.now())).toEqual({ name: "Camp", days: 0 });
    vi.setSystemTime(Date.UTC(2026, 11, 31, 6));
    expect(nextEvent([allDay], Date.now())).toBeNull();
  });
});

describe("what an entry opens", () => {
  it.each([
    ["one's own, in New post", full("p1", 0), "editor", "/compose?post=p1"],
    ["one's own as a Reviewer too", full("p1", 0), "reviewer", "/compose?post=p1"],
    ["another's, in Review post, for a Reviewer", full("p2", 0, { mine: false }), "reviewer", "/review/p2"],
    ["another's for an Admin", full("p2", 0, { mine: false }), "admin", "/review/p2"],
    ["nothing for an Editor on another's", full("p2", 0, { mine: false }), "editor", null],
    ["nothing for a limited entry", limited(0), "editor", null],
  ] as const)("is %s", (_case, entry, role, path) => {
    expect(opensTo(entry, role)).toBe(path);
  });
});

describe("the summary", () => {
  it("counts the posts shown, and those in review, to change and failed", () => {
    expect(counts([limited(0, "pending"), limited(0, "failed"), limited(0, "failed"), full("a", 0, { status: "changes" }), full("b", 0)]))
      .toEqual({ posts: 5, inReview: 1, needChanges: 1, failed: 2 });
  });
});
