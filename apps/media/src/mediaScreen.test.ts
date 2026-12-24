// @vitest-environment node
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StaffRole } from "./access";
import { mediaLibrary as copy } from "./copy";
import type { LibraryFile, LibraryFolder, LibraryStatus } from "./mediaLibrary";
import { Component as Media } from "./routes/Media";

// The screen is run by the real react-dom, so clicks, effects and focus happen as in the app. No DOM library is installed, so the little
// of a browser that react-dom needs stands here. It has no layout or styles: what something looks like is checked in the running app.
const browser = vi.hoisted(() => {
  type Listener = (event: object) => void;
  class FakeNode {
    parentNode: FakeNode | null = null;
    childNodes: FakeNode[] = [];
    nodeValue = "";
    value = "";
    namespaceURI = "http://www.w3.org/1999/xhtml";
    attributes = new Map<string, string>();
    listeners = new Map<string, Set<Listener>>();
    style: Record<string, unknown> = { setProperty: () => {}, removeProperty: () => {} };
    nodeType: number;
    nodeName: string;
    ownerDocument: FakeDocument | null;
    constructor(nodeType: number, nodeName: string, ownerDocument: FakeDocument | null) {
      this.nodeType = nodeType;
      this.nodeName = nodeName;
      this.ownerDocument = ownerDocument;
    }
    get tagName() { return this.nodeName; }
    get type() { return this.attributes.get("type") ?? ""; }
    set type(value: string) { this.attributes.set("type", value); }
    get firstChild(): FakeNode | null { return this.childNodes[0] ?? null; }
    get lastChild(): FakeNode | null { return this.childNodes[this.childNodes.length - 1] ?? null; }
    get nextSibling(): FakeNode | null { const all = this.parentNode?.childNodes; return all ? all[all.indexOf(this) + 1] ?? null : null; }
    get textContent(): string { return this.nodeType === 3 ? this.nodeValue : this.childNodes.filter(child => child.nodeType !== 8).map(child => child.textContent).join(""); }
    set textContent(text: string) {
      for (const child of [...this.childNodes]) this.removeChild(child);
      if (text) this.appendChild((this.ownerDocument as FakeDocument).createTextNode(text));
    }
    contains(other: FakeNode | null): boolean { for (let node = other; node; node = node.parentNode) if (node === this) return true; return false; }
    appendChild(child: FakeNode) { return this.insertBefore(child, null); }
    insertBefore(child: FakeNode, before: FakeNode | null) {
      child.parentNode?.removeChild(child);
      this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, child);
      child.parentNode = this;
      return child;
    }
    removeChild(child: FakeNode) {
      // As in a browser: focus is lost to the body when what holds it leaves the page.
      const owner = this.ownerDocument;
      if (owner && child.contains(owner.activeElement)) owner.activeElement = owner.body;
      this.childNodes.splice(this.childNodes.indexOf(child), 1);
      child.parentNode = null;
      return child;
    }
    setAttribute(name: string, value: unknown) { this.attributes.set(name, String(value)); }
    setAttributeNS(_namespace: string, name: string, value: unknown) { this.setAttribute(name, value); }
    getAttribute(name: string) { return this.attributes.get(name) ?? null; }
    hasAttribute(name: string) { return this.attributes.has(name); }
    removeAttribute(name: string) { this.attributes.delete(name); }
    addEventListener(type: string, listener: Listener) { this.listeners.set(type, (this.listeners.get(type) ?? new Set()).add(listener)); }
    removeEventListener(type: string, listener: Listener) { this.listeners.get(type)?.delete(listener); }
    fire(type: string) {
      const event = { type, target: this, bubbles: true, timeStamp: Date.now(), preventDefault: () => {}, stopPropagation: () => {} };
      for (let node: FakeNode | null = this as FakeNode; node; node = node.parentNode) for (const listener of [...(node.listeners.get(type) ?? [])]) listener(event);
    }
    scrollIntoView() {}
    focus(options?: { preventScroll?: boolean }) {
      const owner = this.ownerDocument as FakeDocument;
      owner.lastFocus = options;
      if (owner.activeElement === this) return;
      owner.activeElement = this;
      this.fire("focusin");
    }
  }
  class FakeDocument extends FakeNode {
    documentElement: FakeNode;
    body: FakeNode;
    activeElement: FakeNode;
    lastFocus: { preventScroll?: boolean } | undefined;
    defaultView: unknown = null;
    oninput = null;
    constructor() {
      super(9, "#document", null);
      this.documentElement = this.appendChild(this.createElement("html"));
      this.body = this.documentElement.appendChild(this.createElement("body"));
      this.activeElement = this.body;
    }
    createElement(name: string) { return new FakeNode(1, name.toUpperCase(), this); }
    createElementNS(namespace: string, name: string) { const node = new FakeNode(1, name, this); node.namespaceURI = namespace; return node; }
    createTextNode(text: string) { const node = new FakeNode(3, "#text", this); node.nodeValue = text; return node; }
    createComment(text: string) { const node = new FakeNode(8, "#comment", this); node.nodeValue = text; return node; }
  }
  const document = new FakeDocument();
  const window = {
    document, HTMLIFrameElement: class {}, addEventListener: () => {}, removeEventListener: () => {},
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    setTimeout: (run: () => void, ms: number) => setTimeout(run, ms), clearTimeout: (id: number) => clearTimeout(id),
    setInterval: (run: () => void, ms: number) => setInterval(run, ms), clearInterval: (id: number) => clearInterval(id),
  };
  document.defaultView = window;
  Object.assign(globalThis, { window, document, IS_REACT_ACT_ENVIRONMENT: true });
  return { document };
});

