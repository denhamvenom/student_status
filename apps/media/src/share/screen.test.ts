// @vitest-environment node
import { act, createElement, Fragment, StrictMode, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uploadMessage } from "../../../../convex/lib/mediaUpload";
import { takeHanded, type ComposeIncoming } from "../compose/incoming";
import { failures } from "../copy";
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

const app = vi.hoisted(() => ({ allowed: { allowed: true } as unknown, query: "", went: [] as { to: string; state: { compose: unknown } }[] }));
vi.mock("convex/react", () => ({ useQueries: () => ({ allowed: app.allowed }) }));
vi.mock("react-router", async () => {
  const { createElement: make } = await import("react");
  const navigate = (to: string, options: { state: { compose: unknown } }) => { app.went.push({ to, state: options.state }); };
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
/** React draws and runs effects as `act` ends, so what those begin is given its time after it, and what that leads to once more. */
const settle = async () => { for (let turn = 0; turn < 2; turn++) await act(async () => { await inbox.settle(); }); };
const doing = async (run: () => void) => { await act(async () => { run(); }); await settle(); };
const press = async (node: Node_) => { await doing(() => node.click()); };
const show = async (screen: ComponentType = Screen, mode: typeof StrictMode | typeof Fragment = StrictMode) => { await doing(() => root.render(createElement(mode, null, createElement(screen)))); };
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
  it("says where they came from, groups them by share, and shows each with its name and size", async () => {
    await signedIn();
    await worker.post({ files: [photo("a.jpg"), sized("b.mp4", "video/mp4", 20_000_000)] });
    now += 60_000;
    await worker.post({ files: [photo("c.jpg")] });
    await show();
    expect(byTag("H2")[0].textContent).toBe(copy.heading);
    expect(byTag("H3").map(heading => heading.textContent)).toEqual([copy.sharedAt("12:40 pm"), copy.sharedAt("12:41 pm")]);
    expect([text().includes("a.jpg1.5 MB"), text().includes("b.mp420.0 MB")]).toEqual([true, true]);
    expect([byTag("IMG").length, byTag("VIDEO").length]).toEqual([2, 1]);
    expect(["a.jpg", "b.mp4", "c.jpg"].map(name => named(copy.removeNamed(name)).length)).toEqual([1, 1, 1]);
    expect(text()).toContain(copy.arrived(1));
    expect(text()).not.toContain(copy.signedOut);
  });

  it("says when nobody was signed in", async () => {
    await worker.post({ files: [photo("a.jpg")] });
    await show();
    expect(text()).toContain(copy.signedOut);
  });

  it("says how many were left out and why", async () => {
    await signedIn();
    await worker.post({ files: [photo("a.jpg"), sized("b.heic", "image/heic", 5), sized("c.pdf", "application/pdf", 5), sized("d.pdf", "application/pdf", 5), photo("e.jpg", 30_000_000)] });
    await show();
    expect(text()).toContain(`${copy.arrived(5)} ${copy.leftOut(4)}`);
    expect(byTag("UL")[0].childNodes.map(item => item.textContent)).toEqual([copy.reasons.heic(1), copy.reasons.kind(2), copy.reasons.large(1)]);
    expect(text()).not.toContain("b.heic");
  });

  it("says so when every file was left out, and offers nothing to add", async () => {
    await signedIn();
    await worker.post({ files: [sized("b.heic", "image/heic", 5)] });
    await show();
    expect(text()).toContain(copy.reasons.heic(1));
    expect([named(copy.add), named(copy.removeAll)]).toEqual([[], []]);
  });

  it("uploads and takes nothing before Add, then opens New post with what the inbox holds", async () => {
    const person = await signedIn();
    await worker.post({ files: [photo("a.jpg")] });
    await show();
    expect([kept(), app.went]).toEqual([["a.jpg"], []]);
    await worker.post({ files: [photo("later.jpg")] }); // not on the screen yet
    await doing(() => { const [add] = named(copy.add); add.click(); add.click(); });
    expect(app.went.map(({ to }) => to)).toEqual(["/compose"]);
    const handed = takeHanded((app.went[0].state.compose as ComposeIncoming).phone!);
    expect(handed.map(one => [fileOf(one).name, "as" in one && one.as])).toEqual([["a.jpg", person], ["later.jpg", person]]);
    expect([kept(), inbox.fact("leftOut")]).toEqual([[], undefined]);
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
    expect(text()).toContain(copy.emptyTitle);
    expect(browser.document.activeElement.getAttribute("class")).toBe("sh");
  });

  it("asks before it removes all", async () => {
    await signedIn();
    await worker.post({ files: [photo("a.jpg"), photo("b.jpg")] });
    // Not under StrictMode: a dialog here says at once that it closed, and a browser does so later, which Dialog counts on.
    await show(Screen, Fragment);
    await press(named(copy.removeAll)[0]);
    expect([byTag("DIALOG").length, kept().length]).toEqual([1, 2]);
    await press(named(copy.question.keep)[0]);
    expect([byTag("DIALOG").length, kept().length]).toEqual([0, 2]);
    await press(named(copy.removeAll)[0]);
    await press(find(node => node.nodeName === "BUTTON" && node.textContent === copy.removeAll, byTag("DIALOG")[0])[0]);
    expect([kept(), text().includes(copy.emptyTitle)]).toEqual([[], true]);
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

  it("says that a share didn’t come through", async () => {
    await signedIn();
    app.query = "share=failed";
    await show();
    expect(text()).toContain(copy.shareFailed);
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

  it("offers Add only to someone who may upload, and keeps its place while that is asked", async () => {
    await signedIn();
    await worker.post({ files: [photo("a.jpg")] });
    app.allowed = undefined;
    await show();
    const unseen = () => named(copy.add)[0]?.getAttribute("class")?.includes("np-unseen");
    expect(unseen()).toBe(true);
    app.allowed = new Error("Server Error");
    await show();
    expect(unseen()).toBe(true);
    app.allowed = { allowed: false };
    await show();
    expect([named(copy.add), text().includes(uploadMessage("phone_upload_off")), named(copy.removeNamed("a.jpg")).length]).toEqual([[], true, 1]);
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

  it("says nothing when storage is blocked", async () => {
    inbox.becomes("blocked");
    await show(Notice);
    await settle();
    expect(text()).toBe("");
  });
});
