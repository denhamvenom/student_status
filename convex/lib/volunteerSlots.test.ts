import { describe, expect, it } from "vitest";
import { chicagoMidnight } from "../../shared/chicago-time";
import {
  canCancel, cancelDeadline, checkCapacity, chosenDaySlots, cleanNote, cleanText, countsLabel, effectiveSeasonEndDate, slotCounts, slotLabel, todayKeyAt, weeklySlots, HOUR_MS, MAX_NOTE, MAX_SLOTS_PER_LIST, MAX_TITLE,
} from "./volunteerSlots";

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 16) + "Z";
const hours = (slot: { startsAt: number; endsAt: number }) => (slot.endsAt - slot.startsAt) / HOUR_MS;

describe("weekly slots", () => {
  it("makes one slot per 7 days from the start date, each a whole Chicago week, across the spring DST change", () => {
    const slots = weeklySlots({ startDate: "2027-03-08", endDate: "2027-03-22", todayKey: "2027-03-01" });
    // DST starts Sunday 2027-03-14: Mar 8 midnight is CST (06:00Z), Mar 15 and Mar 22 midnight are CDT (05:00Z).
    expect(slots.map(slot => iso(slot.startsAt))).toEqual(["2027-03-08T06:00Z", "2027-03-15T05:00Z", "2027-03-22T05:00Z"]);
    expect(slots.map(hours)).toEqual([167, 168, 168]);
    expect(slots.every(slot => slot.kind === "week" && slot.allDay)).toBe(true);
    expect(slots.map(slotLabel)).toEqual(["Week of Mon, Mar 8", "Week of Mon, Mar 15", "Week of Mon, Mar 22"]);
  });

  it("keeps every week at Chicago midnight across the fall DST change", () => {
    const slots = weeklySlots({ startDate: "2027-10-25", endDate: "2027-11-15", todayKey: "2027-10-01" });
    // DST ends Sunday 2027-11-07: the week of Nov 1 is 169 hours long.
    expect(slots.map(slot => iso(slot.startsAt))).toEqual(["2027-10-25T05:00Z", "2027-11-01T05:00Z", "2027-11-08T06:00Z", "2027-11-15T06:00Z"]);
    expect(slots.map(hours)).toEqual([168, 169, 168, 168]);
  });

  it("includes a week only when it starts on or before the end date", () => {
    expect(weeklySlots({ startDate: "2027-01-11", endDate: "2027-01-24", todayKey: "2027-01-01" })).toHaveLength(2);
    expect(weeklySlots({ startDate: "2027-01-11", endDate: "2027-01-25", todayKey: "2027-01-01" })).toHaveLength(3);
    expect(weeklySlots({ startDate: "2027-01-11", endDate: "2027-01-11", todayKey: "2027-01-11" })).toHaveLength(1);
  });
});

describe("chosen-day slots", () => {
  const base = { weekdays: [2, 4], startTime: "16:00", endTime: "18:00" };

  it("keeps the same local time across the spring DST change (Tuesdays and Thursdays, 4 to 6 PM)", () => {
    const slots = chosenDaySlots({ ...base, startDate: "2027-03-09", endDate: "2027-03-18", todayKey: "2027-03-01" });
    expect(slots.map(slot => iso(slot.startsAt))).toEqual(["2027-03-09T22:00Z", "2027-03-11T22:00Z", "2027-03-16T21:00Z", "2027-03-18T21:00Z"]);
    expect(slots.every(slot => hours(slot) === 2 && !slot.allDay && slot.kind === "day")).toBe(true);
    expect(slots.map(slotLabel)[0]).toBe("Tue, Mar 9 · 4:00 to 6:00 PM");
  });

  it("keeps the same local time across the fall DST change", () => {
    const slots = chosenDaySlots({ ...base, startDate: "2027-11-02", endDate: "2027-11-11", todayKey: "2027-11-01" });
    expect(slots.map(slot => iso(slot.startsAt))).toEqual(["2027-11-02T21:00Z", "2027-11-04T21:00Z", "2027-11-09T22:00Z", "2027-11-11T22:00Z"]);
  });

  it("makes all-day slots from Chicago midnight to midnight, 23 hours on the spring change and 25 on the fall change", () => {
    const spring = chosenDaySlots({ weekdays: [0], startDate: "2027-03-14", endDate: "2027-03-14", todayKey: "2027-03-14" });
    expect(spring).toHaveLength(1);
    expect([hours(spring[0]), spring[0].allDay, spring[0].startsAt]).toEqual([23, true, chicagoMidnight("2027-03-14")]);
    const fall = chosenDaySlots({ weekdays: [0], startDate: "2027-11-07", endDate: "2027-11-07", todayKey: "2027-11-01" });
    expect(hours(fall[0])).toBe(25);
  });

  it("makes one slot per matching day and none for days that were not chosen", () => {
    const slots = chosenDaySlots({ weekdays: [1, 3, 5], startDate: "2027-01-11", endDate: "2027-01-17", todayKey: "2027-01-01" });
    expect(slots.map(slot => slotLabel(slot))).toEqual(["Mon, Jan 11", "Wed, Jan 13", "Fri, Jan 15"]);
  });
});

