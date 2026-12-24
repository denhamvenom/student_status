import { describe, expect, it } from "vitest";
import { fieldValues, fillCaption, fillGraphicText, type FillSource } from "./mediaFill";

// Expected words are the M6 contract (decision 6) and DESIGN.md 9.5. Central time is UTC-6 in winter and UTC-5 in summer; in 2027 it changes on
// March 14 and November 7.
const at = (iso: string) => Date.parse(iso);
const event = (startsAt: number, extra: Partial<NonNullable<FillSource["event"]>> = {}) => ({ name: "Kickoff", startsAt, destination: "Denham Springs High School", locationType: "inPerson" as const, allDay: false, ...extra });
const values = (source: Partial<FillSource>) => fieldValues({ event: null, sponsorName: null, plannedAt: null, now: at("2027-01-01T18:00:00Z"), ...source });

describe("days until an event", () => {
  it.each<[string, string, string | null, string, string | undefined, string | undefined]>([
    // name, now, planned, start, "Time until", "Days to go"
    ["nine days ahead", "2027-01-01T18:00:00Z", null, "2027-01-10T15:00:00Z", "in 9 days", "09"],
    ["later the same day", "2027-01-10T14:00:00Z", null, "2027-01-10T15:00:00Z", "today", "00"],
    ["one minute before Central midnight, for the next morning", "2027-01-10T05:59:00Z", null, "2027-01-10T15:00:00Z", "tomorrow", "01"],
    ["at Central midnight, for that morning", "2027-01-10T06:00:00Z", null, "2027-01-10T15:00:00Z", "today", "00"],
    ["an evening event that is already the next day in UTC", "2027-01-10T15:00:00Z", null, "2027-01-11T01:00:00Z", "today", "00"],
    ["across the 23-hour day", "2027-03-14T05:30:00Z", null, "2027-03-15T05:30:00Z", "in 2 days", "02"], // Mar 13 11:30 pm to Mar 15 12:30 am
    ["across the 25-hour day", "2027-11-07T05:30:00Z", null, "2027-11-08T05:30:00Z", "today", "00"], // Nov 7 12:30 am to 11:30 pm
    ["one hundred days", "2027-01-01T18:00:00Z", null, "2027-04-11T18:00:00Z", "in 100 days", "100"],
    ["from the planned date, not today", "2027-01-01T18:00:00Z", "2027-01-09T18:00:00Z", "2027-01-10T15:00:00Z", "tomorrow", "01"],
    ["from today when the planned date has passed", "2027-01-09T18:00:00Z", "2027-01-02T18:00:00Z", "2027-01-10T15:00:00Z", "tomorrow", "01"],
    ["the moment it starts", "2027-01-10T15:00:00Z", null, "2027-01-10T15:00:00Z", undefined, undefined],
    ["after it started, the same day", "2027-01-10T16:00:00Z", null, "2027-01-10T15:00:00Z", undefined, undefined],
    ["planned for after it started", "2027-01-01T18:00:00Z", "2027-01-10T16:00:00Z", "2027-01-10T15:00:00Z", undefined, undefined],
  ])("%s", (_name, now, planned, start, when, days) => {
    const filled = values({ now: at(now), plannedAt: planned === null ? null : at(planned), event: event(at(start)) });
    expect([filled["event.when"], filled["event.days"]]).toEqual([when, days]);
  });
});

describe("an all-day event, which is stored as starting at Central midnight", () => {
  const start = "2027-01-10T06:00:00Z"; // Sunday, January 10, 12:00 am Central
  it.each<[string, string, string | null, string | undefined, string | undefined]>([
    ["the day before", "2027-01-10T05:59:00Z", null, "tomorrow", "01"],
    ["its first minute", start, null, "today", "00"],
    ["the evening of its first day", "2027-01-11T05:59:00Z", null, "today", "00"],
    ["planned for its first day", "2027-01-01T18:00:00Z", "2027-01-10T20:00:00Z", "today", "00"],
    ["the day after its first day", "2027-01-11T06:00:00Z", null, undefined, undefined],
  ])("%s", (_name, now, planned, when, days) => {
    const filled = values({ now: at(now), plannedAt: planned === null ? null : at(planned), event: event(at(start), { allDay: true }) });
    expect([filled["event.when"], filled["event.days"]]).toEqual([when, days]);
  });
  it("has a date and no start time", () => {
    const filled = values({ event: event(at(start), { allDay: true }) });
    expect(filled["event.date"]).toBe("Sun, Jan 10");
    expect(filled["event.time"]).toBeUndefined();
  });
});

