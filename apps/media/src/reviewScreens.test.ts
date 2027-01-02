// @vitest-environment node
import { readFileSync } from "node:fs";
import { act, createElement, useSyncExternalStore, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName, type FunctionReference } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useShortcutSetting } from "./review/keys";
import { Component as Review } from "./routes/Review";
import { Component as ReviewPost } from "./routes/ReviewPost";

// The two review screens, mounted as in liveStatus.test.ts: the real screens, with stand-ins only for the server, the address and the window.
const browser = await vi.hoisted(async () => (await import("./testDom")).installDom());

/** What the shared stand-in lacks and these screens use: keys on the window, a few lookups, and a <dialog>. */
const extra = await vi.hoisted(async () => {
  const keys = new Set<(event: object) => void>();
  const wide = { pane: false, phone: false };
  const screen = globalThis.window as unknown as Record<string, unknown>;
  Object.assign(screen, {
    addEventListener: (type: string, listener: (event: object) => void) => { if (type === "keydown") keys.add(listener); },
    removeEventListener: (type: string, listener: (event: object) => void) => { if (type === "keydown") keys.delete(listener); },
    matchMedia: (query: string) => ({ matches: query === "(min-width:1200px)" ? wide.pane : query === "(max-width:860px)" ? wide.phone : false, addEventListener: () => {}, removeEventListener: () => {} }),
    scrollTo: () => {},
  });
  type Node = { childNodes: Node[]; attributes: Map<string, string>; fire: (type: string) => void };
  const doc = globalThis.document as unknown as Record<string, unknown> & { createElement: (name: string) => object };
  const find = (node: Node, matches: (child: Node) => boolean): Node | null => {
    for (const child of node.childNodes) {
      if (child.attributes && matches(child)) return child;
      const inner = find(child, matches);
      if (inner) return inner;
    }
    return null;
  };
  const select = (node: Node, selector: string): Node | null => {
    if (selector === "dialog[open]") return find(node, child => (child as unknown as { nodeName: string }).nodeName === "DIALOG" && child.attributes.has("open"));
    const [, name, value] = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(selector) ?? [];
    return find(node, child => child.attributes.has(name) && (value === undefined || child.attributes.get(name) === value));
  };
  const element = Object.getPrototypeOf(doc.createElement("div")) as object;
  Object.defineProperties(element, {
    querySelector: { value(this: Node, selector: string) { return select(this, selector); }, configurable: true },
    open: { get(this: Node) { return this.attributes.has("open"); }, set(this: Node, open: boolean) { if (open) this.attributes.set("open", ""); else this.attributes.delete("open"); }, configurable: true },
    showModal: { value(this: Node) { this.attributes.set("open", ""); }, configurable: true },
    close: { value(this: Node) { this.attributes.delete("open"); this.fire("close"); }, configurable: true },
  });
  doc.getElementById = (id: string) => select(doc as unknown as Node, `[id="${id}"]`);
  return { keys, wide };
});

const server = vi.hoisted(() => {
  const answers = new Map<string, unknown>();
  const listeners = new Set<() => void>();
  const asked = new Map<string, Array<Record<string, unknown>>>();
  const mutations = new Map<string, ReturnType<typeof vi.fn>>();
  const address = { postId: "p1" };
  let version = 0;
  const changed = () => { version += 1; for (const listener of listeners) listener(); };
  return {
    answers, asked, mutations, address,
    navigate: vi.fn(),
    loadMore: vi.fn(),
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    version: () => version,
    push(name: string, value: unknown) { answers.set(name, value); changed(); },
    mutation(name: string) {
      if (!mutations.has(name)) mutations.set(name, vi.fn(() => Promise.resolve(null)));
      return mutations.get(name)!;
    },
  };
});