type Page = { results: LibraryFile[]; status: "LoadingFirstPage" | "CanLoadMore" | "LoadingMore" | "Exhausted" };
type Args = { text?: string; folderId?: string };

// Only the edges are stood in for: the server calls and the signed-in person.
const mocks = vi.hoisted(() => ({
  role: "editor", status: undefined as unknown, asked: [] as unknown[],
  page: (() => undefined) as (args: unknown) => unknown,
  refresh: vi.fn(), loadMore: vi.fn(), folders: vi.fn(), navigate: vi.fn(),
}));
vi.mock("convex/react", () => {
  const convex = { query: () => mocks.folders() as Promise<unknown> };
  return {
    useQuery: () => mocks.status,
    useMutation: () => mocks.refresh,
    useConvex: () => convex,
    usePaginatedQuery: (_query: unknown, args: unknown) => {
      if (args === "skip") return { results: [], status: "LoadingFirstPage", loadMore: mocks.loadMore };
      mocks.asked.push(args);
      return { ...(mocks.page(args) as object), loadMore: mocks.loadMore };
    },
  };
});
vi.mock("react-router", () => ({ useOutletContext: () => ({ name: "Alex Example", role: mocks.role }), useNavigate: () => mocks.navigate }));

type Health = Partial<{ updating: boolean; failed: boolean; folderUnavailable: boolean }>;
const ready = (health: Health = {}, updatedAt = 1_000): LibraryStatus => ({ state: "ready", updatedAt, updating: false, failed: false, folderUnavailable: false, ...health });
const notRead = (health: Health = {}): LibraryStatus => ({ state: "notIndexed", updating: false, failed: false, folderUnavailable: false, ...health });

const file = (id: string, extra: Partial<LibraryFile> = {}): LibraryFile => ({
  driveFileId: id, name: `${id}.jpg`, folder: "", folderId: "top", kind: "image", bytes: 2_000, width: null, height: null, durationMs: null, modifiedTime: 0,
  thumbnail: { url: `https://example.test/${id}`, width: 400, height: 300 }, ...extra,
});
const all = (...ids: string[]): Page => ({ results: ids.map(id => file(id)), status: "Exhausted" });
const loading: Page = { results: [], status: "LoadingFirstPage" };
const kickoff: LibraryFolder = { folderId: "kick", name: "Kickoff", path: "Kickoff" };

type Node_ = ReturnType<typeof browser.document.createElement>;
let root: Root;
let container: Node_;

const find = (match: (node: Node_) => boolean, from: Node_ = container): Node_[] =>
  [...(from.nodeType === 1 && match(from) ? [from] : []), ...from.childNodes.flatMap(child => find(match, child))];
