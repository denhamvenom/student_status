import { createMemoryRouter, type Blocker } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Id } from "../../../../convex/_generated/dataModel";
import { createLeaving } from "./leaving";
import { SAVE_AFTER_MS } from "./saving";
import { createSession } from "./session";
import { calls, id, settled, words } from "./testing";
import type { PostContent } from "./post";

// The real router and a real session, joined the way LeaveGuard joins them: after every change of either, `look` runs.
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

type PostId = Id<"posts">;
const made: PostId = id("made");

function setup() {
  const create = calls<[PostContent], { postId: PostId; revision: number }>();
  const copy = calls<[string], Id<"mediaAssets">>();
  const session = createSession({
    stored: null, saved: null, words: words(), files: [], online: true, onDuplicate() {},
    server: { create: create.call, update: async (_post, revision) => ({ revision: revision + 1 }), submit: () => new Promise(() => {}), resubmit: () => new Promise(() => {}), remove: async () => null, read: async () => null, explain: () => "failed" },
    work: { copy: copy.call, watch: () => () => {}, prepare: () => new Promise(() => {}), save: () => new Promise(() => {}), explain: () => "failed", gone: "gone" },
  });
  const leaving = createLeaving(session);
  const router = createMemoryRouter([{ path: "/mine" }, { path: "/compose" }, { path: "/media" }], { initialEntries: ["/mine", "/compose"] });
  /** Whether the person was ever held back. */
  let held = false;
  const blocker = (): Blocker => router.getBlocker("leave", ({ currentLocation, nextLocation }) => leaving.asks(currentLocation, nextLocation));
  function look() {
    if (router.state.location.pathname !== "/compose") return;
    const now = blocker();
    held ||= now.state === "blocked";
    if (now.state === "blocked") {
      const step = leaving.step();
      if (step === "go") now.proceed();
      else if (step === "save") void session.flush();
      return;
    }
    const address = leaving.address(router.state.location);
    if (address) void router.navigate(address, { replace: true });
  }
  blocker();
  router.initialize();
  router.subscribe(look);
  session.store.subscribe(look);
  session.start();
  const at = () => router.state.location.pathname + router.state.location.search;
  return { session, router, leaving, create, copy, blocker, look, at, held: () => held };
}
const pause = async () => { await vi.advanceTimersByTimeAsync(SAVE_AFTER_MS); await settled(); };

it("takes the address of the draft without a question, while more files are still being added", async () => {
  const { session, create, copy, at, held } = setup();
  session.addDrive(["a", "b", "c"].map(name => ({ driveFileId: name, name, kind: "image" as const })));
  await copy.made[0].resolve(id("a-a"));
  await pause();
  await create.made[0].resolve({ postId: made, revision: 1 });
  expect(session.unsettled()).toBe(true); // b and c
  expect([at(), held()]).toEqual(["/compose?post=made", false]);
});

it("arrives at My posts when it is tapped before the draft exists, with the draft kept", async () => {
  const { session, router, create, at } = setup();
  session.update({ caption: "Hello" });
  void router.navigate("/mine");
  await settled();
  expect(at()).toBe("/compose");
  expect(create.made.map(call => call.args[0].caption)).toEqual(["Hello"]);
  await create.made[0].resolve({ postId: made, revision: 1 });
  expect(at()).toBe("/mine");
  await pause();
  expect([at(), create.made.length]).toEqual(["/mine", 1]);
});

it("is not pulled back when the answer comes after the person left", async () => {
  const { session, router, create, blocker, at } = setup();
  session.update({ caption: "Hello" });
  await pause();
  void router.navigate("/mine");
  await settled();
  blocker().proceed?.();
  await settled();
  expect(at()).toBe("/mine");
  await create.made[0].resolve({ postId: made, revision: 1 });
  await pause();
  expect(at()).toBe("/mine");
});

it("takes the address of the draft once the person has chosen to stay", async () => {
  const { session, router, leaving, create, blocker, look, at } = setup();
  session.update({ caption: "Hello" });
  await pause();
  void router.navigate("/media");
  await settled();
  leaving.stay();
  blocker().reset?.();
  await create.made[0].resolve({ postId: made, revision: 1 });
  look();
  await settled();
  expect(at()).toBe("/compose?post=made");
});
