// @vitest-environment node
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStore } from "zustand";
import { HASHES_KEY } from "../upload/liveUploads";
import { firstPartHash, type StartResult } from "../upload/multipart";
import { createPhoneUploads, type OpenUpload } from "../upload/phoneUploads";
import { compose as copy } from "./copy";
import type { PostFile } from "./files";
import { LeaveGuard } from "./LeaveGuard";
import { createLeaving } from "./leaving";
import { MediaPart } from "./MediaPart";
import { createSession, type Session } from "./session";
import { calls, id, readyVideo, words } from "./testing";
import { createVideoAddresses } from "./video";

// What a person presses in New post about their uploads, run by the real react-dom in the stand-in browser of testDom.ts, so that dialogs, effects and
// focus happen as in the app. The upload store and the post are the real ones; the server stands in.

const browser = await vi.hoisted(async () => (await import("../testDom")).installBrowser());
const router = vi.hoisted(() => ({ proceed: (() => undefined) as () => void, blocked: false }));

vi.mock("convex/react", async importOriginal => ({ ...await importOriginal<typeof import("convex/react")>(), useQuery: () => ({ allowed: true }) }));
vi.mock("react-router", () => ({
  useNavigate: () => () => {},
  useSearchParams: () => [new URLSearchParams()],
  useLocation: () => ({ pathname: "/compose", search: "" }),
  useBlocker: () => (router.blocked ? { state: "blocked", proceed: router.proceed, reset: () => {} } : { state: "unblocked" }),
}));

const PART = 10;
const NOW = 1_000_000;
const video = () => {
  const bytes = new Uint8Array(2 * PART).fill(7);
  bytes.set(new TextEncoder().encode("ftyp"), 4);
  return new File([bytes], "a.mp4", { type: "video/mp4" });
};

/** A server that holds one unfinished video, whose hash this device kept or not. */
async function server(kept: boolean) {
  const row: OpenUpload = { sessionId: "session-1", assetId: "asset-1", name: "a.mp4", bytes: 2 * PART, partSize: PART, partCount: 2, savedParts: [], state: "uploading", expiresAt: NOW + 1 };
  const values = new Map(kept ? [[HASHES_KEY, JSON.stringify({ "session-1": await firstPartHash(video(), PART) })]] : []);
  const open = { rows: [row], fails: false, held: null as null | Promise<never> };
  const abort = calls<[string], null>();
  const start = calls<[string], StartResult>();
  const store = createPhoneUploads({
    preparePhonePhoto: () => new Promise(() => {}),
    uploadPhoto: () => new Promise(() => {}),
    videos: { start: args => start.call(args.name), partUrls: () => new Promise(() => {}), recordPart: () => Promise.resolve(null), complete: () => new Promise(() => {}), abort: args => abort.call(args.sessionId) },
    openUploads: () => open.held ?? (open.fails ? Promise.reject(new Error("no connection")) : Promise.resolve([...open.rows])),
    myAssets: () => Promise.resolve({ page: [] }),
    asset: () => Promise.resolve({ state: "uploading" }),
    storage: { getItem: key => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); }, removeItem: key => { values.delete(key); } },
    now: () => NOW,
  });
  return { store, open, abort, start };
}

function post(phone: Awaited<ReturnType<typeof server>>["store"], files: PostFile[] = []) {
  const session = createSession({
    stored: null, saved: null, words: words(), files, online: true, onDuplicate() {}, phone,
    server: { create: () => new Promise(() => {}), update: () => new Promise(() => {}), submit: () => new Promise(() => {}), resubmit: () => new Promise(() => {}), remove: async () => null, read: async () => null, explain: () => "failed" },
    work: { copy: () => new Promise(() => {}), prepare: () => new Promise(() => {}), save: () => new Promise(() => {}), explain: () => "failed", gone: "gone", watch: () => () => {} },
  });
  session.start();
  return session;
}

const said: unknown[][] = [];
function Part({ session }: { session: Session }) {
  const files = useStore(session.store, state => state.files);
  const videos = createVideoAddresses(() => new Promise(() => {}), () => NOW);
  return createElement(MediaPart, { files, type: "post", session, videos, say: (...message: unknown[]) => { said.push(message); } });
}

