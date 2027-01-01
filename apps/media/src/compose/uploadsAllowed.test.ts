// @vitest-environment node
import { act, createElement, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName, type FunctionReference } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPhoneUploads } from "../upload/phoneUploads";
import { Component as NewPost } from "../routes/Compose";
import { Component as Library } from "../routes/Media";
import { noConnection } from "../copy";
import { compose as copy } from "./copy";
import type { Words } from "./post";
import type { Session } from "./session";

// New post and the Media library as their routes draw them, each inside its own screen boundary, when the server can't say who may upload.
const browser = await vi.hoisted(async () => (await import("../testDom")).installDom());

/** The answer to `uploads.allowed`: undefined while it is asked, an Error when it failed. */
const server = vi.hoisted(() => ({ allowed: { allowed: true } as unknown, caption: null as null | Session }));

// As Convex does it: `useQuery` throws what the query failed with, and `useQueries` hands it back.
vi.mock("convex/react", () => {
  const name = (query: FunctionReference<"query">) => getFunctionName(query);
  const answer = (query: FunctionReference<"query">) => {
    if (name(query) === "media/uploads:allowed") return server.allowed;
    return name(query) === "media/library:indexStatus" ? { state: "ready", updatedAt: 1, updating: false, failed: false, folderUnavailable: false } : undefined;
  };
  const never = () => new Promise(() => {});
  const convex = {
    query: () => Promise.resolve([]), mutation: never, action: never,
    watchQuery: () => ({ localQueryResult: () => undefined, onUpdate: () => () => {} }),
    connectionState: () => ({ isWebSocketConnected: true }), subscribeToConnectionState: () => () => {},
  };
  const page = { results: [{ driveFileId: "a", name: "a.jpg", folder: "", folderId: "top", kind: "image", bytes: 1, width: null, height: null, durationMs: null, modifiedTime: 0, thumbnail: null }], status: "Exhausted", loadMore: () => {} };
  return {
    useConvex: () => convex,
    useMutation: () => never,
    usePaginatedQuery: () => page,
    useQuery: (query: FunctionReference<"query">) => {
      const found = answer(query);
      if (found instanceof Error) throw found;
      return found;
    },
    useQueries: (queries: Record<string, { query: FunctionReference<"query"> }>) => Object.fromEntries(Object.entries(queries).map(([key, { query }]) => [key, answer(query)])),
  };
});
vi.mock("react-router", () => ({
  useOutletContext: () => ({ name: "Alex Example", role: "editor" }),
  useNavigate: () => () => {},
  useSearchParams: () => [new URLSearchParams()],
  useLocation: () => ({ pathname: "/compose", search: "", hash: "", state: null }),
  useBlocker: () => ({ state: "unblocked" }),
  Link: () => null,
}));
// The caption box needs more of a browser than the stand-in has, so its words are shown plainly.
vi.mock("./CaptionPart", () => ({ CaptionPart: ({ words, session }: { words: Words; session: Session }) => { server.caption = session; return createElement("p", { id: "caption" }, words.caption); } }));
vi.mock("../upload/phoneStore", () => {
  const never = () => new Promise<never>(() => {});
  const store = createPhoneUploads({
    preparePhonePhoto: never, uploadPhoto: never, videos: { start: never, partUrls: never, recordPart: never, complete: never, abort: never },
    openUploads: () => Promise.resolve([]), myAssets: never, asset: never,
  });
  return { phoneStore: () => store };
});

type Node_ = ReturnType<typeof browser.document.createElement>;
let root: Root;
let container: Node_;
const find = (match: (node: Node_) => boolean, from: Node_ = container): Node_[] => [...(from.nodeType === 1 && match(from) ? [from] : []), ...from.childNodes.flatMap(child => find(match, child))];
const button = (words: string) => find(node => node.nodeName === "BUTTON" && node.textContent === words)[0];
const byClass = (name: string) => find(node => (node.getAttribute("class") ?? "").split(" ").includes(name));
const show = async (screen: ComponentType) => { await act(async () => { root.render(createElement(screen)); }); };
const answers = async (screen: ComponentType, allowed: unknown) => { server.allowed = allowed; await show(screen); };
const failed = () => new Error("Server Error");

beforeEach(() => {
  vi.stubGlobal("navigator", { onLine: true });
  vi.spyOn(console, "error").mockImplementation(() => {});
  browser.media("(pointer: coarse)", true);
  server.allowed = { allowed: true };
  server.caption = null;
  container = browser.document.body.appendChild(browser.document.createElement("div"));
  root = createRoot(container as unknown as Element);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  browser.document.body.removeChild(container);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("when the server can’t say who may upload", () => {
  it("leaves New post, its words, its files and the button on the screen", async () => {
    await show(NewPost);
    await act(async () => { server.caption!.update({ caption: "Kickoff day" }); });
    const input = button(copy.phone.add).nextSibling!;
    await act(async () => { input.files = [new File(["x"], "a.jpg", { type: "image/jpeg" })]; input.fire("change"); });
    expect(byClass("np-tile")).toHaveLength(1);

    await answers(NewPost, failed());
    expect(find(node => node.getAttribute("id") === "caption")[0]?.textContent).toBe("Kickoff day");
    expect(byClass("np-tile")).toHaveLength(1);
    expect(button(copy.add)).toBeDefined();
    expect(button(copy.phone.add).getAttribute("aria-disabled")).toBeNull();
  });

  it("opens New post all the same", async () => {
    server.allowed = failed();
    await show(NewPost);
    expect(byClass("np-form")).toHaveLength(1);
    expect(button(copy.phone.add)).toBeDefined();
    await answers(NewPost, { allowed: false });
    expect(button(copy.phone.add)).toBeUndefined();
  });

  it("leaves the Media library and the button on the screen", async () => {
    server.allowed = failed();
    await show(Library);
    expect(byClass("mtile")).toHaveLength(1);
    expect(button(copy.phone.newPost)).toBeDefined();
  });

  it("says that it is checking while that is asked, opens no picker then, and says when it is the connection", async () => {
    await answers(Library, undefined);
    const waiting = button(copy.phone.checking);
    const opened = vi.fn();
    waiting.nextSibling!.click = opened;
    await act(async () => { waiting.click(); });
    expect([waiting.getAttribute("aria-disabled"), opened.mock.calls.length, container.textContent.includes(noConnection)]).toEqual(["true", 0, false]);
    await show(() => null);
    vi.stubGlobal("navigator", { onLine: false });
    await show(Library);
    expect(container.textContent).toContain(noConnection);
  });
});
