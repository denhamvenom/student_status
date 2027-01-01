import { ConvexError } from "convex/values";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Gate } from "./Gate";
import { onStopAll, sawSignIn, sawUser } from "./upload/liveUploads";

// Uploads are tied to the account that started them. A server render runs no effects, so here a layout effect runs as the screen renders: that is
// before anything the screen renders under it, which is the order the browser gives too.

const server = vi.hoisted(() => ({ auth: { isLoading: false, isAuthenticated: true }, me: undefined as unknown, events: [] as string[], inbox: [] as string[], effects: true }));

vi.mock("react", async importOriginal => ({ ...await importOriginal<typeof import("react")>(), useLayoutEffect: (effect: () => void) => { if (server.effects) effect(); } }));
vi.mock("convex/react", () => ({ useConvexAuth: () => server.auth, useQueries: () => ({ me: server.me }) }));
vi.mock("./Shell", () => ({ Shell: ({ member }: { member: { name: string } }) => { server.events.push(`screens of ${member.name}`); return null; } }));
vi.mock("./share/inboxOwner", async () => {
  const { currentUser } = await import("./upload/liveUploads");
  return { inboxOf: async (userId: string) => { server.inbox.push(`${userId}, seen ${currentUser()}`); throw new Error("storage is blocked"); }, refuseInbox: () => { server.inbox.push("refused"); } };
});
vi.mock("./SignIn", () => ({ SignIn: () => null }));
vi.mock("./NoAccess", () => ({ NoAccess: () => null }));
vi.mock("./LoadFailure", () => ({ LoadFailure: () => null }));
vi.mock("./Loading", () => ({ Loading: () => null }));
vi.mock("./Connecting", () => ({ Connecting: () => { server.events.push("connecting"); return null; } }));

/** What `stopAll` was told: whether the saved hashes go too. */
onStopAll(forgetHashes => { server.events.push(forgetHashes ? "stopped, hashes gone" : "stopped, hashes kept"); });

const render = () => renderToStaticMarkup(createElement(Gate));
const person = (userId: string) => ({ role: "editor", name: userId, userId });

describe("who the uploads belong to", () => {
  beforeEach(() => {
    server.auth = { isLoading: false, isAuthenticated: true };
    server.me = person("ana");
    server.effects = true;
    render();
    server.events.length = 0;
  });

  it("shows no screens before the uploads have been told who this is", () => {
    server.effects = false;
    render();
    expect(server.events).toEqual([]);
  });

  it("stops everything of the earlier person before the next one's screens are shown", () => {
    server.me = person("ben");
    render();
    expect(server.events).toEqual(["stopped, hashes gone", "screens of ben"]);
  });

  it("stops at sign-out, and keeps the hashes for the same person", () => {
    server.auth = { isLoading: false, isAuthenticated: false };
    render();
    expect(server.events).toEqual(["stopped, hashes kept"]);
    server.events.length = 0;
    server.auth = { isLoading: false, isAuthenticated: true };
    render();
    expect(server.events).toEqual(["screens of ana"]);
  });

  it("stops when the server takes the person's access away", () => {
    server.me = new ConvexError("You do not have access to this. Ask a Coach.");
    render();
    expect(server.events).toEqual(["stopped, hashes kept"]);
  });

  it("stops nothing while a token is renewed", () => {
    render();
    render();
    expect(server.events).toEqual(["screens of ana", "screens of ana"]);
  });

  it("stops nothing, and waits on the screen that can say so, over a short loss of connection", () => {
    server.auth = { isLoading: true, isAuthenticated: false };
    server.me = undefined;
    render();
    server.auth = { isLoading: false, isAuthenticated: true };
    render();
    expect(server.events.splice(0)).toEqual(["connecting", "connecting"]);
    server.me = person("ana");
    render();
    expect(server.events).toEqual(["screens of ana"]);
  });

  it("stops nothing when React runs the effects twice, as StrictMode does", () => {
    for (let twice = 0; twice < 2; twice++) sawSignIn(false, true);
    for (let twice = 0; twice < 2; twice++) sawUser("ana");
    expect(server.events).toEqual([]);
  });
});

describe("whose the shared files are", () => {
  beforeEach(() => {
    server.auth = { isLoading: false, isAuthenticated: true };
    server.effects = true;
    server.events.length = server.inbox.length = 0;
  });

  it("is said after the uploads know the person, and the screens open though storage is blocked", () => {
    server.me = person("cleo");
    render();
    expect(server.inbox).toContain("cleo, seen cleo");
    expect(server.events.at(-1)).toBe("screens of cleo");
  });

  it("is nobody’s once access is refused, and the person’s again when it is given back", () => {
    server.me = new ConvexError("You do not have access to this. Ask a Coach.");
    render();
    expect(server.inbox).toEqual(["refused"]);
    server.me = person("cleo");
    render();
    expect(server.inbox.at(-1)).toBe("cleo, seen cleo");
  });

  it("is not asked while access is being found out, or when that fails", () => {
    for (const answer of [undefined, new Error("Server Error")]) { server.me = answer; render(); }
    expect(server.inbox).toEqual([]);
  });
});
