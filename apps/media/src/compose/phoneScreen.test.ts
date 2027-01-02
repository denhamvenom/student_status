// @vitest-environment node
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStore } from "zustand";
import type { Id } from "../../../../convex/_generated/dataModel";
import { HASHES_KEY } from "../upload/liveUploads";
import { firstPartHash, type StartResult } from "../upload/multipart";
import { createPhoneUploads, type OpenUpload } from "../upload/phoneUploads";
import { takeHandedOver, takeIn } from "./arriving";
import { sendBlock } from "./checks";
import { compose as copy } from "./copy";
import { stillAdding, type Asset, type PostFile } from "./files";
import { LeaveGuard } from "./LeaveGuard";
import { createLeaving } from "./leaving";
import { MediaPart } from "./MediaPart";
import { AddFromPhone } from "./PhoneButtons";
import type { Words } from "./post";
import { Preview } from "./Preview";
import { SendBar } from "./SendBar";
import { createSession, type Session } from "./session";
import { asset, calls, id, readyPhoto, readyVideo, words } from "./testing";
import { createVideoAddresses } from "./video";

// What a person presses in New post about their uploads, run by the real react-dom in the stand-in browser of testDom.ts, so that dialogs, effects and
// focus happen as in the app. The upload store and the post are the real ones; the server stands in.

const browser = await vi.hoisted(async () => (await import("../testDom")).installDom());
const router = vi.hoisted(() => ({ proceed: (() => undefined) as () => void, blocked: false }));

vi.mock("convex/react", async importOriginal => ({ ...await importOriginal<typeof import("convex/react")>(), useQueries: () => ({ allowed: { allowed: true } }) }));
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

type Work = Parameters<typeof createSession>[0]["work"];
function post(phone: Awaited<ReturnType<typeof server>>["store"], files: PostFile[] = [], extra: Partial<Words> = {}, work: Partial<Work> = {}) {
  const session = createSession({
    stored: null, saved: null, words: words(extra), files, online: true, onDuplicate() {}, phone,
    server: { create: () => new Promise(() => {}), update: () => new Promise(() => {}), submit: () => new Promise(() => {}), resubmit: () => new Promise(() => {}), remove: async () => null, read: async () => null, explain: () => "failed" },
    work: { copy: () => new Promise(() => {}), prepare: () => new Promise(() => {}), save: () => new Promise(() => {}), explain: () => "failed", gone: "gone", watch: () => () => {}, ...work },
  });
  session.start();
  return session;
}

