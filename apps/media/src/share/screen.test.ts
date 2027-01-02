// @vitest-environment node
import { readFileSync } from "node:fs";
import { act, createElement, Fragment, StrictMode, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uploadMessage } from "../../../../convex/lib/mediaUpload";
import { takeHanded, type ComposeIncoming } from "../compose/incoming";
import { failures, noConnection, shell } from "../copy";
import { Component as Screen } from "../routes/ComposeShared";
import { fileOf } from "../upload/phoneUploads";
import { sawUser, stopAll } from "../upload/liveUploads";
import { shared as copy } from "./copy";
import { inboxOf } from "./inboxOwner";
import { Notice } from "./Notice";
import { fakeInboxDatabase, shareWorker, sized, type FakeInbox } from "./testing";

// The screen and the line in the app frame, run by the real react-dom in the stand-in browser of testDom.ts, under StrictMode as in development, over
// the real worker and the real inbox.
const browser = await vi.hoisted(async () => (await import("../testDom")).installDom());

const app = vi.hoisted(() => ({ allowed: { allowed: true } as unknown, connected: true, query: "", went: [] as { to: string; state: { compose: unknown } }[], replaced: [] as string[], newPostLoads: true }));
const convex = vi.hoisted(() => ({ connectionState: () => ({ isWebSocketConnected: app.connected }), subscribeToConnectionState: () => () => {} }));
vi.mock("convex/react", () => ({ useQueries: () => ({ allowed: app.allowed }), useConvex: () => convex }));
vi.mock("../routes", () => ({ loadRoute: async () => { if (!app.newPostLoads) throw new TypeError("Failed to fetch"); } }));
vi.mock("react-router", async () => {
  const { createElement: make } = await import("react");
  const navigate = (to: string, options: { replace?: boolean; state: { compose: unknown } }) => {
    if (options.replace) { app.replaced.push(to); app.query = ""; } else app.went.push({ to, state: options.state });
  };
  return {
    useOutletContext: () => ({ name: "Alex Example", role: "editor" }),
    useNavigate: () => navigate,
    useSearchParams: () => [new URLSearchParams(app.query)],
    Link: ({ to, className, children }: { to: string; className?: string; children?: unknown }) => make("a", { href: to, className }, children as never),
  };
});

const HOUR = 60 * 60 * 1000;
type Node_ = ReturnType<typeof browser.document.createElement>;
let root: Root, container: Node_, inbox: FakeInbox, worker: ReturnType<typeof shareWorker>;
let now = 0;
const addresses = new Set<string>();

const find = (match: (node: Node_) => boolean, from: Node_ = container): Node_[] => [...(from.nodeType === 1 && match(from) ? [from] : []), ...from.childNodes.flatMap(child => find(match, child))];
const named = (words: string) => find(node => (node.nodeName === "BUTTON" || node.nodeName === "A") && (node.getAttribute("aria-label") ?? node.textContent) === words);
const byTag = (tag: string) => find(node => node.nodeName === tag);
const text = () => container.textContent;
const said = () => find(node => node.getAttribute("role") === "status")[0].textContent;
/** React draws and runs effects as `act` ends, so what those begin is given its time after it, and what that leads to once more. */
const settle = async () => { for (let turn = 0; turn < 2; turn++) await act(async () => { await inbox.settle(); }); };
const doing = async (run: () => void) => { await act(async () => { run(); }); await settle(); };
const press = async (node: Node_) => { await doing(() => node.click()); };
const show = async (screen: ComponentType = Screen, mode: typeof StrictMode | typeof Fragment = StrictMode) => { await doing(() => root.render(createElement(mode, null, createElement(screen)))); };
const waitFor = async (matches: () => boolean) => { await vi.waitFor(async () => { await settle(); expect(matches()).toBe(true); }, { interval: 1 }); };
const look = async () => { await doing(() => browser.document.fire("visibilitychange")); };
const photo = (name: string, size = 1_500_000) => sized(name, "image/jpeg", size);
const kept = () => inbox.rows<{ file: File }>("files").map(row => row.file.name);

