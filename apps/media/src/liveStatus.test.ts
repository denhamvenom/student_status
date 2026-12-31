// @vitest-environment node
import { act, createElement, useSyncExternalStore, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName, type FunctionReference } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Bell } from "./bell/Bell";
import { Component as Calendar } from "./routes/Calendar";
import { Component as Mine } from "./routes/Mine";

// Each screen is mounted once. A later answer from a query is pushed to it, as Convex does, and the screen must show it without being mounted again.
const browser = await vi.hoisted(async () => (await import("./testDom")).installDom());

// Only the edges are stood in for: the server's answers, the address and the signed-in person.
const server = vi.hoisted(() => {
  const answers = new Map<string, unknown>();
  const listeners = new Set<() => void>();
  let version = 0;
  return {
    answers,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    version: () => version,
    push(name: string, value: unknown) { answers.set(name, value); version += 1; for (const listener of listeners) listener(); },
    reset() { answers.clear(); listeners.clear(); },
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
  };
});
vi.mock("react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => createElement("a", { href: to }, children),
  useOutletContext: () => ({ name: "Alex Example", role: "editor" }),
  useSearchParams: () => [new URLSearchParams("view=list&day=2026-12-15"), () => {}],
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