const byClass = (name: string) => find(node => (node.getAttribute("class") ?? "").split(" ").includes(name));
const button = (label: string) => find(node => node.nodeName === "BUTTON" && node.textContent === label)[0];
const said = () => find(node => node.getAttribute("role") === "status" && node.getAttribute("class") === "sr" && node.parentNode?.getAttribute("class") === "lib-main")[0]?.textContent;
const names = () => byClass("mtile").map(tile => find(node => node.nodeName === "STRONG", tile)[0].textContent).sort();
const headings = () => find(node => node.nodeName === "H2").map(node => node.textContent);
const note = () => byClass("empty-note")[0]?.textContent;
const pick = (name: string) => byClass("mtile-pick").find(node => find(child => child.nodeName === "STRONG", node)[0].textContent === name) as Node_;
const picked = () => byClass("mtile-pick").filter(node => node.getAttribute("aria-pressed") === "true").map(node => find(child => child.nodeName === "STRONG", node)[0].textContent).sort();
const bar = () => byClass("selbar")[0];

/** Draws the screen, again after the stand-ins change, and lets effects and the folder read finish. */
async function show() { await act(async () => { root.render(createElement(Media)); }); }
async function click(node: Node_) { await act(async () => { node.focus(); node.fire("click"); }); }
async function search(text: string) {
  const box = find(node => node.nodeName === "INPUT")[0];
  await act(async () => { box.value = text; box.fire("input"); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)); });
}

beforeEach(() => {
  mocks.role = "editor";
  mocks.status = ready();
  mocks.asked = [];
  mocks.page = () => all("a", "b");
  mocks.refresh.mockReset().mockResolvedValue(null);
  mocks.loadMore.mockReset();
  mocks.navigate.mockReset();
  mocks.folders.mockReset().mockResolvedValue([kickoff]);
  container = browser.document.body.appendChild(browser.document.createElement("div"));
  root = createRoot(container as unknown as Element);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  browser.document.body.removeChild(container);
});