beforeEach(async () => {
  now = Date.UTC(2027, 0, 5, 18, 40);
  vi.spyOn(Date, "now").mockImplementation(() => now);
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  inbox = fakeInboxDatabase();
  vi.stubGlobal("indexedDB", inbox.indexedDB);
  worker = shareWorker(inbox, () => now);
  let made = 0;
  addresses.clear();
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => { const address = `blob:${++made}`; addresses.add(address); return address; });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(address => { addresses.delete(address); });
  app.allowed = { allowed: true };
  app.query = "";
  app.went = [];
  app.replaced = [];
  app.connected = app.newPostLoads = true;
  vi.stubGlobal("navigator", { onLine: true });
  // Each test starts with someone new, so the inbox is made theirs again.
  sawUser(`person-${Math.random()}`);
  container = browser.document.body.appendChild(browser.document.createElement("div"));
  root = createRoot(container as unknown as Element);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  browser.document.body.removeChild(container);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const signedIn = async () => { const { currentUser } = await import("../upload/liveUploads"); await inboxOf(currentUser()!); return currentUser()!; };

describe("the shared files screen", () => {
  it("says where they came from, groups them by share with the newest first, and shows each with its name and size", async () => {
    await signedIn();
    await worker.post({ files: [photo("a.jpg"), sized("b.mp4", "video/mp4", 20_000_000)] });
    now += 60_000;
    await worker.post({ files: [photo("c.jpg")] });
    await show();
    expect(byTag("H2")[0].textContent).toBe(copy.heading);
    expect(byTag("H3").map(heading => heading.textContent)).toEqual([copy.sharedAt("12:41 pm", 1), copy.sharedAt("12:40 pm", 2)]);
    expect(copy.sharedAt("12:40 pm", 2)).toBe("Shared at 12:40 pm · 2 files");
    expect([text().includes("a.jpg1.5 MB"), text().includes("b.mp420.0 MB")]).toEqual([true, true]);
    await waitFor(() => byTag("VIDEO").length === 1);
    expect(byTag("IMG")).toHaveLength(2);
    expect(["a.jpg", "b.mp4", "c.jpg"].map(name => named(copy.removeNamed(name)).length)).toEqual([1, 1, 1]);
    expect([text().includes(copy.stays), text().includes(copy.missing), text().includes("your last share"), text().includes(copy.signedOut(2))]).toEqual([true, true, false, false]);
  });

  it("plays nothing that only says it is a video", async () => {
    await signedIn();
    await worker.post({ files: [sized("page.mp4", "video/mp4", 5000, "<html>"), sized("photo.mp4", "video/mp4", 5000, "\0\0\0\x18ftypheic"), sized("good.mp4", "video/mp4", 5000)] });
    await show();
    await waitFor(() => addresses.size > 0);
    expect([byTag("VIDEO").length, addresses.size, text().includes("page.mp4")]).toEqual([1, 1, true]);
  });

  it("says when nobody was signed in", async () => {
    await worker.post({ files: [photo("a.jpg")] });
    await show();
    expect(text()).toContain(copy.signedOut(1));
    await worker.post({ files: [photo("b.jpg")] });
    await look(); // one share each, but at the same moment: one group
    expect(text()).toContain(copy.signedOut(2));
    expect([copy.signedOut(1), copy.signedOut(2)]).toEqual([expect.stringContaining("it’s yours"), expect.stringContaining("they’re yours")]);
  });

  it("says how many were left out and why", async () => {
    await signedIn();
    await worker.post({ files: [photo("a.jpg"), sized("b.heic", "image/heic", 5), sized("c.pdf", "application/pdf", 5), sized("d.pdf", "application/pdf", 5), photo("e.jpg", 30_000_000)] });
    await show();
    expect(text()).toContain(`${copy.sharedAt("12:40 pm", 1)}${copy.leftOut(4)}`);
    expect(byTag("UL")[0].childNodes.map(item => item.textContent)).toEqual([copy.reasons.heic(1), copy.reasons.kind(2), copy.reasons.large(1)]);
    expect(text()).not.toContain("b.heic");
  });

  it("says so when every file was left out, and offers nothing to add", async () => {
    await signedIn();
    await worker.post({ files: [sized("b.heic", "image/heic", 5)] });
    await show();
    expect(text()).toContain(`${copy.sharedAt("12:40 pm", 0)}${copy.allLeftOut}${copy.reasons.heic(1)}`);
    expect([named(copy.add), named(copy.removeAll), text().includes(copy.stays)]).toEqual([[], [], false]);
  });

  it("does not put what was left out of the last share with the files of an earlier one", async () => {
    await signedIn();
    await worker.post({ files: [photo("a.jpg")] });
    now += 60_000;
    await worker.post({ files: [sized("b.heic", "image/heic", 5)] });
    await show();
    expect(text()).toContain(`${copy.sharedAt("12:41 pm", 0)}${copy.allLeftOut}${copy.reasons.heic(1)}${copy.sharedAt("12:40 pm", 1)}a.jpg`);
  });

  it("speaks of the files below only while there are some, and gives the focus to Close when the last one goes", async () => {
    await signedIn();
    await worker.post({ files: [sized("a.mp4", "video/mp4", 300_000_000), sized("b.mp4", "video/mp4", 290_000_000)] });
    now += 60_000;
    await worker.post({ files: [sized("c.mp4", "video/mp4", 20_000_000)] });
    await show();
    expect(text()).toContain(copy.reasons.full(1, true));
    await press(named(copy.removeNamed("a.mp4"))[0]);
    await press(named(copy.removeNamed("b.mp4"))[0]);
    expect([text().includes(copy.reasons.full(1, false)), text().includes("below")]).toEqual([true, false]);
    expect(browser.document.activeElement).toBe(named(copy.close)[0]);
  });

  it("can be read while it can’t be pressed, in both themes", () => {
    const css = readFileSync(new URL("../index.css", import.meta.url), "utf8");
    const rule = /\.sh \.btn\.primary\[aria-disabled="true"\] \{ opacity: 1;.* background: var\((--\w+)\); color: var\((--\w+)\); \}/.exec(css)!;
    const light = (hex: string) => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16) / 255).map(part => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4)).reduce((sum, part, at) => sum + part * [0.2126, 0.7152, 0.0722][at], 0);
    for (const theme of [":root {", '[data-theme="dark"] {']) {
      const tokens = css.slice(css.indexOf(theme));
      const [low, high] = [rule[1], rule[2]].map(token => light(new RegExp(`${token}: (#\\w{6})`).exec(tokens)![1])).sort((one, two) => one - two);
      expect((high + 0.05) / (low + 0.05)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("says so when a share brought nothing at all", async () => {
    await signedIn();
    await worker.post({ files: [] });
    await show();
    expect([text().includes(copy.nothingCame), text().includes(copy.emptyTitle), text().includes(copy.missing)]).toEqual([true, false, false]);
  });

  it("uploads and takes nothing before Add, then opens New post with what was on the screen", async () => {
    const person = await signedIn();
    await worker.post({ files: [photo("a.jpg")] });
    await show();
    expect([kept(), app.went]).toEqual([["a.jpg"], []]);
    await worker.post({ files: [photo("later.jpg")] }); // not on the screen yet
    await doing(() => { const [add] = named(copy.add); add.click(); add.click(); });
    expect(app.went.map(({ to }) => to)).toEqual(["/compose"]);
    const handed = takeHanded((app.went[0].state.compose as ComposeIncoming).phone!);
    expect(handed.map(one => [fileOf(one).name, "as" in one && one.as])).toEqual([["a.jpg", person]]);
    expect([kept(), inbox.fact("leftOut")]).toEqual([["later.jpg"], expect.anything()]);
  });

  it("keeps the files and says what to do when New post can’t be loaded", async () => {
    await signedIn();
    await worker.post({ files: [photo("a.jpg")] });
    await show();
    app.newPostLoads = false;
    await press(named(copy.add)[0]);
    expect([app.went, text().includes(copy.addFailed), kept()]).toEqual([[], true, ["a.jpg"]]);
    app.newPostLoads = true;
    await press(named(copy.add)[0]);
    expect([app.went.length, kept()]).toEqual([1, []]);
  });

  it("drops a file by itself when its hour ends while the screen is open", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      await signedIn();
      await worker.post({ files: [photo("old.jpg")] });
      now += HOUR / 2;
      await worker.post({ files: [photo("new.jpg")] });
      await show();
      now += HOUR / 2;
      expect(text()).toContain("old.jpg");
      await doing(() => { vi.advanceTimersByTime(20_000); });
      expect([text().includes("old.jpg"), text().includes("new.jpg"), kept()]).toEqual([false, true, ["new.jpg"]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens no post when the hour ended before Add", async () => {
    await signedIn();
    await worker.post({ files: [photo("a.jpg")] });
    await show();
    now += HOUR;
    await press(named(copy.add)[0]);
    expect([app.went, text().includes(copy.emptyTitle)]).toEqual([[], true]);
  });

  it("keeps the files and says what to do when Add fails", async () => {
    await signedIn();
    await worker.post({ files: [photo("a.jpg")] });
    await show();
    inbox.becomes("blocked");
    await press(named(copy.add)[0]);
    expect([app.went, text().includes(copy.addFailed), kept()]).toEqual([[], true, ["a.jpg"]]);
    inbox.becomes("works");
    await press(named(copy.add)[0]);
    expect([app.went.length, text().includes(copy.addFailed)]).toEqual([1, false]);
  });

  it("removes one file, tells it, and gives the focus to the next one, then to the screen", async () => {
    await signedIn();
    await worker.post({ files: [photo("a.jpg"), photo("b.jpg")] });
    await show();
    await press(named(copy.removeNamed("a.jpg"))[0]);
    expect([kept(), text().includes(copy.removed("a.jpg"))]).toEqual([["b.jpg"], true]);
    expect(browser.document.activeElement).toBe(named(copy.removeNamed("b.jpg"))[0]);
    await press(named(copy.removeNamed("b.jpg"))[0]);
    expect([text().includes(copy.emptyTitle), said()]).toEqual([true, copy.removed("b.jpg")]);
    expect(browser.document.activeElement).toBe(named(shell.newPost)[0]);
  });

  it("has no Remove all for one file", async () => {
    await signedIn();
    await worker.post({ files: [photo("a.jpg")] });
    await show();
    expect(named(copy.removeAll)).toEqual([]);
  });

  it("asks before it removes all, and tells it", async () => {
    await signedIn();
    await worker.post({ files: [photo("a.jpg"), photo("b.jpg")] });
    // Not under StrictMode: a dialog here says at once that it closed, and a browser does so later, which Dialog counts on.
    await show(Screen, Fragment);
    const region = find(node => node.getAttribute("role") === "status")[0];
    await press(named(copy.removeAll)[0]);
    expect([byTag("DIALOG").length, kept().length]).toEqual([1, 2]);
    await press(named(copy.question.keep)[0]);
    expect([byTag("DIALOG").length, kept().length]).toEqual([0, 2]);
    await press(named(copy.removeAll)[0]);
    await press(find(node => node.nodeName === "BUTTON" && node.textContent === copy.removeAll, byTag("DIALOG")[0])[0]);
    expect([kept(), text().includes(copy.emptyTitle)]).toEqual([[], true]);
    // The same element as before, or a screen reader says nothing.
    expect([said(), find(node => node.getAttribute("role") === "status")[0] === region]).toEqual([copy.removedAll, true]);
    expect(browser.document.activeElement).toBe(named(shell.newPost)[0]);
  });

  it("lets go of every picture's address, and makes none again for a file that stays", async () => {
    await signedIn();
    await worker.post({ files: [photo("a.jpg"), photo("b.jpg")] });
    await show();
    const before = [...addresses];
    expect(before).toHaveLength(2);
    await look();
    expect([...addresses]).toEqual(before);
    await press(named(copy.removeNamed("a.jpg"))[0]);
    expect(addresses.size).toBe(1);
    await act(async () => { root.render(null); });
    expect(addresses.size).toBe(0);
  });

  it("is empty at once when this person's uploads are stopped", async () => {
    await signedIn();
    await worker.post({ files: [photo("a.jpg")] });
    await show();
    await act(async () => { stopAll(null); });
    expect([text().includes("a.jpg"), addresses.size]).toEqual([false, 0]);
  });

  it("says that a share didn’t come through, once: the address doesn’t bring it back", async () => {
    await signedIn();
    app.query = "share=failed";
    await show();
    expect([text().includes(copy.shareFailed), text().includes(copy.missing)]).toEqual([true, false]);
    expect(app.replaced).toContain("/compose/shared");
    await look();
    expect(text()).toContain(copy.shareFailed);
    await act(async () => { root.render(null); });
    await show();
    expect(text()).not.toContain(copy.shareFailed);
  });

  it("says so when the files can’t be read, and reads them on Try again", async () => {
    await worker.post({ files: [photo("a.jpg")] });
    inbox.becomes("blocked");
    await show();
    expect(text()).toContain(copy.readFailed);
    inbox.becomes("works");
    await press(named(failures.tryAgain)[0]);
    expect(text()).toContain("a.jpg");
  });

  it("explains what Share is for when there is nothing", async () => {
    await show();
    expect([text().includes(copy.emptyTitle), text().includes(copy.emptyNote)]).toEqual([true, true]);
  });

  it("offers Add to someone who may upload, says that it is checking while that is asked, and offers it when asking fails", async () => {
    await signedIn();
    await worker.post({ files: [photo("a.jpg")] });
    app.allowed = undefined;
    await show();
    expect([named(copy.add), named(copy.checking)[0]?.getAttribute("aria-disabled"), text().includes(noConnection)]).toEqual([[], "true", false]);
    await press(named(copy.checking)[0]);
    expect([kept(), app.went]).toEqual([["a.jpg"], []]);
    app.allowed = new Error("Server Error");
    await show();
    expect([named(copy.add)[0]?.getAttribute("aria-disabled"), named(copy.checking)]).toEqual(["false", []]);
    app.allowed = { allowed: false };
    await show();
    expect([named(copy.add), text().includes(uploadMessage("phone_upload_off")), named(copy.removeNamed("a.jpg")).length]).toEqual([[], true, 1]);
    expect(text()).not.toContain(copy.missing);
    expect(text().indexOf(uploadMessage("phone_upload_off"))).toBeLessThan(text().indexOf("a.jpg"));
  });

  it("does not tell someone whose uploads are off to add what was left out", async () => {
    await signedIn();
    await worker.post({ files: [photo("a.jpg"), sized("b.heic", "image/heic", 5)] });
    app.allowed = { allowed: false };
    await show();
    const told = () => [copy.leftOut(1), copy.reasons.heic(1), uploadMessage("phone_upload_off")].map(words => text().includes(words));
    expect([told(), text().includes("a.jpg")]).toEqual([[false, false, true], true]);
    app.allowed = { allowed: true };
    await show();
    expect(told()).toEqual([true, true, false]);
  });

  it("says that uploads are off, with a way out, when every file of the share was left out", async () => {
    await signedIn();
    await worker.post({ files: [sized("b.heic", "image/heic", 5)] });
    app.allowed = { allowed: false };
    await show();
    expect([byTag("H2")[0]?.textContent, text().includes(uploadMessage("phone_upload_off")), named(copy.close).length]).toEqual([copy.heading, true, 1]);
    expect([copy.allLeftOut, copy.reasons.heic(1), copy.sharedAt("12:40 pm", 0), copy.emptyTitle].filter(words => text().includes(words))).toEqual([]);
  });

  it("stays the empty screen for someone whose uploads are off when nothing was shared", async () => {
    await signedIn();
    app.allowed = { allowed: false };
    await show();
    expect([text().includes(copy.emptyTitle), text().includes(uploadMessage("phone_upload_off"))]).toEqual([true, false]);
  });

  it("says when it is the connection that keeps Add waiting", async () => {
    await signedIn();
    await worker.post({ files: [photo("a.jpg")] });
    app.allowed = undefined;
    vi.stubGlobal("navigator", { onLine: false });
    await show();
    expect(text()).toContain(noConnection);
  });
});

describe("the line in the app frame", () => {
  it("counts the files, takes none, and looks again when the page is looked at", async () => {
    await signedIn();
    await show(Notice);
    expect(text()).toBe("");
    await worker.post({ files: [photo("a.jpg"), photo("b.jpg")] });
    await look();
    expect(text()).toBe(copy.notice(2) + copy.open);
    expect(byTag("A")[0].getAttribute("href")).toBe("/compose/shared");
    expect(kept()).toHaveLength(2);
    now += HOUR;
    await look();
    expect(text()).toBe("");
  });

  it("has its count at once on the next screen, without the files that were taken on the one before", async () => {
    await signedIn();
    await worker.post({ files: [photo("a.jpg"), photo("b.jpg")] });
    await show();
    const first = async () => {
      await act(async () => { root.render(null); });
      await act(async () => { root.render(createElement(Notice)); await Promise.resolve(); });
      const words = text(); // drawn once, before storage can have answered
      await settle();
      return words;
    };
    inbox.becomes("hangs");
    expect(await first()).toBe(copy.notice(2) + copy.open);
    inbox.letGo();
    await show();
    await worker.post({ files: [photo("later.jpg")] });
    await press(named(copy.add)[0]);
    inbox.becomes("hangs");
    expect(await first()).toBe("");
    inbox.letGo();
    await settle();
    expect(text()).toBe(copy.notice(1) + copy.open);
  });

  it("starts with nothing for the next person", async () => {
    await signedIn();
    await worker.post({ files: [photo("a.jpg")] });
    await show(Notice);
    expect(text()).not.toBe("");
    await act(async () => { root.render(null); stopAll(null); });
    inbox.becomes("hangs");
    await show(Notice);
    expect(text()).toBe("");
    inbox.letGo();
  });

  it("says nothing when storage is blocked", async () => {
    inbox.becomes("blocked");
    await show(Notice);
    await settle();
    expect(text()).toBe("");
  });
});
