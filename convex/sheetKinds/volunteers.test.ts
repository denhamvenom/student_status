import { describe, expect, it } from "vitest";
import { chicagoMidnight, zonedWallTimeToUtc } from "../../shared/chicago-time";
import { definition, spotDate, spotStatus, spotTime, volunteerTabs, type VolunteerSpot } from "./volunteers";

const at = (date: string, time: string) => zonedWallTimeToUtc(date, time);
const NOW = at("2027-01-12", "12:00");

const spot = (extra: Partial<VolunteerSpot> = {}): VolunteerSpot => ({
  jobTitle: "Concessions", source: null, place: "Gym", kind: "day", startsAt: chicagoMidnight("2027-01-20"), endsAt: chicagoMidnight("2027-01-21"), allDay: true,
  filled: 0, capacity: 2, eventCanceled: false, volunteers: [], ...extra,
});
const timed = (date: string, from: string, to: string, extra: Partial<VolunteerSpot> = {}) => spot({ kind: "time", allDay: false, startsAt: at(date, from), endsAt: at(date, to), ...extra });

describe("spot status", () => {
  it.each([
    ["an upcoming spot with room", spot(), "Open"],
    ["an upcoming spot with every place taken", spot({ filled: 2 }), "Full"],
    ["a spot that ended", timed("2027-01-10", "16:00", "18:00", { filled: 1 }), "Past"],
    ["a full spot that ended", timed("2027-01-10", "16:00", "18:00", { filled: 2 }), "Past"],
    ["a spot under way with room", timed("2027-01-12", "11:00", "13:00"), "Started"],
    ["a full spot under way", timed("2027-01-12", "11:00", "13:00", { filled: 2 }), "Full"],
    ["a canceled event that is still ahead", timed("2027-01-20", "16:00", "18:00", { eventCanceled: true, filled: 2 }), "Event canceled"],
    ["a canceled event that is already over", timed("2027-01-05", "16:00", "18:00", { eventCanceled: true }), "Event canceled"],
    ["an event job whose event is gone", spot({ kind: "event", startsAt: null, endsAt: null }), "No date"],
  ])("%s is %s", (_name, row, status) => {
    expect(spotStatus(row, NOW)).toBe(status);
  });
});

describe("spot date and time (America/Chicago)", () => {
  it.each([
    ["a list week", spot({ kind: "week", startsAt: chicagoMidnight("2027-01-11"), endsAt: chicagoMidnight("2027-01-18") }), "Week of Mon, Jan 11, 2027", "All day"],
    ["an all-day list day", spot(), "Wed, Jan 20, 2027", "All day"],
    ["an event time slot in one half of the day", timed("2027-01-20", "16:00", "18:00", { place: "Arena" }), "Wed, Jan 20, 2027", "4:00 to 6:00 PM"],
    ["a slot across noon", timed("2027-01-20", "11:00", "14:30"), "Wed, Jan 20, 2027", "11:00 AM to 2:30 PM"],
    ["a late evening slot is still that Chicago day", timed("2027-01-20", "21:00", "23:30"), "Wed, Jan 20, 2027", "9:00 to 11:30 PM"],
    ["a slot that ends the next day", spot({ kind: "event", allDay: false, startsAt: at("2027-01-22", "16:00"), endsAt: at("2027-01-23", "11:00") }), "Fri, Jan 22, 2027", "4:00 PM to Sat, Jan 23, 11:00 AM"],
    ["a spot with no date", spot({ kind: "event", startsAt: null, endsAt: null, allDay: false }), "", ""],
  ])("%s", (_name, row, date, time) => {
    expect([spotDate(row), spotTime(row)]).toEqual([date, time]);
  });
});

const parentOf = (parent: string, ...students: string[]) => ({ parent, students });

