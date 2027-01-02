// @vitest-environment node
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Page } from "../session";
import { CLEAR_KEY, FILES, LEFT_OUT, OWNER, type StoredFile } from "./inboxStore";
import { fakeInboxDatabase, shareWorker, sized } from "./testing";

// Whose shared files are, how long they stay, and what signing out does to them. The worker, the sign-out guard and the page's side are the real ones;
// the browser's database is a stand-in. A page that has signed out stays that way, so each load of the app takes the modules anew.

const HOUR = 60 * 60 * 1000;
const START = Date.UTC(2027, 0, 5, 18);
const MARK = "venom-media:signed-out";
const FLAG = "venom-media:signing-out";
const never = () => new Promise<never>(() => {});
const photo = (name: string) => sized(name, "image/jpeg", 1000);

function phone() {
  const inbox = fakeInboxDatabase();
  const data = new Map<string, string>();
  const clock = { now: START };
  vi.spyOn(Date, "now").mockImplementation(() => clock.now);
  const storage = {
    get length() { return data.size; },
    key: (index: number) => [...data.keys()][index] ?? null,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  };
  vi.stubGlobal("localStorage", storage);
  const useDatabase = () => vi.stubGlobal("indexedDB", inbox.indexedDB);
  useDatabase();
  const worker = shareWorker(inbox, () => clock.now);

  return {
    inbox, data, clock, worker,
    names: () => inbox.rows<StoredFile>("files").map(row => row.file.name),
    share: (...names: string[]) => worker.post({ files: names.map(photo) }),
    becomes(mode: Parameters<typeof inbox.becomes>[0]) { inbox.becomes(mode); useDatabase(); },
    /** A load of the app: the guard runs, as in main.tsx, before anyone is known. */
    async load({ locks = false } = {}) {
      vi.resetModules();
      const session = await import("../session");
      const uploads = await import("../upload/liveUploads");
      const owner = await import("./inboxOwner");
      const mine = await import("./inbox");
      const events = new EventTarget();
      const page = {
        addEventListener: events.addEventListener.bind(events),
        document: { addEventListener: () => {}, visibilityState: "visible" },
        localStorage: storage, sessionStorage: storage, navigator: locks ? { locks: { request: async (_name: string, run: () => unknown) => run() } } : {}, history: { replaceState: () => {} }, location: { replace: () => {} },
      } as unknown as Page;
      session.guardSignOut(page);
      return {
        ...mine, session, page, uploads, owner,
        /** Add, for a screen that shows everything there is. */
        takeAll: () => mine.takeInbox(inbox.rows<StoredFile>("files").map(({ id }) => id)),
        signIn(userId: string) { uploads.sawSignIn(false, true); uploads.sawUser(userId); return owner.inboxOf(userId); },
        names: async () => (await mine.readInbox()).files.map(({ file }) => file.name),
        fire: (type: string, extra: object = {}) => { events.dispatchEvent(Object.assign(new Event(type), extra)); },
      };
    },
  };
}
type App = Awaited<ReturnType<ReturnType<typeof phone>["load"]>>;