const said: unknown[][] = [];
function Part({ session }: { session: Session }) {
  const files = useStore(session.store, state => state.files);
  const videos = createVideoAddresses(() => new Promise(() => {}), () => NOW);
  const type = useStore(session.store, state => state.words.type);
  return createElement(MediaPart, { files, type, session, videos, say: (...message: unknown[]) => { said.push(message); } });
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
/** The real clock, also while a test holds the time. */
const clock = performance.now.bind(performance);
/** Reading a file and making a hash happen on another thread, which takes as long as the computer is busy: so it waits for what it is asked, not for a number of turns. */
async function until(matches: () => boolean) {
  for (const end = clock() + 4000; clock() < end && !matches();) {
    await act(async () => { await new Promise<void>(resolve => { const channel = new MessageChannel(); channel.port1.onmessage = () => { channel.port1.close(); resolve(); }; channel.port2.postMessage(null); }); });
  }
  expect(matches()).toBe(true);
}
const show = async (session: Session) => { await act(async () => { root.render(createElement(Part, { session })); }); };

/** A finger, as the styles ask it. */
const TOUCH = "(pointer: coarse)";

beforeEach(() => {
  browser.media(TOUCH, true);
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

/** Presses a picker and chooses, as the phone or the computer does it. */
async function choose(name: string, files: File[]) {
  const input = button(name).nextSibling!;
  await act(async () => { input.files = files; input.fire("change"); });
}
const jpeg = (name: string) => new File([new Uint8Array(3)], name, { type: "image/jpeg" });
const photos = (count: number) => Array.from({ length: count }, (_, n) => { const photo = readyPhoto(`p${n}`); return { ...photo, pictures: { ig_feed: { ...photo.pictures.ig_feed!, url: `p${n}.jpg` } } }; });
const tiles = () => find(node => (node.getAttribute("class") ?? "").split(" ").includes("np-tile"));
/** What a screen reader is told without asking, in the order on the screen. */
const announced = () => find(node => node.getAttribute("role") === "status" && node.textContent !== "").map(node => node.textContent);
const bars = () => find(node => node.getAttribute("role") === "progressbar").map(node => [node.getAttribute("aria-label"), node.getAttribute("aria-valuetext")]);

describe("focus, when the button that was pressed goes away", () => {
  it("is the first new tile when the chosen files fill the Post", async () => {
    const { store } = await server(true);
    await show(post(store, photos(8)));
    await choose(copy.phone.add, [jpeg("x.jpg"), jpeg("y.jpg")]);
    expect(button(copy.phone.add)).toBeUndefined();
    expect(focused().matches(".np-grip")).toBe(true);
    expect(focused().getAttribute("title")).toBe("x.jpg");
  });

  it("stays where it was while the Post has room", async () => {
    const { store } = await server(true);
    await show(post(store, photos(2)));
    button(copy.phone.add).focus();
    await choose(copy.phone.add, [jpeg("x.jpg")]);
    expect(focused()).toBe(button(copy.phone.add));
  });

  it("is Add from Team Library, once it is back, after a file is removed from a full Post", async () => {
    const { store } = await server(true);
    await show(post(store, photos(10)));
    const remove = find(node => node.nodeName === "BUTTON" && node.textContent === copy.file.remove, tiles()[3])[0];
    await click(remove);
    expect(tiles()).toHaveLength(9);
    expect(focused()).toBe(button(copy.add));
  });

  it("is the Media heading when another screen hands over files, and the media comes into view once, without moving there", async () => {
    const scrolled = vi.spyOn(Object.getPrototypeOf(container) as Node_, "scrollIntoView");
    const { store } = await server(true);
    const session = post(store);
    await show(session);
    await act(async () => { takeHandedOver(session, { driveFiles: [{ driveFileId: "d", name: "d", kind: "image" }] }, () => {}); });
    expect(focused().nodeName).toBe("H2");
    expect(focused().textContent).toBe(copy.media);
    expect(focused().getAttribute("tabindex")).toBe("-1");
    expect(scrolled.mock.calls).toEqual([[{ block: "start" }]]);
    expect((scrolled.mock.contexts[0] as Node_).getAttribute("id")).toBe("np-media");
    scrolled.mockRestore();
  });
});

describe("how far the files are, to a screen reader", () => {
  const clip = (n: number) => ({ driveFileId: `d${n}`, name: `clip ${n}`, kind: "video" as const });

  it("is a progress bar for each file, and one sentence when all have arrived", async () => {
    const { store } = await server(true);
    const copies = calls<[string], Id<"mediaAssets">>();
    const watched = new Map<string, (asset: Asset | null) => void>();
    const session = post(store, [], {}, { copy: copies.call, watch: (assetId, onAsset) => { watched.set(assetId, onAsset); return () => {}; } });
    await show(session);
    await act(async () => { session.addDrive([1, 2, 3, 4, 5].map(clip)); });
    expect(bars()).toEqual([1, 2, 3, 4, 5].map(n => [`clip ${n}`, copy.file.adding]));
    expect(announced()).toEqual([copy.block.adding]);
    for (let n = 0; n < 5; n++) {
      await act(async () => { await copies.made[n].resolve(id(`a${n}`)); });
      expect(announced()).toEqual([copy.block.adding]);
      await act(async () => { watched.get(`a${n}`)!(asset(`clip ${n + 1}`, { id: id(`a${n}`), kind: "video", durationMs: 20_000 })); });
    }
    expect(bars()).toEqual([]);
    expect(announced()).toEqual(["5 files added."]);
  });

  it("says nothing about files of a draft that was opened", async () => {
    const { store } = await server(true);
    await show(post(store, photos(2)));
    expect(announced()).toEqual([]);
  });

  it("gives a video how far it is", async () => {
    const { store } = await server(true);
    const session = post(store);
    await show(session);
    await act(async () => { session.addPhone([video()]); });
    const [entry] = session.store.getState().files;
    await act(async () => { session.store.setState({ files: [{ ...entry, upload: { id: entry.upload!.id, state: { status: "sending", parts: { sent: 1, total: 4 } } } }] }); });
    const [bar] = find(node => node.getAttribute("role") === "progressbar");
    expect([bar.getAttribute("aria-valuenow"), bar.getAttribute("aria-valuemin"), bar.getAttribute("aria-valuemax")]).toEqual(["25", "0", "100"]);
    expect(bar.getAttribute("aria-valuetext")).toBe(copy.phone.uploadingPercent(25));
  });

  it("speaks of the preview’s picture only when the person changes it", async () => {
    const videos = createVideoAddresses(() => new Promise(() => {}), () => NOW);
    const preview = (count: number) => act(async () => { root.render(createElement(Preview, { words: words(), files: photos(count), now: NOW, videos })); });
    await preview(2);
    await preview(5);
    expect(announced()).toEqual([]);
    await click(button(copy.nextPicture));
    expect(announced()).toEqual(["Picture 2 of 5"]);
    await click(button(copy.previousPicture));
    expect(announced()).toEqual(["Picture 1 of 5"]);
  });
});

describe("a lost connection during an upload", () => {
  const NO_CONNECTION = "No connection. It goes on when you’re back online.";
  const state = () => find(node => node.getAttribute("class") === "np-tile-state", tiles()[0])[0].textContent;

  it("is said on the tile and once aloud, until the connection is back", async () => {
    const { store } = await server(true);
    const session = post(store);
    await show(session);
    await act(async () => { session.addPhone([video()]); });
    const [entry] = session.store.getState().files;
    const at = (status: "sending" | "waiting" | "finishing") => act(async () => {
      session.store.setState({ files: [{ ...entry, upload: { id: entry.upload!.id, state: status === "sending" ? { status, parts: null } : { status } } }] });
    });
    for (const status of ["waiting", "sending", "finishing"] as const) {
      await at(status);
      await act(async () => { session.setOnline(false); });
      expect(state()).toBe(NO_CONNECTION);
      expect(announced()).toEqual([NO_CONNECTION]);
      await act(async () => { session.setOnline(true); });
      expect(state()).not.toBe(NO_CONNECTION);
      expect(announced()).toEqual([status === "finishing" ? copy.block.adding : copy.phone.keepOpen]);
    }
  });

  const NO_SIGNAL = "No connection. Check your signal.";
  const tileWords = () => tiles().map(tile => find(node => node.getAttribute("class") === "np-tile-state", tile)[0].textContent);
  /** A Post of a photo and a video from the phone, each where its upload is said to be. */
  async function offline(photo: "waiting" | "sending" | null, clip: "waiting" | "sending" | null) {
    const { store } = await server(true);
    const session = post(store);
    await show(session);
    await act(async () => { session.addPhone([...(photo ? [jpeg("x.jpg")] : []), ...(clip ? [video()] : [])]); });
    const states = [photo, clip].filter(status => status !== null);
    await act(async () => {
      session.store.setState({ files: session.store.getState().files.map((file, place) => {
        const status = states[place]!;
        const parts = file.kind === "video" ? { sent: 1, total: 4 } : null;
        return { ...file, upload: { id: file.upload!.id, state: status === "sending" ? { status, parts } : { status } } };
      }) });
      session.setOnline(false);
    });
  }

  it("promises nothing for a photo that is being sent, which needs Try again", async () => {
    await offline("sending", null);
    expect(tileWords()).toEqual([NO_SIGNAL]);
    expect(announced()).toEqual([NO_SIGNAL]);
  });

  it("says that a photo in line goes on", async () => {
    await offline("waiting", null);
    expect(tileWords()).toEqual([NO_CONNECTION]);
    expect(announced()).toEqual([NO_CONNECTION]);
  });

  it("says that a video being sent goes on", async () => {
    await offline(null, "sending");
    expect(tileWords()).toEqual([NO_CONNECTION]);
    expect(announced()).toEqual([NO_CONNECTION]);
  });

  it("says aloud no more than is true for all of them, and each tile its own", async () => {
    await offline("sending", "waiting");
    expect(tileWords()).toEqual([NO_SIGNAL, NO_CONNECTION]);
    expect(announced()).toEqual([NO_SIGNAL]);
  });

  it("is not said while the photo is only being prepared on the phone", async () => {
    const { store } = await server(true);
    const session = post(store);
    await show(session);
    await act(async () => { session.addPhone([jpeg("x.jpg")]); session.setOnline(false); });
    expect(state()).toBe(copy.file.preparing);
    expect(announced()).toEqual([copy.phone.keepOpen]);
  });
});

describe("the bar under a tile’s picture", () => {
  type State = NonNullable<PostFile["upload"]>["state"];
  const drawn = () => find(node => node.getAttribute("class") === "np-progress");
  async function fromPhone(file: File) {
    const { store } = await server(true);
    const session = post(store);
    await show(session);
    await act(async () => { session.addPhone([file]); });
    const [entry] = session.store.getState().files;
    return (state: State, more: Partial<PostFile> = {}) => act(async () => {
      session.store.setState({ files: [{ ...entry, upload: { id: entry.upload!.id, state }, ...more }] });
    });
  }

  it("is as wide as the percent of a video, and the same bar as it grows", async () => {
    const at = await fromPhone(video());
    const widths: unknown[] = [];
    const bars = new Set<Node_>();
    for (const sent of [0, 2, 5]) {
      await at({ status: "sending", parts: { sent, total: 5 } });
      expect(drawn()).toHaveLength(1);
      bars.add(drawn()[0]);
      widths.push(drawn()[0].style.width);
      expect(drawn()[0].parentNode!.getAttribute("class")).toBe("np-tile-pic");
      expect(find(node => node.getAttribute("role") === "progressbar")[0].getAttribute("aria-valuenow")).toBe(String(sent * 20));
    }
    expect(widths).toEqual(["0%", "40%", "100%"]);
    // One element all along, so that the change of width can move.
    expect(bars.size).toBe(1);
  });

  it.each([
    ["in line", video, { status: "waiting" }, {}],
    ["being prepared", video, { status: "preparing" }, {}],
    ["a photo being sent", () => jpeg("x.jpg"), { status: "sending", parts: null }, {}],
    ["being checked", video, { status: "finishing" }, {}],
    ["failed", video, { status: "failed", code: "unknown", message: "No", canRetry: true }, { failure: { message: "No", again: true } }],
  ] as [string, () => File, State, Partial<PostFile>][])("is not there while a file is %s", async (_, file, state, more) => {
    const at = await fromPhone(file());
    await at(state, more);
    expect(drawn()).toHaveLength(0);
  });

  it("is not there for a copy from the team Drive", async () => {
    const { store } = await server(true);
    const session = post(store);
    await show(session);
    await act(async () => { session.addDrive([{ driveFileId: "d", name: "d.mp4", kind: "video" }]); });
    expect(tiles()).toHaveLength(1);
    expect(drawn()).toHaveLength(0);
  });

  it("moves for a moment and never on and on", () => {
    const css = readFileSync(new URL("../index.css", import.meta.url), "utf8");
    const rules = css.split("\n").filter(line => /\.np-(tile|progress|busy)/.test(line));
    expect(rules.filter(line => /animation|infinite/.test(line))).toEqual([]);
    expect(css).not.toContain("np-busy");
    const seconds = Number(/\.np-progress \{[^}]*transition: width (\.\d+)s ease-out;/.exec(css)?.[1]);
    expect(seconds).toBeGreaterThanOrEqual(0.12);
    expect(seconds).toBeLessThanOrEqual(0.2);
    expect(css).toContain("@media (prefers-reduced-motion: reduce) { *, *::before, *::after { transition: none !important;");
  });
});

describe("keeping the app open while files are in line", () => {
  const KEEP = "Keep Venom Media open until your files are added.";
  const lines = () => find(node => node.nodeName === "P" && node.getAttribute("class") === "np-quiet" && node.textContent === KEEP);
  type State = NonNullable<PostFile["upload"]>["state"];
  const sending = (sent: number): State => ({ status: "sending", parts: { sent, total: 4 } });
  /** A Post of one video or photo from the phone, its upload said to be in each of the states in turn. */
  async function fromPhone(file: File) {
    const { store } = await server(true);
    const session = post(store);
    await show(session);
    await act(async () => { session.addPhone([file]); });
    const [entry] = session.store.getState().files;
    const at = (state: State, more: Partial<PostFile> = {}) => act(async () => {
      session.store.setState({ files: [{ ...entry, upload: { id: entry.upload!.id, state }, ...more }] });
    });
    return { session, entry, at };
  }

  it.each([
    ["in line", { status: "waiting" }],
    ["being prepared", { status: "preparing" }],
    ["being sent", sending(1)],
    ["being sent, a photo", { status: "sending", parts: null }],
  ] as [string, State][])("says so, on the screen and aloud, while a file is %s", async (_, state) => {
    const { at } = await fromPhone(state.status === "sending" && state.parts === null ? jpeg("x.jpg") : video());
    await at(state);
    expect(lines()).toHaveLength(1);
    expect(announced()).toEqual([KEEP]);
  });

  it.each([
    ["being checked", { status: "finishing" }, {}],
    ["added", { status: "added", assetId: id("a1") }, {}],
    ["failed", { status: "failed", code: "unknown", message: "No", canRetry: true }, { failure: { message: "No", again: true } }],
    ["stopped", { status: "stopped" }, { failure: { message: "Stopped", again: true } }],
  ] as [string, State, Partial<PostFile>][])("does not, once the file is %s", async (_, state, more) => {
    const { at } = await fromPhone(video());
    await at({ status: "waiting" });
    await at(state, more);
    expect(lines()).toHaveLength(0);
    expect(announced()).not.toContain(KEEP);
  });

  it("does not for a file that only the server is still checking", async () => {
    const { session, entry } = await fromPhone(video());
    await act(async () => { session.store.setState({ files: [{ ...entry, upload: null, assetId: id("a1"), asset: asset("a.mp4", { id: id("a1"), source: "upload", state: "checking" }) }] }); });
    expect(lines()).toHaveLength(0);
    expect(announced()).toEqual([copy.block.adding]);
  });

  it("does not for a copy from the team Drive", async () => {
    const { store } = await server(true);
    const session = post(store);
    await show(session);
    await act(async () => { session.addDrive([{ driveFileId: "d", name: "d.mp4", kind: "video" }]); });
    expect(lines()).toHaveLength(0);
    expect(announced()).toEqual([copy.block.adding]);
  });

  it("is said once, not again for each percent, and comes after the buttons", async () => {
    const { at } = await fromPhone(video());
    await at(sending(1));
    const [line] = lines();
    const spoken = find(node => node.getAttribute("role") === "status" && node.textContent === KEEP)[0];
    const words = spoken.firstChild;
    await at(sending(3));
    // The same text node: a screen reader is told again only when it changes.
    expect(spoken.firstChild).toBe(words);
    expect(lines()).toEqual([line]);
    const part = container.firstChild!.childNodes;
    expect(part.indexOf(line)).toBeGreaterThan(part.findIndex(node => node.getAttribute("class") === "row"));
    expect(part[part.length - 1]).toBe(line);
  });

  it("stays while another file is still in line", async () => {
    const { store } = await server(true);
    const session = post(store);
    await show(session);
    await act(async () => { session.addPhone([video(), jpeg("x.jpg")]); });
    await act(async () => {
      session.store.setState({ files: session.store.getState().files.map((file, place) => ({ ...file, upload: { id: file.upload!.id, state: { status: place === 0 ? "finishing" as const : "waiting" as const } } })) });
    });
    expect(lines()).toHaveLength(1);
    expect(announced()).toEqual([KEEP]);
  });
});

describe("the words of the buttons, by what is pressed with", () => {
  const icon = (name: string) => find(node => node.nodeName === "svg", button(name))[0].getAttribute("class")!;

  it("says phone for a finger and computer for a mouse, and follows a change", async () => {
    const { store } = await server(true);
    await show(post(store));
    expect(button("Add from Team Library")).toBeDefined();
    expect(button("Add from phone")).toBeDefined();
    expect(button("Add from computer")).toBeUndefined();
    expect(icon("Add from phone")).toContain("lucide-smartphone");
    await act(async () => { browser.media(TOUCH, false); });
    expect(button("Add from phone")).toBeUndefined();
    expect(icon("Add from computer")).toContain("lucide-monitor");
    await choose("Add from computer", [jpeg("x.jpg")]);
    expect(tiles()).toHaveLength(1);
    await act(async () => { browser.media(TOUCH, true); });
    expect(button("Add from phone")).toBeDefined();
  });

  it("is so for Replace too", async () => {
    browser.media(TOUCH, false);
    const { store } = await server(true);
    await show(post(store, [readyPhoto("s")], { type: "story" }));
    expect(button("Replace from Team Library")).toBeDefined();
    expect(button("Replace from computer")).toBeDefined();
    await act(async () => { browser.media(TOUCH, true); });
    expect(button("Replace from phone")).toBeDefined();
  });

  it.each([[true, "New post from phone"], [false, "New post from computer"]])("is so for the Team Library’s button (a finger: %s)", async (finger, words) => {
    browser.media(TOUCH, finger);
    await act(async () => { root.render(createElement(AddFromPhone, { multiple: true, says: "newPost", onFiles: () => {} })); });
    expect(find(node => node.nodeName === "BUTTON").map(node => node.textContent)).toEqual([words]);
  });
});

describe("chosen files of which none went in", () => {
  it("says a Reel needs a video, and not as a success", async () => {
    const { store } = await server(true);
    await show(post(store, [], { type: "reel" }));
    await choose(copy.phone.add, [jpeg("x.jpg")]);
    expect(said).toEqual([["A Reel needs a video. Choose a video, or change the type to Post or Story.", "error"]]);
  });

  it("keeps the usual words when some did", async () => {
    const { store } = await server(true);
    await show(post(store, [], { type: "reel" }));
    await choose(copy.phone.add, [jpeg("x.jpg"), video()]);
    expect(said).toEqual([[copy.didNotFit.reel()]]);
  });

  it.each([["post", "This Post is full, so nothing was added. Remove a file, then add it again."], ["story", "Nothing was added. Choose one photo or video."]] as const)("says so for a %s", async (type, sentence) => {
    const { store } = await server(true);
    const heard: unknown[][] = [];
    takeIn(post(store, [], { type }), () => 2, (...message) => { heard.push(message); });
    expect(heard).toEqual([[sentence, "error"]]);
  });
});

describe("the bar while files are being added", () => {
  const bar = (save: Parameters<typeof SendBar>[0]["save"], files: PostFile[]) => act(async () => {
    root.render(createElement(SendBar, { save, sent: false, block: sendBlock(words(), files, NOW), adding: stillAdding(files, "post"), sending: false, onSend() {}, onFix() {}, onTryAgain() {}, onLoadAgain() {} }));
  });
  const coming: PostFile = { ...readyPhoto("new"), upload: { id: "phone-1", state: { status: "preparing" } } };
  const noPicture: PostFile = { ...readyPhoto("new"), pictures: {} };

  it.each([["being added", coming, copy.block.adding], ["being prepared", noPicture, copy.block.preparing]])("says only that a file is %s, not Saved", async (_, file, sentence) => {
    for (const status of ["saved", "unsaved", "saving", "unchanged"] as const) {
      await bar({ status }, [file]);
      expect(container.textContent).toContain(sentence);
      for (const word of [copy.save.saved, copy.save.unsaved, copy.save.saving, copy.unchanged]) expect(container.textContent).not.toContain(word);
    }
  });

  it("still says that there is no connection, and says Saved once the file is in", async () => {
    await bar({ status: "offline" }, [coming]);
    expect(container.textContent).toContain(copy.save.offline);
    await bar({ status: "saved" }, [readyPhoto("new")]);
    expect(container.textContent).toContain(copy.save.saved);
  });
});
