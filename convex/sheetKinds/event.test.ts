import { describe, expect, it } from "vitest";
import { definition, eventTabs, type Data } from "./event";

const when = (at: number) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }).format(at).replace(/s+/g, " ");

const H = 3_600_000;
const T0 = Date.UTC(2027, 0, 15, 15, 0);
const base: Data = {
  event: { name: "Synthetic Open", type: "Competition", startsAt: T0, endsAt: T0 + 8 * H, destination: "Synthetic Arena", capacity: 20, overnight: false, roomingEnabled: false, shiftsEnabled: false, permissionRequired: true },
  questions: [], participants: [], mentors: [], rooming: null, shifts: null, attendance: null,
  transport: { enabled: false, state: "notApplicable", seats: 0, demand: 0, busSeats: 0, open: [], vehicles: [] },
};
const person = (studentId: string, name: string, status: string, extra: Partial<Data["participants"][number]> = {}) => ({ studentId, name, subteam: "Build", status, independentTravel: false, ready: status === "confirmed" ? true : null, missing: [], answers: [], ...extra });
const clocked = (studentId: string, name: string, intervals: { inAt: number; outAt: number }[], extra: { signedUp?: boolean; confirmed?: boolean; corrections?: number } = {}) => ({ studentId, name, subteam: "Build", signedUp: true, confirmed: true, intervals, corrections: 0, ...extra });