beforeAll(async () => { await import("../session"); await import("./inbox"); }, 60_000);
beforeEach(() => { vi.restoreAllMocks(); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("whose the files are", () => {
  it("gives a signed-in person what they shared, with who it was read for", async () => {
    const { share, load } = phone();
    const first = await load();
    await first.signIn("ana");
    await share("a.jpg");
    const app = await load();
    await app.signIn("ana");
    const { files, last } = await app.readInbox();
    expect(files.map(({ as, signedOut, file }) => [as, signedOut, file.name])).toEqual([["ana", false, "a.jpg"]]);
    expect(last?.arrived).toBe(1);
  });

  it("keeps a hash of the person and never their id", async () => {
    const { inbox, share, load } = phone();
    const app = await load();
    await app.signIn("user-ana-123");
    await share("a.jpg");
    expect(inbox.fact(OWNER)).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify([inbox.rows("files"), inbox.rows("facts")])).not.toContain("user-ana-123");
    expect(await app.owner.ownerHash("user-ana-123")).not.toBe(await app.owner.ownerHash("user-ben-123"));
  });

  it("deletes another person's files, and what was said about them, before anything is shown", async () => {
    const { inbox, names, share, load } = phone();
    await (await load()).signIn("ana");
    await share("anas.jpg");
    const app = await load();
    app.uploads.sawUser("ben");
    // Nobody has asked for the inbox to be made theirs: the first read does that by itself.
    expect(await app.readInbox()).toEqual({ files: [], last: null });
    expect(names()).toEqual([]);
    expect(inbox.fact(LEFT_OUT)).toBeUndefined();
    expect(inbox.fact(OWNER)).toBe(await app.owner.ownerHash("ben"));
  });

  it("gives files shared while nobody was signed in to the next person, once, and says how they came", async () => {
    const { share, load } = phone();
    await share("a.jpg");
    const app = await load();
    await app.signIn("ana");
    expect((await app.readInbox()).files.map(file => file.signedOut)).toEqual([true]);
    const next = await load();
    await next.signIn("ben");
    expect(await next.names()).toEqual([]);
  });

  it("writes nobody in when the person changed, or was refused, while it was being worked out", async () => {
    const { inbox, load } = phone();
    const app = await load();
    const anas = app.signIn("ana");
    const bens = app.signIn("ben");
    await expect(anas).rejects.toThrow();
    await bens;
    expect(inbox.fact(OWNER)).toBe(await app.owner.ownerHash("ben"));
    const again = app.signIn("ana");
    app.owner.refuseInbox();
    await expect(again).rejects.toThrow();
    await inbox.settle();
    expect(inbox.fact(OWNER)).toBeUndefined();
  });

  it("clears when access is refused, and is the person's again when it is given back", async () => {
    const { inbox, names, share, load } = phone();
    const app = await load();
    await app.signIn("ana");
    await share("a.jpg");
    app.owner.refuseInbox();
    await inbox.settle();
    expect([names(), inbox.rows("facts")]).toEqual([[], []]);
    await app.signIn("ana");
    await share("b.jpg");
    expect(await app.names()).toEqual(["b.jpg"]);
  });

  it("drops an answer that comes after the person has left", async () => {
    const { share, load } = phone();
    const app = await load();
    await app.signIn("ana");
    await share("a.jpg");
    const reading = app.readInbox(), taking = app.takeAll();
    app.uploads.sawUser("ben");
    await expect(reading).rejects.toThrow();
    await expect(taking).rejects.toThrow();
  });

  it("drops what was read when the person leaves in the middle of it", async () => {
    const { inbox, share, load } = phone();
    const app = await load();
    await app.signIn("ana");
    await share("a.jpg");
    inbox.onRead(() => { app.uploads.sawUser("ben"); });
    await expect(app.readInbox()).rejects.toThrow();
  });

  it("does all of it harmlessly twice, as StrictMode does", async () => {
    const { share, load } = phone();
    await share("a.jpg");
    const app = await load();
    await Promise.all([app.signIn("ana"), app.signIn("ana")]);
    const [one, two] = await Promise.all([app.takeAll(), app.takeAll()]);
    expect([one.length, two.length]).toEqual([1, 0]);
  });
});

describe("how long the files stay", () => {
  it.each([["an hour after they arrived", HOUR], ["when the clock was set back", -1]])("deletes them on a read %s", async (_when, later) => {
    const { clock, names, share, load } = phone();
    const app = await load();
    await app.signIn("ana");
    await share("a.jpg");
    clock.now += later;
    expect(await app.readInbox()).toEqual({ files: [], last: null });
    expect(names()).toEqual([]);
  });

  it("does not add time for a look or for another share", async () => {
    const { clock, share, load } = phone();
    const app = await load();
    await app.signIn("ana");
    await share("old.jpg");
    clock.now += HOUR - 1;
    await share("new.jpg");
    expect(await app.names()).toEqual(["old.jpg", "new.jpg"]);
    clock.now += 1;
    expect(await app.names()).toEqual(["new.jpg"]);
  });

  it("does not add a file whose hour ended while the screen was open", async () => {
    const { clock, names, share, load } = phone();
    const app = await load();
    await app.signIn("ana");
    await share("old.jpg");
    clock.now += HOUR / 2;
    await share("new.jpg");
    await app.readInbox();
    clock.now += HOUR / 2;
    expect((await app.takeAll()).map(({ shared }) => shared.name)).toEqual(["new.jpg"]);
    expect(names()).toEqual([]);
  });

  it("deletes old files when a person is given the inbox", async () => {
    const { clock, names, share, load } = phone();
    await share("a.jpg");
    clock.now += HOUR;
    await (await load()).signIn("ana");
    expect(names()).toEqual([]);
  });
});

describe("adding and removing", () => {
  async function opened() {
    const all = phone();
    const app = await all.load();
    await app.signIn("ana");
    await all.share("a.jpg", "b.jpg");
    return { ...all, app };
  }

  it("leaves the files there for a look, and nothing at all once they are taken", async () => {
    const { inbox, names, app } = await opened();
    await app.readInbox();
    expect(names()).toEqual(["a.jpg", "b.jpg"]);
    expect((await app.takeAll()).map(({ shared, as }) => [shared.name, as])).toEqual([["a.jpg", "ana"], ["b.jpg", "ana"]]);
    expect([names(), inbox.fact(LEFT_OUT)]).toEqual([[], undefined]);
  });

  it("takes only what was shown and is still there, in that order, and leaves what came since with what was said about it", async () => {
    const { inbox, names, app, share } = await opened();
    await share("c.jpg");
    const [a, b, c] = (await app.readInbox()).files.map(({ id }) => id);
    await app.removeFromInbox(a);
    await share("later.jpg");
    expect((await app.takeInbox([c, a, b])).map(({ shared }) => shared.name)).toEqual(["c.jpg", "b.jpg"]);
    expect([names(), inbox.fact(LEFT_OUT)]).toEqual([["later.jpg"], expect.anything()]);
    expect(await app.takeInbox([c, a, b])).toEqual([]);
    expect(names()).toEqual(["later.jpg"]);
  });

  it("removes everything at Remove all, also what came since", async () => {
    const { inbox, names, app, share } = await opened();
    await app.readInbox();
    await share("later.jpg");
    await app.emptyInbox();
    expect([names(), inbox.fact(LEFT_OUT)]).toEqual([[], undefined]);
  });

  it("keeps what was said about a later share when the last file of an earlier one is removed", async () => {
    const { inbox, clock, names, app, worker } = await opened();
    clock.now += 5;
    await worker.post({ files: [sized("c.heic", "image/heic", 5)] });
    for (const { id } of (await app.readInbox()).files) await app.removeFromInbox(id);
    expect([names(), inbox.fact(LEFT_OUT)]).toEqual([[], expect.objectContaining({ arrivedAt: clock.now })]);
  });

  it("loses nothing when the files can’t be taken", async () => {
    const { app, names, becomes } = await opened();
    becomes("blocked");
    await expect(app.takeAll()).rejects.toThrow();
    becomes("works");
    expect(names()).toEqual(["a.jpg", "b.jpg"]);
    expect(await app.takeAll()).toHaveLength(2);
  });

  it("removes one file, and with the last one what was said about the share", async () => {
    const { app, inbox, names } = await opened();
    const [one, two] = (await app.readInbox()).files;
    await app.removeFromInbox(one.id);
    await app.removeFromInbox(one.id);
    expect([names(), inbox.fact(LEFT_OUT)]).toEqual([["b.jpg"], expect.anything()]);
    await app.removeFromInbox(two.id);
    expect([names(), inbox.fact(LEFT_OUT)]).toEqual([[], undefined]);
  });

  it("fails after ten seconds when storage doesn’t answer, closes what opens after that, and works on the next try", async () => {
    const { inbox, share, load, becomes } = phone();
    await share("a.jpg");
    const app = await load();
    await app.signIn("ana");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      becomes("hangs");
      const reading = app.readInbox().then(() => "read", () => "failed");
      await inbox.settle();
      await vi.advanceTimersByTimeAsync(9_999);
      expect(await Promise.race([reading, Promise.resolve("waiting")])).toBe("waiting");
      await vi.advanceTimersByTimeAsync(1);
      expect(await reading).toBe("failed");
      inbox.letGo();
      expect(inbox.open()).toBe(0);
      expect(await app.names()).toEqual(["a.jpg"]);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["missing", "blocked", "full"] as const)("fails by itself, and tries again later, when storage is %s", async trouble => {
    const { share, load, becomes } = phone();
    await share("a.jpg");
    becomes(trouble);
    const app = await load();
    await expect(app.signIn("ana")).rejects.toThrow();
    await expect(app.readInbox()).rejects.toThrow();
    becomes("works");
    expect(await app.names()).toEqual(["a.jpg"]);
  });
});

describe("signing out", () => {
  async function signedIn() {
    const all = phone();
    const app = await all.load();
    await app.signIn("ana");
    await all.share("anas.jpg");
    return { ...all, app };
  }

  it("empties the inbox at the tap, and takes the key away when that has completed", async () => {
    const { app, data, inbox, names } = await signedIn();
    void app.session.signOutOfPage(never, app.page);
    expect(data.has(CLEAR_KEY)).toBe(true); // at once
    await inbox.settle();
    expect([names(), inbox.rows("facts"), data.has(CLEAR_KEY)]).toEqual([[], [], false]);
    expect(inbox.events.lastIndexOf(`${FILES} clear`)).toBeLessThan(inbox.events.lastIndexOf("completed"));
  });

  it.each(["hangs", "blocked", "missing"] as const)("is not held up by storage that is %s, and the key stays for the next load", async trouble => {
    const { app, data, inbox, names, load, becomes } = await signedIn();
    becomes(trouble);
    const signOut = vi.fn(async () => {});
    await app.session.signOutOfPage(signOut, app.page);
    expect(signOut).toHaveBeenCalledOnce();
    expect([data.has(MARK), data.has(CLEAR_KEY), names()]).toEqual([true, true, ["anas.jpg"]]);

    // The next load can't clear it either: nothing is shown and nobody is written in, and the app goes on.
    const stuck = await load();
    void stuck.signIn("ben").catch(() => undefined);
    await inbox.settle();
    expect([data.has(CLEAR_KEY), inbox.fact(OWNER) === await app.owner.ownerHash("ben")]).toEqual([true, false]);
  });

  it("clears first, and only then reads, after an earlier page could not", async () => {
    const { app, data, names, load, becomes } = await signedIn();
    becomes("blocked");
    await app.session.signOutOfPage(async () => {}, app.page);
    becomes("works");
    const next = await load();
    await next.signIn("ana"); // the same person: whose they are would not have removed them
    expect(await next.names()).toEqual([]);
    expect([names(), data.has(CLEAR_KEY)]).toEqual([[], false]);
  });

  it("clears before the first read also when the load itself could not", async () => {
    const { app, data, inbox, load, becomes } = await signedIn();
    becomes("blocked");
    await app.session.signOutOfPage(async () => {}, app.page);
    const next = await load();
    await inbox.settle(); // this load has tried, and failed
    becomes("works");
    await next.signIn("ana");
    expect(await next.names()).toEqual([]);
    expect(data.has(CLEAR_KEY)).toBe(false);
  });

  it("deletes what is shared during the wait when the sign-out then ends as it should", async () => {
    const { data, share, load } = phone();
    const app = await load({ locks: true });
    await app.signIn("ana");
    let answer: () => void = () => {};
    const over = app.session.signOutOfPage(() => new Promise<void>(resolve => { answer = resolve; }), app.page);
    await share("during.jpg");
    answer();
    await over;
    await Promise.resolve();
    expect(data.has(FLAG)).toBe(false); // nothing tells the next load that a sign-out was cut off
    const next = await load();
    await next.signIn("ben");
    expect(await next.names()).toEqual([]);
  });

  it("deletes what is shared during the wait for the server", async () => {
    const { app, share, names, load } = await signedIn();
    let answer: () => void = () => {};
    const over = app.session.signOutOfPage(() => new Promise<void>(resolve => { answer = resolve; }), app.page);
    await share("during.jpg");
    expect(names()).toContain("during.jpg");
    answer();
    await over;
    const next = await load();
    await next.signIn("ben");
    expect(await next.names()).toEqual([]);
  });

  it("deletes what is shared after a sign-out that was cut off", async () => {
    const { app, data, inbox, share, load } = await signedIn();
    void app.session.signOutOfPage(never, app.page);
    await inbox.settle(); // then the phone ends the app
    expect([data.has(FLAG), data.has(CLEAR_KEY)]).toEqual([true, false]);
    await share("after.jpg");
    // If the page ends between the two, the next load has to find one of them.
    const removed = vi.spyOn(data, "delete").mockImplementation(key => { if (key === FLAG) expect(data.has(CLEAR_KEY)).toBe(true); return Map.prototype.delete.call(data, key); });
    const next = await load();
    expect(removed).toHaveBeenCalledWith(FLAG);
    expect([data.has(FLAG), data.has(CLEAR_KEY)]).toEqual([false, true]);
    await next.signIn("ben");
    expect(await next.names()).toEqual([]);
  });

  it("writes nobody in after the tap", async () => {
    const { inbox, load } = phone();
    const app = await load();
    const asked = app.signIn("ana");
    void app.session.signOutOfPage(never, app.page);
    await expect(asked).rejects.toThrow();
    await inbox.settle();
    expect(inbox.rows("facts")).toEqual([]);
  });

  it("writes nobody in when the tap comes between the reading and the writing", async () => {
    const { inbox, share, load } = phone();
    await share("a.jpg");
    const app = await load();
    inbox.events.length = 0;
    inbox.onRead(() => { inbox.onRead(() => {}); void app.session.signOutOfPage(never, app.page); });
    const asked = app.signIn("ana");
    await expect(asked).rejects.toThrow();
    await inbox.settle();
    expect(inbox.events.filter(event => event.endsWith("write"))).toEqual([]);
    expect([inbox.rows("files"), inbox.rows("facts")]).toEqual([[], []]);
  });

  it.each<[string, (app: App, data: Map<string, string>) => void]>([
    ["follows another window's sign-out", app => { app.fire("storage", { key: MARK }); }],
    ["was kept from before a sign-out", (app, data) => { data.set(MARK, "later"); app.fire("pageshow", { persisted: true }); }],
  ])("touches nothing in a page that %s", async (_which, leave) => {
    const { app, data, inbox, names } = await signedIn();
    leave(app, data);
    inbox.events.length = 0;
    await expect(app.readInbox()).rejects.toThrow();
    await expect(app.takeAll()).rejects.toThrow();
    app.owner.refuseInbox();
    await expect(app.owner.inboxOf("ben")).rejects.toThrow();
    await inbox.settle();
    expect([inbox.events, names(), data.has(CLEAR_KEY)]).toEqual([[], ["anas.jpg"], false]);
  });

  it("does not go on clearing in a page that was kept before its clearing began", async () => {
    const { app, data, inbox, names, becomes } = await signedIn();
    becomes("hangs");
    void app.session.signOutOfPage(never, app.page);
    data.set(MARK, "later");
    app.fire("pageshow", { persisted: true });
    inbox.letGo(); // by now the files may be the next person's
    await inbox.settle();
    expect(names()).toEqual(["anas.jpg"]);
  });

  it("does not take away the key of a later clearing", async () => {
    const { app, data, inbox } = await signedIn();
    void app.session.signOutOfPage(never, app.page);
    data.set(CLEAR_KEY, "of another window");
    await inbox.settle();
    expect(data.get(CLEAR_KEY)).toBe("of another window");
  });

  it("keeps the files when the sign-in only ends, for the same person", async () => {
    const { app, load } = await signedIn();
    app.uploads.sawSignIn(false, false);
    const next = await load();
    await next.signIn("ana");
    expect(await next.names()).toEqual(["anas.jpg"]);
  });
});

it.each(["the page", "the worker"])("lets go of the database when the kill switch deletes it while %s is using it", async who => {
  const { inbox, load, share } = phone();
  const app = await load();
  await app.signIn("ana");
  let open = 0;
  const deleted = new Promise(resolve => {
    inbox.onRead(() => {
      inbox.onRead(() => {});
      open = inbox.open();
      const request = inbox.indexedDB.deleteDatabase("venom-media-share");
      request.onsuccess = () => resolve("deleted");
      request.onblocked = () => resolve("blocked");
    });
  });
  await (who === "the page" ? app.readInbox() : share("a.jpg"));
  expect([open, await deleted]).toEqual([1, "deleted"]);
});
