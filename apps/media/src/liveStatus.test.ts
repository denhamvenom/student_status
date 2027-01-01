// @vitest-environment node
import { readFileSync } from "node:fs";
import { act, createElement, useSyncExternalStore, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName, type FunctionReference } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Bell } from "./bell/Bell";
import { Component as Calendar } from "./routes/Calendar";
import { Component as Compose } from "./routes/Compose";
import { Component as Mine } from "./routes/Mine";

// Each screen is mounted once. A later answer from a query is pushed to it, as Convex does, and the screen must show it without being mounted again.
const browser = await vi.hoisted(async () => (await import("./testDom")).installDom());

// Only the edges are stood in for: the server's answers, the address and the signed-in person.
const server = vi.hoisted(() => {
  const answers = new Map<string, unknown>();
  const listeners = new Set<() => void>();
  let version = 0;
  const address = { search: "view=list&day=2026-12-15" };
  const person = { role: "editor" };
  return {
    answers,
    address,
    person,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    version: () => version,
    push(name: string, value: unknown) { answers.set(name, value); version += 1; for (const listener of listeners) listener(); },
    reset() { answers.clear(); listeners.clear(); address.search = "view=list&day=2026-12-15"; person.role = "editor"; },
  };
});

vi.mock("convex/react", () => {
  const useAnswer = (query: FunctionReference<"query">) => {
    useSyncExternalStore(server.subscribe, server.version);
    return server.answers.get(getFunctionName(query));
  };
  return {
    useQuery: (query: FunctionReference<"query">) => useAnswer(query),
    useQueries: (queries: Record<string, { query: FunctionReference<"query"> }>) => {
      useSyncExternalStore(server.subscribe, server.version);
      return Object.fromEntries(Object.entries(queries).map(([key, { query }]) => [key, server.answers.get(getFunctionName(query))]));
    },
    usePaginatedQuery: (query: FunctionReference<"query">) => ({ results: useAnswer(query) ?? [], status: "Exhausted", loadMore: () => {} }),
    useConvexConnectionState: () => ({ hasEverConnected: true, isWebSocketConnected: true }),
    useMutation: () => () => Promise.resolve(null),
    useConvex: () => ({ action: () => Promise.resolve(null) }),
  };
});
vi.mock("react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => createElement("a", { href: to }, children),
  useOutletContext: () => ({ name: "Alex Example", role: server.person.role }),
  useSearchParams: () => {
    useSyncExternalStore(server.subscribe, server.version);
    return [new URLSearchParams(server.address.search), (next: Record<string, string>) => { server.address.search = new URLSearchParams(next).toString(); server.push("address", null); }];
  },
  useLocation: () => ({ pathname: "/mine", search: "", hash: "", state: null }),
  useNavigate: () => () => {},
}));

let host: ReturnType<typeof browser.document.createElement>;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 11, 15, 18));
  host = browser.document.createElement("div");
  browser.document.body.appendChild(host);
  root = createRoot(host as unknown as Element);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  browser.document.body.removeChild(host);
  server.reset();
  vi.useRealTimers();
});

const mount = (element: ReactNode) => act(async () => { root.render(element); });
const arrives = (name: string, value: unknown) => act(async () => { server.push(name, value); });
const shows = () => host.textContent;
type Node = ReturnType<typeof browser.document.createElement>;
const all = (node: Node, matches: (child: Node) => boolean): Node[] => node.childNodes.flatMap(child => [...(matches(child) ? [child] : []), ...all(child, matches)]);
/** The posts of the calendar, without the filter above them, which names every status. */
const listed = () => all(host, child => child.getAttribute("class") === "cal-days").map(node => node.textContent).join("");

const onCalendar = (status: string) => ({ view: "limited", title: "Meet the drive team", type: "post", platforms: ["instagram"], status, time: Date.UTC(2026, 11, 20, 15) });
const mine = (status: string, extra: object = {}) => ({ id: "p1", type: "post", title: "Meet the drive team", status, platforms: ["instagram"], plannedAt: null, submittedAt: null, updatedAt: Date.now(), revision: 1, eventName: null, itemCount: 0, picture: null, ...extra });