vi.mock("convex/react", () => {
  const useAnswer = (query: FunctionReference<"query">, args: Record<string, unknown>) => {
    useSyncExternalStore(server.subscribe, server.version);
    const name = getFunctionName(query);
    const asked = server.asked.get(name) ?? [];
    if (JSON.stringify(asked.at(-1)) !== JSON.stringify(args)) server.asked.set(name, [...asked, args]);
    return server.answers.get(args.postId ? `${name} ${String(args.postId)}` : name);
  };
  return {
    useQuery: (query: FunctionReference<"query">, args: Record<string, unknown>) => useAnswer(query, args),
    usePaginatedQuery: (query: FunctionReference<"query">, args: Record<string, unknown>) => {
      const answer = useAnswer(query, args) as unknown[] | { results: unknown[]; status: string } | undefined;
      const { results, status } = Array.isArray(answer) || answer === undefined ? { results: answer ?? [], status: "Exhausted" } : answer;
      return { results, status, loadMore: server.loadMore };
    },
    useConvexConnectionState: () => ({ hasEverConnected: true, isWebSocketConnected: true }),
    useMutation: (mutation: FunctionReference<"mutation">) => server.mutation(getFunctionName(mutation)),
    useAction: () => () => Promise.resolve(null),
  };
});
vi.mock("react-router", () => {
  const search = [new URLSearchParams(), () => {}];
  return {
    Link: ({ to, children, className }: { to: string; children: ReactNode; className?: string }) => createElement("a", { href: to, className }, children),
    useSearchParams: () => search,
    useNavigate: () => server.navigate,
    useParams: () => ({ postId: server.address.postId }),
  };
});

type Node = ReturnType<typeof browser.document.createElement>;
let host: Node;
let root: Root;
/** Noon on Tuesday, December 15, 2026, Central. */
const NOON = Date.UTC(2026, 11, 15, 18);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOON);
  host = browser.document.createElement("div");
  browser.document.body.appendChild(host);
  root = createRoot(host as unknown as Element);
  useShortcutSetting.setState({ on: true });
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  browser.document.body.removeChild(host);
  server.answers.clear();
  server.asked.clear();
  server.mutations.clear();
  server.address.postId = "p1";
  server.navigate.mockClear();
  server.loadMore.mockClear();
  extra.wide.pane = false;
  extra.wide.phone = false;
  vi.useRealTimers();
});

const row = (id: string, more: object = {}) => ({
  id, revision: 2, title: `Title ${id}`, type: "post", platforms: ["instagram"], plannedAt: null, submittedAt: NOON - 1000, authorName: "Jordan Kim",
  authorTeamLabel: null, mine: false, maySelfApprove: false, itemCount: 1, picture: null, flags: [], ...more,
});
const detail = (id: string, more: object = {}) => ({
  id, status: "pending", revision: 2, mine: false, maySelfApprove: false, title: `Title ${id}`, authorName: "Jordan Kim", authorTeamLabel: null, submittedAt: NOON - 1000,
  type: "post", platforms: ["instagram"], plannedAt: null, instagramText: "Go Venom", facebookText: null, event: null, tags: [], items: [], flags: [], decisions: [], ...more,
});

const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(1); });
const later = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const mount = async (element: ReactNode) => { await act(async () => { root.render(element); }); await settle(); };
const arrives = (name: string, value: unknown) => act(async () => { server.push(name, value); });
const shows = () => host.textContent;
const all = (node: Node, matches: (child: Node) => boolean): Node[] => node.childNodes.flatMap(child => [...(child.nodeType === 1 && matches(child) ? [child] : []), ...all(child, matches)]);
const buttons = (words: string) => all(host, node => node.nodeName === "BUTTON" && (node.getAttribute("aria-label") ?? node.textContent) === words);
const button = (words: string) => {
  const [found] = buttons(words);
  if (!found) throw new Error(`No button "${words}" in: ${shows()}`);
  return found;
};
const click = async (node: Node) => { await act(async () => { node.fire("click"); }); await settle(); };
const press = async (key: string) => {
  await act(async () => { for (const listener of [...extra.keys]) listener({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, defaultPrevented: false, preventDefault: () => {} }); });
  await settle();
};
/** A request that answers when the test says so. */
function held(name: string) {
  let answer!: (value: unknown) => void;
  server.mutation(name).mockImplementation(() => new Promise(resolve => { answer = resolve; }));
  return (value: unknown) => act(async () => { answer(value); });
}
const approved = (postId: string) => ({ postId, ok: true, reviewId: `review-${postId}` });