describe("the other fields", () => {
  it.each<[string, string, string, string, string]>([
    ["a winter morning", "2027-01-01T18:00:00Z", "2027-01-10T15:00:00Z", "Sun, Jan 10", "9:00 am"],
    ["a summer evening", "2027-06-01T18:00:00Z", "2027-06-05T00:30:00Z", "Fri, Jun 4", "7:30 pm"],
    ["noon", "2027-01-01T18:00:00Z", "2027-01-10T18:00:00Z", "Sun, Jan 10", "12:00 pm"],
    ["next year, so with the year", "2026-12-24T18:00:00Z", "2027-01-10T15:00:00Z", "Sun, Jan 10, 2027", "9:00 am"],
    ["New Year’s Eve in Central time, already January in UTC", "2027-01-01T03:00:00Z", "2027-01-01T05:00:00Z", "Thu, Dec 31", "11:00 pm"],
  ])("writes the date and time of %s", (_name, now, start, date, time) => {
    const filled = values({ now: at(now), event: event(at(start)) });
    expect([filled["event.date"], filled["event.time"]]).toEqual([date, time]);
  });

  it.each([
    ["the place", {}, "Denham Springs High School"],
    ["Online for an online event", { locationType: "virtual" as const }, "Online"],
    ["nothing when no place is set", { destination: "  " }, undefined],
  ])("gives %s", (_name, extra, location) => {
    expect(values({ event: event(at("2027-01-10T15:00:00Z"), extra) })["event.location"]).toBe(location);
  });

  it("knows only the team number without an event or a sponsor, and never a student", () => {
    expect(values({})).toEqual({ "team.number": "8044" });
    expect(values({ sponsorName: "Synthetic Steel" })).toEqual({ "team.number": "8044", "sponsor.name": "Synthetic Steel" });
  });

  it("makes a name one clean line", () => {
    expect(values({ sponsorName: "Synthetic\u202e\n Steel" })["sponsor.name"]).toBe("Synthetic Steel");
    expect(values({ sponsorName: "Synth\u00adetic\u3164 Steel\u{E0041}" })["sponsor.name"]).toBe("Synthetic Steel");
  });

  it("counts a name nobody can see as missing", () => {
    expect(values({ event: event(at("2027-01-10T15:00:00Z"), { name: "\u3164\u200d" }) })["event.name"]).toBeUndefined();
  });
});

describe("filling a text", () => {
  const filled = { "event.name": "Kickoff", "event.when": "in 9 days", "event.days": "09" };
  it.each([
    ["{{event.when}} we build", "In 9 days we build"],
    ["Kickoff is {{event.when}}!", "Kickoff is in 9 days!"],
    ["Get ready! {{event.when}} we build", "Get ready! In 9 days we build"],
    ["Get ready\n{{event.when}} we build", "Get ready\nIn 9 days we build"],
    ["🎉 “{{event.when}}”", "🎉 “In 9 days”"],
    ["Kickoff – {{event.when}}", "Kickoff – in 9 days"],
    ["{{event.name}} {{event.when}}", "Kickoff in 9 days"],
    ["{{event.name}}. {{event.when}}", "Kickoff. In 9 days"],
  ])("%s", (text, expected) => {
    expect(fillCaption(text, filled)).toEqual({ text: expected, missing: [] });
  });

  it("names each missing field once and leaves nothing in its place", () => {
    expect(fillCaption("Hi {{student.name}}, {{event.date}} and {{student.name}}", filled)).toEqual({ text: "Hi ,  and ", missing: ["student.name", "event.date"] });
  });

  it("does not fill a name that looks like a field", () => {
    expect(fillCaption("{{event.name}}", { "event.name": "{{team.number}}", "team.number": "8044" }).text).toBe("{{team.number}}");
  });

  it("knows Days to go on a graphic only", () => {
    expect(fillGraphicText("{{event.days}}", filled)).toEqual({ text: "09", missing: [] });
    expect(fillCaption("{{event.days}}", filled)).toEqual({ text: "{{event.days}}", missing: [] });
  });
});