describe("volunteer tabs", () => {
  const spots: VolunteerSpot[] = [
    timed("2027-01-25", "16:00", "18:00", { jobTitle: "Pit crew", source: "Synthetic Regional", place: "Synthetic Arena", capacity: 3, filled: 1, volunteers: [parentOf("Pat Parent", "Ann Alpha")] }),
    spot({ jobTitle: "Concessions", kind: "week", startsAt: chicagoMidnight("2027-01-11"), endsAt: chicagoMidnight("2027-01-18"), capacity: 3, filled: 2, volunteers: [parentOf("Pat Parent", "Ann Alpha", "Ben Beta"), parentOf("Sam Solo")] }),
    spot({ jobTitle: "Snacks", place: "", startsAt: chicagoMidnight("2027-01-04"), endsAt: chicagoMidnight("2027-01-05"), filled: 1, volunteers: [parentOf("Lee Linked", "Cy Gamma")] }),
    timed("2027-01-26", "09:00", "10:00", { jobTitle: "Greeter", source: "Canceled Event", eventCanceled: true, volunteers: [], filled: 0 }),
    spot({ jobTitle: "Raffle", kind: "event", startsAt: null, endsAt: null, allDay: false, source: "Event removed" }),
  ];
  const [spotsTab, familiesTab] = volunteerTabs({ now: NOW, spots });

  it("has the two named tabs with their headings", () => {
    expect([spotsTab.title, familiesTab.title]).toEqual(["Spots", "Families"]);
    expect(spotsTab.rows[0]).toEqual(["Job", "Volunteer list or event", "Place", "Date", "Time", "Filled", "Needed", "Volunteers", "Status"]);
    expect(familiesTab.rows[0]).toEqual(["Parent", "Students", "Job", "Volunteer list or event", "Place", "Date", "Time", "Status"]);
  });

  it("lists every spot by date, undated ones last, with typed counts and each status", () => {
    expect(spotsTab.rows.slice(1).map(row => [row[0], row[3], row[8]])).toEqual([
      ["Snacks", "Mon, Jan 4, 2027", "Past"],
      ["Concessions", "Week of Mon, Jan 11, 2027", "Started"],
      ["Pit crew", "Mon, Jan 25, 2027", "Open"],
      ["Greeter", "Tue, Jan 26, 2027", "Event canceled"],
      ["Raffle", "", "No date"],
    ]);
    expect(spotsTab.rows[3]).toEqual(["Pit crew", "Synthetic Regional", "Synthetic Arena", "Mon, Jan 25, 2027", "4:00 to 6:00 PM", 1, 3, "Pat Parent (Ann Alpha)", "Open"]);
  });

  it("names a list as a Volunteer list, and shows each volunteer with their students (none for a Parent with no current student)", () => {
    expect(spotsTab.rows[1].slice(0, 3)).toEqual(["Snacks", "Volunteer list", ""]);
    expect(spotsTab.rows[2][7]).toBe("Pat Parent (Ann Alpha, Ben Beta); Sam Solo");
  });

  it("lists one row per Parent and spot, Parents together in name order and each Parent's spots by date, and leaves out empty spots", () => {
    expect(familiesTab.rows.slice(1)).toEqual([
      ["Lee Linked", "Cy Gamma", "Snacks", "Volunteer list", "", "Mon, Jan 4, 2027", "All day", "Past"],
      ["Pat Parent", "Ann Alpha, Ben Beta", "Concessions", "Volunteer list", "Gym", "Week of Mon, Jan 11, 2027", "All day", "Started"],
      ["Pat Parent", "Ann Alpha", "Pit crew", "Synthetic Regional", "Synthetic Arena", "Mon, Jan 25, 2027", "4:00 to 6:00 PM", "Open"],
      ["Sam Solo", "", "Concessions", "Volunteer list", "Gym", "Week of Mon, Jan 11, 2027", "All day", "Started"],
    ]);
  });

  it("carries names only: no cell holds an email, a phone number or an address", () => {
    const text = [...spotsTab.rows, ...familiesTab.rows].flat().join("\n");
    expect(text).not.toMatch(/@|\d{3}[-. ]\d{4}/);
  });

  it("still has both headings with no spots", () => {
    const [a, b] = volunteerTabs({ now: NOW, spots: [] });
    expect([a.rows.length, b.rows.length]).toEqual([1, 1]);
  });
});

describe("volunteers file", () => {
  it("is a General team file named after the season", () => {
    expect([definition.folder, definition.scope, definition.ready, definition.label, definition.title({ seasonName: "Synthetic 2027", event: null })]).toEqual(["general", "team", true, "Volunteers", "Volunteers - Synthetic 2027"]);
  });
});