describe("the review queue", () => {
  it("shows a change that arrives from the server without a reload", async () => {
    server.answers.set("media/review:queue", [row("p1"), row("p2")]);
    await mount(createElement(Review));
    expect(shows()).toContain("Title p1");

    await arrives("media/review:queue", [row("p2", { flags: ["media_unusable"] })]);
    expect(shows()).not.toContain("Title p1");
    expect(shows()).toContain("It isn’t ready to post.");
  });

  it("names the posts a bulk approve did not approve, and offers Undo for the rest", async () => {
    server.answers.set("media/review:queue", [row("p1"), row("p2")]);
    server.mutation("media/review:approve").mockResolvedValue([approved("p1"), { postId: "p2", ok: false, reason: "changed" }]);
    await mount(createElement(Review));
    for (const box of all(host, node => node.nodeName === "INPUT")) await click(box);
    await click(button("Approve 2 posts"));
    expect(shows()).toContain("Not approved“Title p2”: It changed since you opened it. Open it again, then decide.");
    expect(shows()).toContain("Approved 1 post");
    expect(buttons("Undo")).toHaveLength(1);
  });

  it("keeps a flagged post that was ticked by hand when Select all adds the others", async () => {
    server.answers.set("media/review:queue", [row("p1", { flags: ["media_unusable"] }), row("p2"), row("p3")]);
    await mount(createElement(Review));
    await click(all(host, node => node.nodeName === "INPUT")[0]);
    await click(button("Select all"));
    expect(shows()).toContain("3 selected");
    expect(button("Approve 3 posts")).toBeDefined();
    expect(shows()).not.toContain("Not selected");
  });

  it("names no key on a row’s buttons, and A acts on the open post", async () => {
    extra.wide.pane = true;
    server.answers.set("media/review:queue", [row("p1"), row("p2")]);
    server.answers.set("media/review:get p1", detail("p1"));
    await mount(createElement(Review));
    const onRow = button("Approve “Title p1”");
    expect([onRow.getAttribute("title"), onRow.getAttribute("aria-keyshortcuts")]).toEqual(["Approve", null]);
    expect(button("Approve").getAttribute("title")).toBe("Approve · A");

    await press("a");
    expect(server.mutation("media/review:approve")).toHaveBeenCalledWith({ posts: [{ postId: "p1", expectedRevision: 2 }] });
  });

  it("fetches the next page by itself once the loaded one is all decided", async () => {
    server.answers.set("media/review:queue", { results: [row("p1")], status: "CanLoadMore" });
    await mount(createElement(Review));
    expect(server.loadMore).not.toHaveBeenCalled();
    await arrives("media/review:queue", { results: [], status: "CanLoadMore" });
    expect(server.loadMore).toHaveBeenCalledWith(20);
    expect(shows()).not.toContain("Show more posts");
  });

  it("asks about the same moment all day, and about a new one once the Central day changes", async () => {
    // A minute before midnight in Central.
    vi.setSystemTime(Date.UTC(2026, 11, 16, 5, 59));
    server.answers.set("media/review:queue", [row("p1")]);
    await mount(createElement(Review));
    const times = () => server.asked.get("media/review:queue")!.map(args => args.now as number);
    await later(40_000);
    expect(times()).toHaveLength(1);
    await later(40_000);
    expect(times()).toHaveLength(2);
    expect(times()[1]).toBeGreaterThanOrEqual(Date.UTC(2026, 11, 16, 6));
    await later(60 * 60_000);
    expect(times()).toHaveLength(2);
  });
});

/** Opens the dialog of Request changes, writes the note and sends it. */
async function requestChanges() {
  await click(button("Request changes"));
  const [field] = all(host, node => node.nodeName === "TEXTAREA");
  const props = Object.entries(field).find(([key]) => key.startsWith("__reactProps"))![1] as { onChange: (event: object) => void };
  await act(async () => { props.onChange({ target: { value: "Name the sponsor." } }); });
  const [form] = all(host, node => node.nodeName === "FORM");
  await act(async () => { form.fire("submit"); });
  await settle();
}

describe("the words after Request changes", () => {
  beforeEach(() => { server.mutation("media/review:requestChanges").mockResolvedValue({ reviewId: "review-p1" }); });

  it("name the post on the Review queue", async () => {
    extra.wide.pane = true;
    server.answers.set("media/review:queue", [row("p1"), row("p2")]);
    server.answers.set("media/review:get p1", detail("p1"));
    server.answers.set("media/review:get p2", detail("p2"));
    await mount(createElement(Review));
    await requestChanges();
    expect(shows()).toContain("Requested changes on “Title p1”");
  });

  it("name the post on the next screen, carried over from Review post", async () => {
    server.answers.set("media/review:queue", [row("p1"), row("p2")]);
    server.answers.set("media/review:get p1", detail("p1"));
    await mount(createElement(ReviewPost));
    await requestChanges();
    expect(server.navigate).toHaveBeenCalledWith("/review/p2", { replace: true });

    await act(async () => { root.render(createElement(Review)); });
    await later(5);
    expect(shows()).toContain("Requested changes on “Title p1”");
  });
});