type Node_ = ReturnType<typeof browser.document.createElement>;
let root: Root;
let container: Node_;
const find = (match: (node: Node_) => boolean, from: Node_ = container): Node_[] => [...(from.nodeType === 1 && match(from) ? [from] : []), ...from.childNodes.flatMap(child => find(match, child))];
const named = (name: string) => find(node => node.nodeName === "BUTTON" && (node.getAttribute("aria-label") ?? node.textContent) === name);
const button = (name: string) => named(name)[0];
const dialog = () => find(node => node.nodeName === "DIALOG")[0];
const focused = () => browser.document.activeElement;
const click = (node: Node_) => act(async () => { node.focus(); node.fire("click"); });
/** Lets every answer that can come do so: reading a file and hashing it take a turn of the queue of their own. */
async function until(matches: () => boolean) {
  for (let turn = 0; turn < 2000 && !matches(); turn++) {
    await act(async () => { await new Promise<void>(resolve => { const channel = new MessageChannel(); channel.port1.onmessage = () => { channel.port1.close(); resolve(); }; channel.port2.postMessage(null); }); });
  }
  expect(matches()).toBe(true);
}
const show = async (session: Session) => { await act(async () => { root.render(createElement(Part, { session })); }); };

beforeEach(() => {
  said.length = 0;
  router.blocked = false;
  container = browser.document.body.appendChild(browser.document.createElement("div"));
  root = createRoot(container as unknown as Element);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  browser.document.body.removeChild(container);
  vi.useRealTimers();
});

describe("removing an unfinished video from the list", () => {
  it("asks first with the safe answer focused, and Keep it removes nothing", async () => {
    const { store, abort } = await server(true);
    await show(post(store));
    await click(button(copy.file.removeNamed("a.mp4")));
    expect(dialog().textContent).toContain(copy.phone.removeQuestion.title);
    expect(focused()).toBe(button("Keep it"));
    await click(button("Keep it"));
    expect(dialog()).toBeUndefined();
    expect(abort.made).toHaveLength(0);
  });

  it("removes it on Remove, says Removing… while the server is asked, and then the row goes", async () => {
    const { store, abort, open } = await server(true);
    await show(post(store));
    await click(button(copy.file.removeNamed("a.mp4")));
    await click(button(copy.file.remove));
    expect(dialog()).toBeUndefined();
    expect(abort.made.map(call => call.args[0])).toEqual(["session-1"]);
    expect(button(copy.phone.removing)).toBeDefined();
    open.rows = [];
    await act(async () => { await abort.made[0].resolve(null); });
    expect(find(node => node.nodeName === "LI")).toHaveLength(0);
  });
});

describe("removing a tile whose video can’t be carried on here", () => {
  it("asks first, and then says it is gone, with no Undo", async () => {
    const { store, abort } = await server(false);
    const draft: PostFile = { ...readyVideo("a.mp4", { id: id("asset-1"), source: "upload", state: "uploading" }), assetId: id("asset-1") };
    await show(post(store, [draft]));
    await click(named(copy.file.removeNamed("a.mp4")).find(node => node.textContent === copy.file.remove)!);
    expect(abort.made).toHaveLength(0);
    await click(named(copy.file.remove).find(node => dialog().contains(node))!);
    expect(abort.made.map(call => call.args[0])).toEqual(["session-1"]);
    expect(said).toEqual([[copy.file.removed("a.mp4")]]);
  });
});

describe("where the focus goes", () => {
  it("is the new tile after Choose video on a row", async () => {
    const { store } = await server(true);
    await show(post(store));
    const input = button(copy.phone.chooseVideoFor("a.mp4")).nextSibling!;
    await act(async () => { input.files = [video()]; input.fire("change"); });
    await until(() => focused().matches(".np-tile-remove"));
    expect(focused().getAttribute("aria-label")).toBe(copy.file.removeNamed("a.mp4"));
  });

  it("stays on Try again, which says it is checking, and when the list still can’t be read", async () => {
    const { store, open } = await server(true);
    open.fails = true;
    await show(post(store));
    const again = button(copy.file.tryAgain);
    let fail: (error: Error) => void = () => {};
    open.held = new Promise<never>((_, reject) => { fail = reject; });
    await click(again);
    expect(again.textContent).toBe(copy.phone.checking);
    expect(focused()).toBe(again);
    await act(async () => { fail(new Error("no connection")); });
    expect(again.textContent).toBe(copy.file.tryAgain);
    expect(focused()).toBe(again);
  });
});

describe("Leave, asked about files that are not in the post", () => {
  it("stops them and goes", async () => {
    vi.useFakeTimers();
    const { store } = await server(true);
    const session = post(store);
    session.addPhone([video()]);
    let gone = 0;
    router.blocked = true;
    router.proceed = () => { gone++; };
    await act(async () => { root.render(createElement(LeaveGuard, { session, leaving: createLeaving(session), onAddress: () => {} })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(dialog().textContent).toContain(copy.leave.filesTitle);
    expect(store.getSnapshot().uploads).toHaveLength(1);
    await click(button(copy.leave.leave));
    expect(store.getSnapshot().uploads).toEqual([]);
    expect(gone).toBe(1);
  });
});