describe("event spreadsheet tabs", () => {
  it("leaves out tabs that do not apply", () => {
    expect(eventTabs(base).map(t => t.title)).toEqual(["Summary", "Who's going"]);
  });

  it("counts signups and keeps fees out", () => {
    const tabs = eventTabs({ ...base, participants: [person("a", "Ann", "confirmed"), person("b", "Bo", "confirmed", { ready: false, missing: ["Permission form"] }), person("c", "Cy", "waitlist", { missing: ["Signup not confirmed yet"] }), person("d", "Di", "withdrawn")] });
    const summary = new Map(tabs[0].rows.map(r => [r[0], r[1]]));
    expect([summary.get("Signed up"), summary.get("Confirmed"), summary.get("Ready (not counting fees)"), summary.get("Waitlisted"), summary.get("Withdrew"), summary.get("Fee")]).toEqual([3, 2, 1, 1, 1, "See the Money folder"]);
    expect(tabs[1].rows.map(r => r[0])).toEqual(["Student", "Ann", "Bo", "Cy", "Di"]);
    expect(tabs[1].rows[2]).toEqual(["Bo", "Build", "Confirmed", "No", "Permission form"]);
    expect(summary.has("Showed up")).toBe(false);
  });

  it("writes one answer column per question, marking removed questions", () => {
    const tabs = eventTabs({ ...base, questions: [{ id: "q1", prompt: "Shirt size", archived: false }, { id: "q2", prompt: "Diet", archived: true }], participants: [person("a", "Ann", "confirmed", { answers: [{ questionId: "q1", value: "M" }, { questionId: "q2", value: ["Nuts", "Dairy"] }] }), person("b", "Bo", "pending")] });
    const tab = tabs.find(t => t.title === "Question answers")!;
    expect(tab.rows[0]).toEqual(["Student", "Status", "Shirt size", "Diet (removed)"]);
    expect(tab.rows[1]).toEqual(["Ann", "Confirmed", "M", "Nuts; Dairy"]);
    expect(tab.rows[2].slice(2)).toEqual(["", ""]);
  });

  it("adds Mentors, Rooming and Rides only when they apply", () => {
    const tabs = eventTabs({
      ...base, participants: [person("a", "Ann", "confirmed", { independentTravel: true })],
      mentors: [{ name: "Moe", response: "accepted", canDrive: true, needsHotel: null }],
      rooming: [{ student: "Zed", room: "", finalized: false, needsReview: false, requested: true }, { student: "Ann", room: "Room 1", finalized: true, needsReview: false, requested: false }],
      transport: { enabled: true, state: "open", seats: 4, demand: 6, busSeats: 0, open: ["2 more passenger seats are needed."], vehicles: [{ driver: "Dee", vehicle: "Van", seats: 4 }] },
    });
    expect(tabs.map(t => t.title)).toEqual(["Summary", "Who's going", "Mentors", "Rooming", "Rides"]);
    expect(tabs[2].rows[1]).toEqual(["Moe", "Accepted", "Yes", ""]);
    expect(tabs[3].rows[0]).toEqual(["Student", "Room", "Final room", "Needs review", "Status"]);
    expect(tabs[3].rows.slice(1).map(r => [r[0], r[4]])).toEqual([["Ann", "In a room"], ["Zed", "Asked to be assigned"]]);
    expect(tabs[4].rows.map(r => r[0])).toEqual(["Type", "Driver", "Own transport", "Seats available", "Seats needed", "Still open"]);
  });

  it("flags No-show and Walk-in, counts corrections and totals corrected time", () => {
    const tabs = eventTabs({
      ...base, participants: [person("a", "Ann", "confirmed"), person("b", "Bo", "confirmed"), person("c", "Cy", "pending")],
      attendance: { sessionState: "closed", people: [
        clocked("a", "Ann", [{ inAt: T0, outAt: T0 + H }, { inAt: T0 + 2 * H, outAt: T0 + 2.5 * H }], { corrections: 2 }),
        clocked("b", "Bo", []),
        clocked("z", "Zed", [{ inAt: T0, outAt: T0 + H }], { signedUp: false, confirmed: false, corrections: 1 }),
      ] },
    });
    const att = tabs.find(t => t.title === "Attendance")!;
    expect(att.rows[0]).toEqual(["Student", "Subteam", "Signed up", "Clocked in", "Time in", "Time out", "Total hours", "Times fixed by a Coach", "Note"]);
    expect(tabs[0].rows[0]).toEqual(["Detail", "Answer"]);
    expect(att.rows.slice(1).map(r => [r[0], r[2], r[3], r[6], r[7], r[8]])).toEqual([["Ann", "Yes", "Yes", 1.5, 2, ""], ["Bo", "Yes", "No", "", 0, "No-show"], ["Zed", "No", "Yes", 1, 1, "Walk-in"]]);
    const summary = new Map(tabs[0].rows.map(r => [r[0], r[1]]));
    expect([summary.get("Clocked in (any time)"), summary.get("Showed up (1 hour or more)"), summary.get("No-shows"), summary.get("Walk-ins")]).toEqual([2, 2, 1, 1]);
  });

  describe("Who's going with clock-ins", () => {
    const M = 60_000;
    const going = (people: ReturnType<typeof clocked>[]) => {
      const tabs = eventTabs({ ...base, participants: [person("a", "Ann", "confirmed"), person("b", "Bo", "confirmed"), person("c", "Cy", "confirmed"), person("d", "Di", "waitlist")], attendance: { sessionState: "closed", people } });
      return { tabs, rows: tabs.find(t => t.title === "Who's going")!.rows, summary: new Map(tabs[0].rows.map(r => [r[0], r[1]])) };
    };

    it("counts an hour across several clock-ins, not each clock-in alone, and 60 minutes exactly is enough", () => {
      const { rows, summary } = going([
        clocked("a", "Ann", [{ inAt: T0, outAt: T0 + 59 * M }]),
        clocked("b", "Bo", [{ inAt: T0 + 2 * H, outAt: T0 + 2 * H + 30 * M }, { inAt: T0, outAt: T0 + 31 * M }]),
        clocked("c", "Cy", [{ inAt: T0, outAt: T0 + 60 * M }]),
      ]);
      expect(rows[0]).toEqual(["Student", "Subteam", "Status", "Ready (not counting fees)", "What's missing", "Showed up (1 hour or more)", "First clock-in", "Last clock-out"]);
      expect(rows.slice(1).map(r => [r[0], r[5]])).toEqual([["Ann", "No"], ["Bo", "Yes"], ["Cy", "Yes"], ["Di", "No"]]);
      expect(summary.get("Showed up (1 hour or more)")).toBe(2);
    });

    it("counts overlapping clock-ins once, in Who's going and in Total hours", () => {
      // 40 + 40 minutes overlapping by 30 is 50 minutes, not 80.
      const people = [clocked("a", "Ann", [{ inAt: T0, outAt: T0 + 40 * M }, { inAt: T0 + 10 * M, outAt: T0 + 50 * M }])];
      const { tabs, rows } = going(people);
      expect(rows.find(r => r[0] === "Ann")![5]).toBe("No");
      expect(tabs.find(t => t.title === "Attendance")!.rows[1][6]).toBe(0.83);
      // A clock-in inside another adds nothing; a later one adds its own time.
      const more = going([clocked("a", "Ann", [{ inAt: T0, outAt: T0 + 50 * M }, { inAt: T0 + 5 * M, outAt: T0 + 20 * M }, { inAt: T0 + 2 * H, outAt: T0 + 2 * H + 10 * M }])]);
      expect([more.rows.find(r => r[0] === "Ann")![5], more.tabs.find(t => t.title === "Attendance")!.rows[1][6]]).toEqual(["Yes", 1]);
    });

    it("shows the first clock-in and the last clock-out, and leaves them empty for a student who never clocked in", () => {
      const intervals = [{ inAt: T0 + 3 * H, outAt: T0 + 4 * H }, { inAt: T0 + H, outAt: T0 + 2 * H }];
      const { tabs, rows } = going([clocked("b", "Bo", intervals)]);
      const att = tabs.find(t => t.title === "Attendance")!.rows[1];
      const bo = rows.find(r => r[0] === "Bo")!;
      expect([bo[6], bo[7]]).toEqual([att[4], att[5]]);
      expect(bo[6]).not.toBe(bo[7]);
      expect(rows.find(r => r[0] === "Ann")!.slice(5)).toEqual(["No", "", ""]);
    });

    it("says Still clocked in, and stays blank under an hour, while a clock-in is open", () => {
      const open = (studentId: string, name: string, minutes: number) => ({ ...clocked(studentId, name, [{ inAt: T0, outAt: T0 + minutes * M }]), stillIn: true });
      const tabs = eventTabs({ ...base, participants: [person("a", "Ann", "confirmed"), person("b", "Bo", "confirmed")], attendance: { sessionState: "open", people: [open("a", "Ann", 30), open("b", "Bo", 90)] } });
      const rows = tabs.find(t => t.title === "Who's going")!.rows;
      expect(rows.find(r => r[0] === "Ann")!.slice(5)).toEqual(["", when(T0), "Still clocked in"]);
      expect(rows.find(r => r[0] === "Bo")!.slice(5)).toEqual(["Yes", when(T0), "Still clocked in"]);
      // The Attendance tab keeps its columns.
      expect(tabs.find(t => t.title === "Attendance")!.rows[0]).toEqual(["Student", "Subteam", "Signed up", "Clocked in", "Time in", "Time out", "Total hours", "Times fixed by a Coach", "Note"]);
    });

    it("leaves the columns out when the event has no clock-in data", () => {
      const rows = eventTabs({ ...base, participants: [person("a", "Ann", "confirmed")] }).find(t => t.title === "Who's going")!.rows;
      expect(rows[0]).toEqual(["Student", "Subteam", "Status", "Ready (not counting fees)", "What's missing"]);
      expect(rows[1]).toHaveLength(5);
    });
  });

  it("does not call a missing clock-in a No-show while the session is still open", () => {
    const att = eventTabs({ ...base, attendance: { sessionState: "open", people: [clocked("b", "Bo", [])] } }).find(t => t.title === "Attendance")!;
    expect(att.rows[1][8]).toBe("");
  });

  it("counts a shift as worked only when a clock-in overlaps it", () => {
    const shifts = [{ label: "Pit crew", startsAt: T0 + 2 * H, endsAt: T0 + 4 * H, capacity: 3, students: [{ studentId: "a", name: "Ann" }, { studentId: "b", name: "Bo" }, { studentId: "c", name: "Cy" }] }];
    const people = [clocked("a", "Ann", [{ inAt: T0 + 3 * H, outAt: T0 + 5 * H }]), clocked("b", "Bo", [{ inAt: T0, outAt: T0 + 2 * H }])];
    const withClock = eventTabs({ ...base, event: { ...base.event, shiftsEnabled: true }, shifts, attendance: { sessionState: "closed", people } }).find(t => t.title === "Shifts")!;
    expect(withClock.rows[0].slice(-1)).toEqual(["Worked"]);
    expect(withClock.rows[1].slice(3)).toEqual([3, 3, 0, "Ann; Bo; Cy", 1]);
    const without = eventTabs({ ...base, event: { ...base.event, shiftsEnabled: true }, shifts }).find(t => t.title === "Shifts")!;
    expect(without.rows[0]).not.toContain("Worked");
  });
});

describe("event spreadsheet file", () => {
  it("is an Events file named after the event and its date", () => {
    const title = definition.title({ seasonName: "Synthetic 2027", event: { name: "Synthetic Open", startsAt: T0 } });
    expect([definition.folder, definition.scope, definition.ready, title]).toEqual(["events", "event", true, "2027-01-15 Synthetic Open"]);
  });
});