describe("Check now", () => {
  it.each(["editor", "reviewer"] as StaffRole[])("is not offered to a %s", async role => {
    mocks.role = role;
    await show();
    expect(names()).toEqual(["a.jpg", "b.jpg"]);
    expect(button(copy.checkNow)).toBeUndefined();
  });

  it("is offered to an Admin, and asks the server", async () => {
    mocks.role = "admin";
    await show();
    await click(button(copy.checkNow));
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it("is not offered when the Drive is off", async () => {
    mocks.role = "admin";
    mocks.status = { state: "off" };
    await show();
    expect(button(copy.checkNow)).toBeUndefined();
  });

  it.each([
    [new ConvexError({ code: "index_busy", message: "The library is already being updated." }), "The library is already being updated."],
    [new Error("socket closed"), "The library couldn’t be updated. Check your connection and choose Check now again."],
  ])("shows why it did not work", async (error, words) => {
    mocks.role = "admin";
    mocks.refresh.mockRejectedValue(error);
    await show();
    await click(button(copy.checkNow));
    expect(find(node => node.getAttribute("role") === "alert")[0].textContent).toBe(words);
  });
});

describe("what each state says to an Editor and to an Admin", () => {
  const OFF = "The team Drive isn’t connected";
  const SHUT = "The team Drive can’t be opened";
  it.each([
    ["editor", { state: "off" }, OFF, "Photos and videos show up here once it’s connected. Ask a Coach if you need them now."],
    ["admin", { state: "off" }, OFF, "Ask the person who set up Venom Media to connect it."],
    ["editor", ready({ folderUnavailable: true }), SHUT, "Venom Media can’t get into it right now. Contact a Coach."],
    ["admin", ready({ folderUnavailable: true }), SHUT, "Check that Venom Media can still view it in Google Drive, then choose Check now. If that doesn’t help, ask the person who set up Venom Media."],
    ["editor", notRead({ updating: true }), "Reading the team Drive…", "Files show up here as they’re found."],
    ["admin", notRead({ updating: true }), "Reading the team Drive…", "Files show up here as they’re found."],
    ["editor", notRead({ failed: true }), "The team Drive couldn’t be read", "Venom Media tries again by itself. If this is still here in an hour, contact a Coach."],
    ["admin", notRead({ failed: true }), "The team Drive couldn’t be read", "Choose Check now. If it fails again, ask the person who set up Venom Media."],
    ["editor", notRead(), "The team Drive hasn’t been read yet", "It happens by itself. Check back in 10 minutes."],
    ["admin", notRead(), "The team Drive hasn’t been read yet", "It happens by itself. Check back in 10 minutes."],
    ["editor", ready(), "No media", "Photos and videos added to the team Shared Drive show up here by themselves, usually within 10 minutes."],
    ["admin", ready(), "No media", "Photos and videos added to the team Shared Drive show up here by themselves, usually within 10 minutes."],
  ] as const)("%s: %o", async (role, status, title, words) => {
    mocks.role = role;
    mocks.status = status;
    mocks.page = () => all();
    await show();
    expect(headings()).toEqual([title]);
    expect(note()).toBe(words);
  });

  it.each(["editor", "admin"])("says nothing matches to an %s, with a way back", async role => {
    mocks.role = role;
    mocks.page = args => ((args as Args).text ? all() : all("a"));
    await show();
    await search("zzz");
    expect(headings()).toEqual(["No matches"]);
    expect(note()).toBe("Try another word or folder.");
    expect(button("Show all media")).toBeDefined();
  });

  it.each([
    ["editor", "contact a Coach."],
    ["admin", "ask the person who set up Venom Media."],
  ])("tells an %s about an unfinished update, without also promising that files arrive", async (role, ending) => {
    mocks.role = role;
    mocks.status = ready({ failed: true });
    mocks.page = () => all();
    await show();
    expect(byClass("lib-note")[0].textContent).toBe(`The last update didn’t finish, so new files may be missing. It tries again by itself; if this is still here tomorrow, ${ending}`);
    expect(headings()).toEqual(["No media"]);
    expect(note()).toBeUndefined();
  });
});

describe("while a new folder or search loads", () => {
  it("keeps the old pictures, dimmed, until the new ones arrive", async () => {
    let arrived = false;
    mocks.page = args => ((args as Args).folderId ? (arrived ? all("k") : loading) : all("a", "b"));
    await show();
    expect(byClass("lib-stale")).toHaveLength(0);
    await click(button("Kickoff"));
    expect(names()).toEqual(["a.jpg", "b.jpg"]);
    expect(byClass("lib-stale")).toHaveLength(1);
    expect(byClass("lib-stale")[0].getAttribute("aria-busy")).toBe("true");
    arrived = true;
    await show();
    expect(names()).toEqual(["k.jpg"]);
    expect(byClass("lib-stale")).toHaveLength(0);
  });

  it("shows loading tiles, not the old “No matches”, when there were no pictures", async () => {
    mocks.page = args => ((args as Args).text === "zzz" ? all() : (args as Args).text ? loading : all("a"));
    await show();
    await search("zzz");
    expect(headings()).toEqual(["No matches"]);
    await search("kick");
    expect(headings()).toEqual([]);
    expect(byClass("lib-skel").length).toBeGreaterThan(0);
  });
});

describe("keyboard focus", () => {
  it("goes to the “All media” chip after “Show all media”, not to the search box", async () => {
    mocks.page = args => ((args as Args).text ? all() : all("a"));
    await show();
    await search("zzz");
    await click(button("Show all media"));
    expect(browser.document.activeElement).toBe(button("All media"));
    expect(find(node => node.nodeName === "INPUT")[0].value).toBe("");
  });

  it("goes to the list, without scrolling, when the last page takes “Show more media” with it", async () => {
    let page: Page = { results: [file("a")], status: "CanLoadMore" };
    mocks.page = () => page;
    await show();
    await click(button("Show more media"));
    expect(mocks.loadMore).toHaveBeenCalledTimes(1);
    page = { ...page, status: "LoadingMore" };
    await show();
    page = all("a", "b");
    await show();
    expect(button("Show more media")).toBeUndefined();
    expect(browser.document.activeElement).toBe(find(node => node.getAttribute("role") === "list")[0]);
    expect(browser.document.lastFocus).toEqual({ preventScroll: true });
  });

  it("stays where the person moved it while the last page was loading", async () => {
    let page: Page = { results: [file("a")], status: "CanLoadMore" };
    mocks.page = () => page;
    await show();
    await click(button("Show more media"));
    button("All media").focus();
    page = all("a", "b");
    await show();
    expect(browser.document.activeElement).toBe(button("All media"));
  });
});

describe("a chosen folder", () => {
  const pressed = () => find(node => node.getAttribute("aria-pressed") === "true").map(node => node.textContent);

  it("is let go when the list read after an update no longer has it", async () => {
    await show();
    await click(button("Kickoff"));
    expect(pressed()).toEqual(["Kickoff"]);
    mocks.folders.mockResolvedValue([]);
    mocks.status = ready({}, 2_000);
    mocks.asked = [];
    await show();
    expect(pressed()).toEqual(["All media"]);
    expect(mocks.asked.at(-1)).toEqual({});
  });

  it("is kept while the new list is still on its way", async () => {
    await show();
    await click(button("Kickoff"));
    mocks.folders.mockReturnValue(new Promise(() => {}));
    mocks.status = ready({}, 2_000);
    await show();
    expect(mocks.folders).toHaveBeenCalledTimes(2);
    expect(pressed()).toEqual(["Kickoff"]);
  });
});

describe("what a screen reader is told", () => {
  it("counts the files of a folder that has been read", async () => {
    await show();
    expect(said()).toBe("2 files shown");
  });

  it("says once that the Drive is being read, however many files have come in", async () => {
    mocks.status = notRead({ updating: true });
    await show();
    expect(said()).toBe("Reading the team Drive…");
    mocks.page = () => all("a", "b", "c", "d");
    await show();
    expect(names()).toHaveLength(4);
    expect(said()).toBe("Reading the team Drive…");
    mocks.status = notRead();
    await show();
    expect(said()).toBe("Reading the team Drive…");
  });
});

describe("a tile", () => {
  it("is shaped like its preview, not like the original’s width and height", async () => {
    // A phone photo stored sideways: Drive gives 4000 wide by 3000 high, and the preview, already turned upright, is taller than wide.
    mocks.page = () => ({ results: [file("turned", { width: 4000, height: 3000, thumbnail: { url: "https://example.test/turned", width: 300, height: 400 } })], status: "Exhausted" });
    await show();
    expect(byClass("mtile-pic")[0].style.aspectRatio).toBeCloseTo(0.75);
  });
});

describe("choosing files", () => {
  it("keeps the choice through a search, and hands every chosen file to New post", async () => {
    mocks.page = args => ((args as Args).text ? all("z") : all("a", "b"));
    await show();
    expect(bar()).toBeUndefined();
    await click(pick("a.jpg"));
    await search("zzz");
    await click(pick("z.jpg"));
    await search("");
    expect(picked()).toEqual(["a.jpg"]);
    expect(find(node => node.nodeName === "SPAN", bar())[0].textContent).toBe("2 selected");
    await click(button("Use in post"));
    expect(mocks.navigate).toHaveBeenCalledWith("/compose", { state: { compose: { driveFiles: [
      { driveFileId: "a", name: "a.jpg", kind: "image" },
      { driveFileId: "z", name: "z.jpg", kind: "image" },
    ] } } });
  });

  it("takes a file out again, and Clear empties the choice", async () => {
    await show();
    await click(pick("a.jpg"));
    await click(pick("b.jpg"));
    await click(pick("a.jpg"));
    expect(picked()).toEqual(["b.jpg"]);
    await click(button("Clear"));
    expect(picked()).toEqual([]);
    expect(bar()).toBeUndefined();
  });

  it("stops at 10, and says why on the files left over", async () => {
    const ids = Array.from({ length: 11 }, (_, index) => `f${index}`);
    mocks.page = () => all(...ids);
    await show();
    for (const id of ids) await click(pick(`${id}.jpg`));
    expect(picked()).toHaveLength(10);
    expect(pick("f10.jpg").getAttribute("aria-disabled")).toBe("true");
    expect(find(node => node.getAttribute("class") === "mtile-why").map(node => node.textContent)).toEqual(["Limit of 10 reached"]);
  });
});