describe("inputs are bounded and refused with what to do next", () => {
  const ok = { startDate: "2027-01-11", endDate: "2027-01-24", todayKey: "2027-01-01" };
  it.each([
    ["an end date before the start date", () => weeklySlots({ ...ok, endDate: "2027-01-10" }), "end date is before the start date"],
    ["a start date in the past", () => weeklySlots({ ...ok, todayKey: "2027-01-12" }), "start date has already passed"],
    ["a date that is not real", () => weeklySlots({ ...ok, startDate: "2027-02-30" }), "real start date"],
    ["more than 60 weeks", () => weeklySlots({ ...ok, startDate: "2027-01-04", endDate: "2028-02-28" }), "most 60"],
    ["a list longer than 420 days", () => weeklySlots({ ...ok, endDate: "2029-01-01" }), "at most 420 days"],
    ["no chosen weekday", () => chosenDaySlots({ ...ok, weekdays: [] }), "at least one day"],
    ["a weekday outside 0 to 6", () => chosenDaySlots({ ...ok, weekdays: [7] }), "at least one day"],
    ["only one end of the time window", () => chosenDaySlots({ ...ok, weekdays: [1], startTime: "16:00" }), "both a start time and an end time"],
    ["an end time before the start time", () => chosenDaySlots({ ...ok, weekdays: [1], startTime: "18:00", endTime: "16:00" }), "end time must be after"],
    ["no matching day between the dates", () => chosenDaySlots({ weekdays: [6], startDate: "2027-01-11", endDate: "2027-01-13", todayKey: "2027-01-01" }), "No spots fall between"],
    ["more than 60 chosen days", () => chosenDaySlots({ weekdays: [0, 1, 2, 3, 4, 5, 6], startDate: "2027-01-11", endDate: "2027-06-30", todayKey: "2027-01-01" }), "most 60"],
    ["a title over 80 characters", () => cleanText("x".repeat(MAX_TITLE + 1), "title", true), "Shorten it to 80"],
    ["an empty title", () => cleanText("   ", "title", true), "Add a title"],
    ["a note over 500 characters", () => cleanNote("x".repeat(MAX_NOTE + 1)), "Shorten it to 500"],
    ["zero spots", () => checkCapacity(0), "from 1 to 20"],
    ["21 spots", () => checkCapacity(21), "from 1 to 20"],
    ["a fractional number of spots", () => checkCapacity(1.5), "whole number"],
  ])("refuses %s", (_name, run, message) => expect(run).toThrow(message));

  it("allows exactly 60 slots", () => {
    expect(MAX_SLOTS_PER_LIST).toBe(60);
    expect(weeklySlots({ startDate: "2027-01-04", endDate: "2028-02-21", todayKey: "2027-01-01" })).toHaveLength(60);
  });
});

describe("the 48-hour cancel cutoff", () => {
  const start = Date.parse("2027-02-10T18:00:00Z");
  it.each([
    ["well before", start - 5 * 24 * HOUR_MS, true],
    ["one minute before the cutoff", start - 48 * HOUR_MS - 60_000, true],
    ["exactly 48 hours before", start - 48 * HOUR_MS, true],
    ["one minute inside the cutoff", start - 48 * HOUR_MS + 60_000, false],
    ["the day before", start - 24 * HOUR_MS, false],
    ["after the slot started", start + HOUR_MS, false],
  ])("%s", (_name, now, allowed) => expect(canCancel(start, now)).toBe(allowed));
  it("is 48 hours before the start", () => expect(cancelDeadline(start)).toBe(start - 48 * HOUR_MS));
});

describe("counts-only projection", () => {
  it.each([[2, 0, "0 of 2 filled"], [2, 1, "1 of 2 filled"], [2, 2, "Full"], [1, 1, "Full"]])("capacity %i filled %i reads %s", (capacity, filled, label) => {
    expect(countsLabel(slotCounts(capacity, filled))).toBe(label);
  });
  it("carries only numbers and a flag", () => expect(Object.keys(slotCounts(3, 1)).sort()).toEqual(["capacity", "filled", "full", "spotsLeft"]));
  it("uses Chicago’s date for today", () => expect(todayKeyAt(Date.parse("2027-01-13T05:30:00Z"))).toBe("2027-01-12"));
});

