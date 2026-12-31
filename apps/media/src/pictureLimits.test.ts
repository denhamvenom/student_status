import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StaffRole } from "./access";
import { pictureLimits as copy } from "./copy";
import { draftOfLimits, limitsInWords, readLimits, STANDARD_LIMITS } from "./pictureLimits";
import { Component as Settings } from "./routes/Settings";

// Only the edges are stood in for: the server calls, the signed-in person and the install prompt, which needs a real browser.
const mocks = vi.hoisted(() => ({ role: "admin", query: vi.fn() }));
vi.mock("convex/react", () => ({ usePaginatedQuery: mocks.query, useMutation: () => vi.fn() }));
vi.mock("react-router", () => ({ useOutletContext: () => ({ name: "Alex Example", role: mocks.role }) }));
vi.mock("./session", () => ({ useSignOut: () => vi.fn() }));
vi.mock("./pwa/InstallHelp", () => ({ InstallHelp: () => null }));
vi.mock("./routes/NotificationChoices", () => ({ NotificationChoices: () => null }));
vi.mock("./routes/Accounts", () => ({ Accounts: () => null }));

const person = (name: string, picturesPerHour: number | null, megabytesPerDay: number | null) => ({ userId: name, name, role: "editor", picturesPerHour, megabytesPerDay, revision: 0 });

describe("Settings and picture limits", () => {
  beforeEach(() => { mocks.query.mockReset(); });
  const render = (role: StaffRole) => { mocks.role = role; return renderToStaticMarkup(createElement(Settings)); };

  it.each(["editor", "reviewer"] as const)("gives a %s no section and never asks the Admin query", role => {
    const html = render(role);
    expect(html).not.toContain(copy.heading);
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("shows an Admin the standard limits and one row per person, named for screen readers", () => {
    mocks.query.mockReturnValue({ results: [person("Sam Sample", null, null), person("Robin Sample", 40, null)], status: "Exhausted", loadMore: vi.fn() });
    const html = render("admin");
    expect(html).toContain("A saved picture is the finished picture someone makes for a post. Standard limits: 120 pictures an hour and 250 MB a day.");
    expect(html).toContain("Editor · Standard");
    expect(html).toContain("Editor · 40 pictures an hour, 250 MB a day");
    expect(html).toContain("aria-label=\"Change limits for Sam Sample\"");
    expect(html).not.toContain(copy.empty);
  });

  it("keeps loading available, and calls nobody missing, when a page is empty but more remain", () => {
    mocks.query.mockReturnValue({ results: [], status: "CanLoadMore", loadMore: vi.fn() });
    const html = render("admin");
    expect(html).toContain(copy.showMore);
    expect(html).not.toContain(copy.empty);
  });

  it("says where access is given once the list has ended with nobody in it", () => {
    mocks.query.mockReturnValue({ results: [], status: "Exhausted", loadMore: vi.fn() });
    const html = render("admin");
    expect(html).toContain(copy.empty);
    expect(html).toContain(copy.emptyNote);
    expect(html).not.toContain(copy.showMore);
  });
});

describe("limits in words", () => {
  it.each([
    [null, null, "Standard"],
    [40, 100, "40 pictures an hour, 100 MB a day"],
    [40, null, "40 pictures an hour, 250 MB a day"],
    [1, null, "1 picture an hour, 250 MB a day"],
    [null, 1000, "120 pictures an hour, 1,000 MB a day"],
  ])("%s an hour and %s MB a day", (picturesPerHour, megabytesPerDay, words) => {
    expect(limitsInWords({ picturesPerHour, megabytesPerDay })).toBe(words);
  });
});

describe("the two limit fields", () => {
  const opened = { userId: "sam", revision: 3 };

  it("open with the numbers in force", () => {
    expect(draftOfLimits({ picturesPerHour: null, megabytesPerDay: 900 })).toEqual({ picturesPerHour: "120", megabytesPerDay: "900" });
    expect(STANDARD_LIMITS).toEqual({ picturesPerHour: 120, megabytesPerDay: 250 });
  });

  it.each([
    ["120", "250", null, null],
    [" 40 ", "100", 40, 100],
    ["1", "10", 1, 10],
    ["1000", "5000", 1000, 5000],
    ["120", "300", null, 300],
  ])("saves %s and %s, with a standard number as null", (hourly, daily, picturesPerHour, megabytesPerDay) => {
    expect(readLimits(opened, { picturesPerHour: hourly, megabytesPerDay: daily })).toEqual({ ok: true, args: { userId: "sam", picturesPerHour, megabytesPerDay, expectedRevision: 3 } });
  });

  it("sends the revision the form opened with, not one saved since", () => {
    const live = { userId: "sam", revision: 3 };
    const asOpened = { ...live };
    live.revision = 4; // someone else saves while the form is open
    expect(readLimits(asOpened, { picturesPerHour: "5", megabytesPerDay: "250" })).toMatchObject({ ok: true, args: { expectedRevision: 3 } });
  });

  it.each([
    ["picturesPerHour", "", "Add a number from 1 to 1,000."],
    ["picturesPerHour", "1.5", "Use a whole number from 1 to 1,000."],
    ["picturesPerHour", "0", "Use a whole number from 1 to 1,000."],
    ["picturesPerHour", "1001", "Use a whole number from 1 to 1,000."],
    ["megabytesPerDay", "  ", "Add a number from 10 to 5,000."],
    ["megabytesPerDay", "10.5", "Use a whole number from 10 to 5,000."],
    ["megabytesPerDay", "9", "Use a whole number from 10 to 5,000."],
    ["megabytesPerDay", "5001", "Use a whole number from 10 to 5,000."],
  ] as const)("refuses %s of “%s” at its own field", (field, text, message) => {
    expect(readLimits(opened, { picturesPerHour: "120", megabytesPerDay: "250", [field]: text })).toEqual({ ok: false, problems: { [field]: message } });
  });
});
