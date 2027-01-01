// @vitest-environment node
import { act, createElement, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { getFunctionName, type FunctionReference } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Component as Review } from "./routes/Review";

// The subteam filter and the preview beside the list. The router is the real one, as the fault was in when its address change arrives:
// it is applied after the screen's own state. Each filter's list arrives when the test says so.
const browser = await vi.hoisted(async () => (await import("./testDom")).installDom());

/** A wide screen, keys on the window, and the two lookups the screen makes. */
const keys = await vi.hoisted(async () => {
  const listeners = new Set<(event: object) => void>();
  Object.assign(globalThis.window as unknown as Record<string, unknown>, {
    addEventListener: (type: string, listener: (event: object) => void) => { if (type === "keydown") listeners.add(listener); },
    removeEventListener: (type: string, listener: (event: object) => void) => { if (type === "keydown") listeners.delete(listener); },
    matchMedia: (query: string) => ({ matches: query === "(min-width:1200px)", addEventListener: () => {}, removeEventListener: () => {} }),
  });
  const element = Object.getPrototypeOf((globalThis.document as unknown as { createElement: (name: string) => object }).createElement("div")) as object;
  Object.defineProperty(element, "querySelector", { value: () => null, configurable: true });
  return listeners;
});

const server = vi.hoisted(() => {
  const answers = new Map<string, unknown>();
  const listeners = new Set<() => void>();
  const mutations = new Map<string, ReturnType<typeof vi.fn>>();
  let version = 0;
  return {
    answers, mutations,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    version: () => version,
    push(name: string, value: unknown) { answers.set(name, value); version += 1; for (const listener of listeners) listener(); },
    mutation(name: string) {
      if (!mutations.has(name)) mutations.set(name, vi.fn(() => Promise.resolve(null)));
      return mutations.get(name)!;
    },
  };
});

vi.mock("convex/react", () => {
  const useAnswer = (name: string) => {
    useSyncExternalStore(server.subscribe, server.version);
    return server.answers.get(name);
  };
  return {
    useQuery: (query: FunctionReference<"query">, args: { postId: string }) => useAnswer(`${getFunctionName(query)} ${args.postId}`),
    usePaginatedQuery: (query: FunctionReference<"query">, args: { teamLabel?: string }) => {
      const results = useAnswer(args.teamLabel ? `${getFunctionName(query)} ${args.teamLabel}` : getFunctionName(query)) as unknown[] | undefined;
      return { results: results ?? [], status: results ? "Exhausted" : "LoadingFirstPage", loadMore: () => {} };
    },
    useConvexConnectionState: () => ({ hasEverConnected: true, isWebSocketConnected: true }),
    useMutation: (mutation: FunctionReference<"mutation">) => server.mutation(getFunctionName(mutation)),
    useAction: () => () => Promise.resolve(null),
  };
});

type Node = ReturnType<typeof browser.document.createElement>;
let host: Node;
let root: Root;
const NOON = Date.UTC(2026, 11, 15, 18);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOON);
  host = browser.document.createElement("div");
  browser.document.body.appendChild(host);
  root = createRoot(host as unknown as Element);
  for (const id of ["p1", "p2", "p9"]) server.answers.set(`media/review:get ${id}`, detail(id));
  server.answers.set("media/review:queue", [row("p1"), row("p2")]);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  browser.document.body.removeChild(host);
  server.answers.clear();
  server.mutations.clear();
  vi.useRealTimers();
});

/** p9 is the Build team's, the others are not. */
const teamOf = (id: string) => (id === "p9" ? "Build" : "Electrical");
const row = (id: string) => ({
  id, revision: 2, title: `Title ${id}`, type: "post", platforms: ["instagram"], plannedAt: null, submittedAt: NOON - 1000, authorName: "Jordan Kim",
  authorTeamLabel: teamOf(id), mine: false, maySelfApprove: false, itemCount: 1, picture: null, flags: [],
});
const detail = (id: string) => ({
  id, status: "pending", revision: 2, mine: false, maySelfApprove: false, title: `Title ${id}`, authorName: "Jordan Kim", authorTeamLabel: teamOf(id), submittedAt: NOON - 1000,
  type: "post", platforms: ["instagram"], plannedAt: null, instagramText: "Go Venom", facebookText: null, event: null, tags: [], items: [], flags: [], decisions: [],
});

const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(1); });
const open = async (address: string) => {
  const router = createMemoryRouter([{ path: "/review", element: createElement(Review) }], { initialEntries: [address] });
  await act(async () => { root.render(createElement(RouterProvider, { router })); });
  await settle();
};
const arrives = (name: string, value: unknown) => act(async () => { server.push(name, value); });
const all = (node: Node, matches: (child: Node) => boolean): Node[] => node.childNodes.flatMap(child => [...(child.nodeType === 1 && matches(child) ? [child] : []), ...all(child, matches)]);
const pane = () => all(host, node => node.getAttribute("class") === "rq-pane").map(node => node.textContent).join("");
const click = async (words: string) => {
  const [found] = all(host, node => node.nodeName === "BUTTON" && node.textContent === words);
  if (!found) throw new Error(`No button "${words}" in: ${host.textContent}`);
  await act(async () => { found.fire("click"); });
  await settle();
};
const press = async (key: string) => {
  await act(async () => { for (const listener of [...keys]) listener({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, defaultPrevented: false, preventDefault: () => {} }); });
  await settle();
};

describe("the preview after the subteam filter changes", () => {
  it("shows nothing from another subteam, while the new list loads and once it is empty, and A does nothing", async () => {
    await open("/review");
    expect(pane()).toContain("Title p1");

    await click("Build");
    expect(pane()).not.toContain("Title p1");

    await arrives("media/review:queue Build", []);
    expect(pane()).toBe("");
    expect(host.textContent).toContain("Nothing to review");
    await press("a");
    expect(server.mutation("media/review:approve")).not.toHaveBeenCalled();
  });

  it("opens the first post of the chosen subteam’s own list once it arrives", async () => {
    await open("/review");
    await click("Build");
    await arrives("media/review:queue Build", [row("p9")]);
    expect(pane()).toContain("Title p9");
    expect(pane()).not.toContain("Title p1");
  });

  it("opens only a post of the subteam named in the address", async () => {
    await open("/review?team=Build");
    expect(pane()).toBe("");
    await arrives("media/review:queue Build", [row("p9")]);
    expect(pane()).toContain("Title p9");
  });

  it("opens the first post of the whole list on going back to All, not the subteam’s", async () => {
    server.answers.set("media/review:queue", [row("p1"), row("p9")]);
    server.answers.set("media/review:queue Build", [row("p9")]);
    await open("/review?team=Build");
    expect(pane()).toContain("Title p9");

    await click("All");
    expect(pane()).toContain("Title p1");
  });

  it("does not reopen, under another subteam, the post whose decision is undone", async () => {
    server.mutation("media/review:approve").mockResolvedValue([{ postId: "p1", ok: true, reviewId: "review-p1" }]);
    server.mutation("media/review:undo").mockResolvedValue([{ reviewId: "review-p1", ok: true, postId: "p1" }]);
    await open("/review");
    await press("a");
    await click("Build");
    await arrives("media/review:queue Build", [row("p9")]);

    await press("z");
    expect(server.mutation("media/review:undo")).toHaveBeenCalled();
    expect(pane()).toContain("Title p9");
    expect(pane()).not.toContain("Title p1");
  });
});