describe("a status change that arrives from the server", () => {
  it("changes the calendar, and a failed post of another’s says only Failed", async () => {
    const answer = (status: string) => ({ posts: [onCalendar(status)], events: [], truncated: false });
    server.answers.set("media/calendar:range", answer("pending"));
    server.answers.set("media/events:forMedia", []);
    await mount(createElement(Calendar));
    expect(listed()).toContain("In review");

    await arrives("media/calendar:range", answer("approved"));
    expect(listed()).toContain("Approved");
    expect(listed()).not.toContain("In review");

    await arrives("media/calendar:range", answer("failed"));
    expect(listed()).toBe("Sun, Dec 20Meet the drive team9:00 am · Post · InstagramFailed");
    // Nothing of why, and nothing to open it with.
    expect(all(host, child => child.nodeName === "A")).toEqual([]);
  });

  it("changes My posts, and shows what the Reviewer wrote when a post comes back", async () => {
    server.answers.set("media/posts:listMine", [mine("pending")]);
    await mount(createElement(Mine));
    expect(shows()).toContain("In review");

    await arrives("media/posts:listMine", [mine("changes", { feedback: { decision: "changes", note: "Name the sponsor.", at: Date.now(), byName: "Ms. Alvarez" } })]);
    expect(shows()).toContain("Needs changes");
    expect(shows()).toContain("Ms. Alvarez asked for changes");
    expect(shows()).toContain("“Name the sponsor.”");
    expect(shows()).not.toContain("In review");
  });

  it("moves a post of My posts from To do to Submitted, with Fix this only while it needs changes", async () => {
    server.answers.set("media/posts:listMine", [mine("changes")]);
    await mount(createElement(Mine));
    const groups = () => all(host, child => child.nodeName === "H2").map(node => node.textContent);
    expect(groups()).toEqual(["To do"]);
    expect(shows()).toContain("Fix this");

    await arrives("media/posts:listMine", [mine("pending"), mine("draft", { id: "p2" })]);
    expect(groups()).toEqual(["To do", "Submitted"]);
    expect(shows()).not.toContain("Fix this");

    await arrives("media/posts:listMine", [mine("pending")]);
    expect(groups()).toEqual(["Submitted"]);
  });

  it("keeps one gold action on My posts: the first Fix this, with New post quiet and its phone button gone", async () => {
    server.answers.set("media/posts:listMine", [mine("draft"), mine("changes", { id: "p2" }), mine("changes", { id: "p3" })]);
    await mount(createElement(Mine));
    const fixes = () => all(host, child => (child.getAttribute?.("class") ?? "").includes("mine-fix")).map(node => node.getAttribute("class"));
    expect(fixes()).toEqual(["btn primary mine-fix", "btn mine-fix"]);

    await arrives("media/posts:listMine", [mine("draft")]);
    expect(fixes()).toEqual([]);

    // New post is the shell's, outside this screen: the stylesheet is what steps it back. There is no layout here, so the rules are read.
    const css = readFileSync(new URL("./index.css", import.meta.url), "utf8");
    expect(css).toMatch(/body:has\([^)]*\.mine-fix[^)]*\) \.topbar \.new-post\.primary \{ background: var\(--surface\)/);
    // The phone's round button stays, without the gold. Only chosen files take it away.
    expect(css).toMatch(/body:has\(\.mine-fix\) \.fab \{ background: var\(--surface\); color: var\(--text\);/);
    expect(css).toMatch(/body:has\(\.selbar\) \.fab \{ display: none; \}/);
    expect(css).not.toMatch(/mine-fix[^{}]*\.fab \{ display: none/);
  });

  it.each([
    ["week", "draft", "Only your own drafts show here."], ["month", "draft", "Only your own drafts show here."], ["list", "draft", "Only your own drafts show here."],
    ["week", "changes", "Only your own posts that need changes show here."], ["month", "changes", "Only your own posts that need changes show here."], ["list", "changes", "Only your own posts that need changes show here."],
  ])("says in the %s view that the %s filter shows only your own, with and without one in range", async (view, status, words) => {
    server.address.search = `view=${view}&day=2026-12-15&status=${status}`;
    server.answers.set("media/calendar:range", { posts: [], events: [], truncated: false });
    server.answers.set("media/events:forMedia", []);
    await mount(createElement(Calendar));
    expect(shows()).toContain(words);

    await arrives("media/calendar:range", { posts: [onCalendar(status)], events: [], truncated: false });
    expect(shows()).toContain(words);
  });

  it("says it to a Reviewer in the month view too, whose own posts are no exception", async () => {
    server.person.role = "reviewer";
    server.address.search = "view=month&day=2026-12-15&status=changes";
    server.answers.set("media/calendar:range", { posts: [], events: [], truncated: false });
    server.answers.set("media/events:forMedia", []);
    await mount(createElement(Calendar));
    expect(shows()).toContain("Only your own posts that need changes show here.");
  });

  it("says nothing about your own posts under the other filters", async () => {
    server.answers.set("media/calendar:range", { posts: [onCalendar("pending")], events: [], truncated: false });
    server.answers.set("media/events:forMedia", []);
    for (const status of ["all", "pending"]) {
      server.address.search = `view=list&day=2026-12-15&status=${status}`;
      await mount(createElement(Calendar));
      expect(shows()).not.toContain("Only your own");
    }
  });

  it("says Rejected to the author of a rejected post, and Canceled of one they canceled", async () => {
    server.answers.set("media/posts:listMine", [mine("cancelled")]);
    await mount(createElement(Mine));
    expect(shows()).toContain("Canceled");
    expect(shows()).not.toContain("Rejected");

    await arrives("media/posts:listMine", [mine("cancelled", { feedback: { decision: "rejected", note: "Not this one.", at: Date.now(), byName: "Ms. Alvarez" } })]);
    expect(shows()).toContain("Rejected");
    expect(shows()).not.toContain("Canceled");
  });

  it("tells the author of a rejected post what to do, on the post itself", async () => {
    const postId = "jd7a4k2m9x8c1v5b3n6q0w2e4r7t9y1u";
    server.address.search = `post=${postId}`;
    server.answers.set("media/posts:get", {
      ...mine("cancelled", { id: postId }), mine: true, authorTeamLabel: null, caption: "Go team", facebookCaption: null, captionTemplateId: null, event: null, sponsor: null, tags: [], items: [],
      feedback: { decision: "rejected", note: "Not this one.", at: Date.now(), byName: "Ms. Alvarez" },
    });
    await mount(createElement(Compose));
    expect(shows()).toContain("This post was rejected. To try again, start a new post.");
    expect(shows()).toContain("Ms. Alvarez rejected this post");
    expect(shows()).not.toContain("Canceled");
  });

  it("presses a count of the calendar, and a second press shows every post again", async () => {
    server.answers.set("media/calendar:range", { posts: [onCalendar("pending"), { ...onCalendar("approved"), title: "Pit crew" }], events: [], truncated: false });
    server.answers.set("media/events:forMedia", []);
    await mount(createElement(Calendar));
    const count = () => all(host, child => child.nodeName === "BUTTON" && child.textContent === "1 in review")[0];
    const press = () => act(async () => {
      const node = count();
      const props = Object.entries(node).find(([key]) => key.startsWith("__reactProps"));
      (props?.[1] as { onClick: () => void }).onClick();
    });
    expect(count().getAttribute("aria-pressed")).toBe("false");

    await press();
    expect(count().getAttribute("aria-pressed")).toBe("true");
    expect(listed()).not.toContain("Pit crew");

    await press();
    expect(count().getAttribute("aria-pressed")).toBe("false");
    expect(listed()).toContain("Pit crew");
  });

  it("writes a timed event’s time in the list, and no time for one that takes all day", async () => {
    const event = (name: string, allDay: boolean) => ({ _id: name, name, startsAt: Date.UTC(2026, 11, 20, 15), endsAt: Date.UTC(2026, 11, 20, 17), allDay });
    server.answers.set("media/calendar:range", { posts: [], events: [event("Build day", false), event("Travel", true)], truncated: false });
    server.answers.set("media/events:forMedia", []);
    await mount(createElement(Calendar));
    expect(listed()).toContain("Build day · 9:00 am");
    expect(listed()).toContain("Travel");
    expect(listed()).not.toContain("Travel ·");
  });

  it("changes the bell’s count and its name", async () => {
    server.answers.set("media/notifications:unreadCount", { count: 0, more: false });
    await mount(createElement(Bell));
    const button = () => host.childNodes[0].childNodes[0];
    expect(button().getAttribute("aria-label")).toBe("Notifications");

    await arrives("media/notifications:unreadCount", { count: 2, more: false });
    expect(button().getAttribute("aria-label")).toBe("Notifications, 2 unread");
    expect(shows()).toBe("2");
  });
});