it("keeps the bar with the chosen posts in view on a wide screen, clear of the row that has the keyboard", () => {
  // There is no layout here, so the rules are read; how it looks is checked in a browser.
  const css = readFileSync(new URL("./index.css", import.meta.url), "utf8");
  expect(css).toMatch(/@media \(min-width: 861px\) \{\s*\.rq-bulk \{ position: sticky; top: \d+px; z-index: \d+;/);
  expect(css).toMatch(/html:has\(\.rq-bulk\) \{ scroll-padding-top: \d+px; \}/);
});

it("keeps the preview’s title below the page header at the end of the queue, with and without the update bar", () => {
  // The preview stops where the page's bottom room starts. Taller than the rest of the screen, it is pushed up under the header.
  const css = readFileSync(new URL("./index.css", import.meta.url), "utf8");
  const px = (rule: RegExp) => Number(rule.exec(css)?.[1]);
  const top = px(/\.rq-pane \{ position: sticky; top: (\d+)px;/);
  expect(px(/\.rq-pane \{[^}]*max-height: calc\(100vh - (\d+)px\)/)).toBeGreaterThanOrEqual(top + px(/\n\.content \{ padding: 32px 32px (\d+)px;/));
  expect(px(/\nbody:has\(\.update-bar\) \.rq-pane \{ max-height: calc\(100vh - (\d+)px\); \}/)).toBeGreaterThanOrEqual(top + px(/\nbody:has\(\.update-bar\) \.content \{ padding-bottom: (\d+)px; \}/));
});

const OWN_MAY = "This is your post. You can approve it yourself or leave it for another Reviewer.";
const OWN_MAY_NOT = "This is your post. Another Reviewer has to review it.";
const dialogsOpen = () => all(host, node => node.nodeName === "DIALOG").length;
const boxes = () => all(host, node => node.nodeName === "INPUT");

describe("one’s own post", () => {
  const mine = (more: object = {}) => ({ mine: true, maySelfApprove: true, ...more });
  /** The queue with one post of one's own, open on Review post, or beside the list on a wide screen. */
  const open = (more: object) => {
    server.answers.set("media/review:queue", [row("p1", more), row("p2")]);
    server.answers.set("media/review:get p1", detail("p1", more));
    server.mutation("media/review:approve").mockResolvedValue([approved("p1")]);
  };

  it.each([["on Review post", ReviewPost, false], ["in the preview of the queue", Review, true]] as const)("has the normal Approve and no way to send it back or reject it, %s", async (_where, screen, pane) => {
    extra.wide.pane = pane;
    open(mine());
    await mount(createElement(screen));
    expect(shows()).toContain(OWN_MAY);
    expect(button("Approve").getAttribute("title")).toBe("Approve · A");
    // The other post's row is still in the queue; only the own post's buttons count.
    expect([buttons("Request changes"), buttons("Reject"), buttons("Request changes on “Title p1”"), buttons("Reject “Title p1”"), buttons("Approve your own post")]).toEqual([[], [], [], [], []]);

    await press("r");
    expect(dialogsOpen()).toBe(0);
    await press("a");
    expect(server.mutation("media/review:approve")).toHaveBeenCalledWith({ posts: [{ postId: "p1", expectedRevision: 2 }] });
    expect(dialogsOpen()).toBe(0);
  });

  it("is approved by the button at once, with no reason asked", async () => {
    open(mine());
    await mount(createElement(ReviewPost));
    await click(button("Approve"));
    expect(dialogsOpen()).toBe(0);
    expect(server.mutation("media/review:approve")).toHaveBeenCalledWith({ posts: [{ postId: "p1", expectedRevision: 2 }] });
    expect(server.navigate).toHaveBeenLastCalledWith("/review/p2", { replace: true });
  });

  it.each([["on Review post", ReviewPost, false], ["in the preview of the queue", Review, true]] as const)("has no decision when the reader may not approve it, %s", async (_where, screen, pane) => {
    extra.wide.pane = pane;
    open({ mine: true });
    await mount(createElement(screen));
    expect(shows()).toContain(OWN_MAY_NOT);
    expect([buttons("Approve"), buttons("Request changes"), buttons("Reject")]).toEqual([[], [], []]);
    await press("a");
    await press("r");
    expect(server.mutation("media/review:approve")).not.toHaveBeenCalled();
    expect(dialogsOpen()).toBe(0);
  });

  it("has a tick and Approve in the queue when it may be approved, and goes in a group with other posts", async () => {
    server.answers.set("media/review:queue", [row("p1", mine()), row("p2")]);
    server.mutation("media/review:approve").mockResolvedValue([approved("p1"), approved("p2")]);
    await mount(createElement(Review));
    expect(button("Approve “Title p1”")).toBeDefined();
    expect([buttons("Request changes on “Title p1”"), buttons("Reject “Title p1”")]).toEqual([[], []]);
    await click(boxes()[0]);
    await click(button("Select all"));
    expect(shows()).not.toContain("Not selected");
    await click(button("Approve 2 posts"));
    expect(server.mutation("media/review:approve")).toHaveBeenCalledWith({ posts: [{ postId: "p1", expectedRevision: 2 }, { postId: "p2", expectedRevision: 2 }] });
    expect(shows()).toContain("Approved 2 posts");
  });

  it("has no tick or buttons in the queue when it may not be approved, and Select all says it was left out", async () => {
    server.answers.set("media/review:queue", [row("p1", { mine: true }), row("p2"), row("p3")]);
    await mount(createElement(Review));
    expect(boxes()).toHaveLength(2);
    expect(buttons("Approve “Title p1”")).toEqual([]);
    await click(boxes()[0]);
    await click(button("Select all"));
    expect(shows()).toContain("Not selected: 1 of yours");
  });

  const WHY = {
    own: "Its photo or video isn’t ready to post. Edit the post and choose another one.",
    theirs: "Its photo or video isn’t ready to post. Request changes instead.",
  };
  const GONE = { own: "This file is gone. Edit the post and choose another one.", theirs: "This file is gone. Request changes so the sender picks another one." };
  const unusable = (postId: string) => ({ postId, ok: false, reason: "media_unusable" });

  it.each([["own", mine(), WHY.own, WHY.theirs], ["another’s", {}, WHY.theirs, WHY.own]] as const)("says what to do when the file of a post, %s, is not ready at approval", async (_whose, more, said, unsaid) => {
    open(more);
    server.mutation("media/review:approve").mockResolvedValue([unusable("p1")]);
    await mount(createElement(ReviewPost));
    await click(button("Approve"));
    expect(shows()).toContain(`Not approved. ${said}`);
    expect(shows()).not.toContain(unsaid);
  });

  it("says it line by line after a group approval, each post in its own words", async () => {
    server.answers.set("media/review:queue", [row("p1", mine()), row("p2")]);
    server.mutation("media/review:approve").mockResolvedValue([unusable("p1"), unusable("p2")]);
    await mount(createElement(Review));
    for (const box of boxes()) await click(box);
    await click(button("Approve 2 posts"));
    expect(shows()).toContain(`“Title p1”: ${WHY.own}`);
    expect(shows()).toContain(`“Title p2”: ${WHY.theirs}`);
  });

  const gone = { items: [{ assetId: "a1", variantIds: [], coverMs: null, file: null, picture: null, preview: null, usable: false, notInDrive: false }] };
  it.each([
    ["own, on Review post", ReviewPost, false, mine(gone), GONE.own, GONE.theirs],
    ["own, in the preview of the queue", Review, true, mine(gone), GONE.own, GONE.theirs],
    ["another’s, on Review post", ReviewPost, false, gone, GONE.theirs, GONE.own],
    ["another’s, in the preview of the queue", Review, true, gone, GONE.theirs, GONE.own],
  ] as const)("says what to do about a file that is gone: %s", async (_where, screen, pane, more, said, unsaid) => {
    extra.wide.pane = pane;
    open(more);
    await mount(createElement(screen));
    expect(shows()).toContain(said);
    expect(shows()).not.toContain(unsaid);
  });

  it("still shows the reason kept with an earlier self-approval", async () => {
    server.answers.set("media/review:queue", []);
    server.answers.set("media/review:get p1", detail("p1", mine({ status: "approved", decisions: [{ decision: "approved", note: null, selfApprovalReason: "Nobody else is here", at: NOON, byName: "Ms. Alvarez" }] })));
    await mount(createElement(ReviewPost));
    expect(shows()).toContain("Reason: Nobody else is here");
  });
});

describe("Review post", () => {
  const two = () => {
    server.answers.set("media/review:queue", [row("p1"), row("p2")]);
    server.answers.set("media/review:get p1", detail("p1"));
    server.answers.set("media/review:get p2", detail("p2"));
  };

  it("takes the decisions away when someone else decides, without a reload", async () => {
    two();
    await mount(createElement(ReviewPost));
    expect(button("Approve")).toBeDefined();

    await arrives("media/review:get p1", detail("p1", { status: "approved", decisions: [{ decision: "approved", note: null, selfApprovalReason: null, at: NOON, byName: "Ms. Alvarez" }] }));
    expect(shows()).toContain("Approved by Ms. Alvarez");
    expect(buttons("Approve")).toEqual([]);
  });

  it("offers Undo on the next post it moves to, and Z runs it", async () => {
    two();
    server.mutation("media/review:approve").mockResolvedValue([approved("p1")]);
    server.mutation("media/review:undo").mockResolvedValue([{ reviewId: "review-p1", ok: true, postId: "p1" }]);
    await mount(createElement(ReviewPost));
    await click(button("Approve"));
    expect(server.navigate).toHaveBeenLastCalledWith("/review/p2", { replace: true });

    server.address.postId = "p2";
    await mount(createElement(ReviewPost));
    expect(shows()).toContain("Approved “Title p1”");
    const undo = button("Undo");
    expect([undo.getAttribute("title"), undo.getAttribute("aria-keyshortcuts")]).toEqual(["Undo · Z", "Z"]);

    await press("z");
    expect(server.mutation("media/review:undo")).toHaveBeenCalledWith({ reviewIds: ["review-p1"] });
    expect(server.navigate).toHaveBeenLastCalledWith("/review/p1", { replace: true });
    expect(buttons("Undo")).toEqual([]);
  });

  it("leaves Z alone once single-key shortcuts are off", async () => {
    two();
    server.mutation("media/review:approve").mockResolvedValue([approved("p1")]);
    useShortcutSetting.setState({ on: false });
    server.answers.set("media/review:queue", []);
    await mount(createElement(ReviewPost));
    await click(button("Approve"));
    await press("z");
    expect(server.mutation("media/review:undo")).not.toHaveBeenCalled();
  });

  it("approves the open post with A", async () => {
    two();
    server.mutation("media/review:approve").mockResolvedValue([approved("p1")]);
    await mount(createElement(ReviewPost));
    await press("a");
    expect(server.mutation("media/review:approve")).toHaveBeenCalledWith({ posts: [{ postId: "p1", expectedRevision: 2 }] });
  });

  it("keeps the buttons waiting while a dialog closed during sending is still out", async () => {
    two();
    const answer = held("media/review:reject");
    await mount(createElement(ReviewPost));
    await click(button("Reject"));
    expect(shows()).toContain("Jordan Kim can’t edit or send this post again. To ask for a fix, use Request changes.");
    const [form] = all(host, node => node.nodeName === "FORM");
    await act(async () => { form.fire("submit"); });
    await click(button("Close"));
    expect(all(host, node => node.nodeName === "DIALOG")).toEqual([]);

    // Nothing else can be sent or opened until the answer is in.
    expect(button("Approve").getAttribute("aria-disabled")).toBe("true");
    await click(button("Request changes"));
    await press("a");
    expect(all(host, node => node.nodeName === "DIALOG")).toEqual([]);
    expect(server.mutation("media/review:approve")).not.toHaveBeenCalled();

    await answer({ reviewId: "review-p1" });
    await settle();
    expect(server.navigate).toHaveBeenLastCalledWith("/review/p2", { replace: true });
    expect(button("Approve").getAttribute("aria-disabled")).toBe("false");
  });

  it("puts the title and what to check above the preview on a phone, and beside it on a wide screen", async () => {
    const order = async () => {
      two();
      server.answers.set("media/review:get p1", detail("p1", { flags: ["media_unusable"] }));
      await mount(createElement(ReviewPost));
      const text = shows();
      return text.indexOf("Check before you approve") < text.indexOf("This is what Jordan Kim sent");
    };
    expect(await order()).toBe(false);
    extra.wide.phone = true;
    await act(async () => { root.render(null); });
    expect(await order()).toBe(true);
  });
});