describe("spots that would already have started", () => {
  const noon = Date.parse("2027-01-13T18:00:00Z"); // Wed 2027-01-13 12:00 Chicago
  it.each([
    ["a week starting today", () => weeklySlots({ startDate: "2027-01-13", endDate: "2027-01-27", todayKey: "2027-01-13", now: noon }), "The first week would already have started. Choose a start date from tomorrow on."],
    ["a week starting tomorrow", () => weeklySlots({ startDate: "2027-01-14", endDate: "2027-01-27", todayKey: "2027-01-13", now: noon }).length as never, null],
    ["all-day chosen days starting today", () => chosenDaySlots({ weekdays: [3], startDate: "2027-01-13", endDate: "2027-01-27", todayKey: "2027-01-13", now: noon }), "The first day would already have started."],
    ["chosen days whose window began this morning", () => chosenDaySlots({ weekdays: [3], startTime: "09:00", endTime: "10:00", startDate: "2027-01-13", endDate: "2027-01-27", todayKey: "2027-01-13", now: noon }), "The first spot would already have started."],
    ["chosen days whose window is this evening", () => chosenDaySlots({ weekdays: [3], startTime: "17:00", endTime: "18:00", startDate: "2027-01-13", endDate: "2027-01-27", todayKey: "2027-01-13", now: noon }).length as never, null],
    ["chosen days that skip today", () => chosenDaySlots({ weekdays: [4], startDate: "2027-01-13", endDate: "2027-01-27", todayKey: "2027-01-13", now: noon }).length as never, null],
  ])("%s", (_name, run, message) => message ? expect(run).toThrow(message) : expect(run()).toBeGreaterThan(0));
});

describe("a time window inside the spring DST gap", () => {
  const sunday = { weekdays: [0], startDate: "2027-03-14", endDate: "2027-03-14", todayKey: "2027-03-01" };
  it("refuses 2:00 to 3:00 AM on the day the clocks move forward, and says what to do", () => {
    expect(() => chosenDaySlots({ ...sunday, startTime: "02:00", endTime: "03:00" })).toThrow("On Sun, Mar 14 the clocks move forward, so 2:00 AM to 3:00 AM doesn’t exist that day. Choose different times, or leave that day out.");
  });
  it.each([["02:15", "02:45"], ["01:00", "04:00"], ["03:00", "04:00"]])("keeps a window that still has a length: %s to %s", (startTime, endTime) => {
    const [slot] = chosenDaySlots({ ...sunday, startTime, endTime });
    expect(slot.endsAt).toBeGreaterThan(slot.startsAt);
  });
});

describe("the season’s end", () => {
  const seasonEndsAt = Date.parse("2027-05-31T20:00:00Z");
  it.each([["2027-05-31", true], ["2027-05-30", true], ["2027-06-01", false]])("a list ending %s is %s", (endDate, allowed) => {
    const run = () => weeklySlots({ startDate: "2027-05-03", endDate, todayKey: "2027-05-01", seasonEndsAt });
    if (allowed) expect(run()).not.toHaveLength(0);
    else expect(run).toThrow("after this season ends on May 31, 2027. Choose an end date on or before then.");
  });
  it("has no limit when the season has no end date", () => expect(weeklySlots({ startDate: "2027-05-03", endDate: "2027-12-31", todayKey: "2027-05-01" })).not.toHaveLength(0));
});

describe("the season's last day", () => {
  it.each([
    ["a stored end (saved as that day at 23:59:59 UTC)", Date.parse("2027-05-31T23:59:59Z"), "2026-12-16", "2027-05-31"],
    ["no stored end, in December", undefined, "2026-12-16", "2027-05-31"],
    ["no stored end, in April", undefined, "2027-04-10", "2027-05-31"],
    ["no stored end, on May 31", undefined, "2027-05-31", "2027-05-31"],
    ["no stored end, in June", undefined, "2027-06-01", "2028-05-31"],
  ])("%s", (_name, endsAt, today, expected) => expect(effectiveSeasonEndDate(endsAt, today)).toBe(expected));
  it("refuses a list past the worked-out date", () => {
    expect(() => weeklySlots({ startDate: "2027-05-03", endDate: "2027-06-07", todayKey: "2027-05-01", seasonEndDate: "2027-05-31" })).toThrow("after this season ends on May 31, 2027");
    expect(weeklySlots({ startDate: "2027-05-03", endDate: "2027-05-31", todayKey: "2027-05-01", seasonEndDate: "2027-05-31" })).toHaveLength(5);
  });
});
