import { afterEach, describe, expect, it, vi } from "vitest";
import { canDrawInWorker } from "./capabilities";
import { createRunner, type RunnerParts } from "./client";
import { GraphicsError, type FromWorker, type Job, type JobOutput, type ToWorker } from "./jobs";

const JOB: Job = { kind: "photo", photo: new Blob(["x"]), target: "ig_feed" };
const OUTPUT: JobOutput = { kind: "jpeg", bytes: new Uint8Array(1), encoded: new Uint8Array(1), width: 320, height: 320 };

/** A worker that says `hello` to the first listener and answers each job with `answer`. */
class FakeWorker extends EventTarget {
  readonly sent: ToWorker[] = [];
  terminated = false;
  private hello: FromWorker | "crash" | null;
  private readonly answer: (id: number) => FromWorker | "crash" | null;
  constructor(hello: FromWorker | "crash" | null, answer: (id: number) => FromWorker | "crash" | null = id => ({ kind: "done", id, output: OUTPUT })) {
    super();
    this.hello = hello;
    this.answer = answer;
  }
  override addEventListener(...listener: Parameters<EventTarget["addEventListener"]>) {
    super.addEventListener(...listener);
    const hello = this.hello;
    this.hello = null;
    queueMicrotask(() => this.say(hello));
  }
  say(message: FromWorker | "crash" | null) {
    if (message === "crash") this.dispatchEvent(new Event("error"));
    else if (message) this.dispatchEvent(new MessageEvent("message", { data: message }));
  }
  postMessage(message: ToWorker) {
    this.sent.push(message);
    if (message.kind === "run") queueMicrotask(() => this.say(this.answer(message.id)));
  }
  terminate() { this.terminated = true; }
}
const READY: FromWorker = { kind: "ready", usable: true };
const onPage = () => vi.fn<RunnerParts["runOnPage"]>(() => Promise.resolve(OUTPUT));

afterEach(() => { vi.useRealTimers(); });

describe("where a picture is made", () => {
  it.each([
    ["a working worker", () => new FakeWorker(READY), "worker"],
    ["a worker without what it needs", () => new FakeWorker({ kind: "ready", usable: false }), "page"],
    ["a worker that can't be loaded", () => new FakeWorker("crash"), "page"],
    ["a browser that refuses workers", () => { throw new Error("SecurityError"); }, "page"],
    ["a worker that can't use the fonts", () => new FakeWorker(READY, id => ({ kind: "failed", id, code: "assets_failed", detail: "" })), "page"],
  ] as const)("%s", async (_name, startWorker, ranOn) => {
    const runOnPage = onPage();
    expect(await createRunner({ startWorker, runOnPage })(JOB)).toMatchObject({ ranOn, width: 320 });
    expect(runOnPage).toHaveBeenCalledTimes(ranOn === "page" ? 1 : 0);
  });

  it("gives up a worker that never answers", async () => {
    vi.useFakeTimers();
    const worker = new FakeWorker(null);
    const job = createRunner({ startWorker: () => worker, runOnPage: onPage() })(JOB);
    await vi.runAllTimersAsync();
    expect((await job).ranOn).toBe("page");
    expect(worker.terminated).toBe(true);
  });

  it("reports a bad photo instead of trying it again on the page", async () => {
    const runOnPage = onPage();
    const run = createRunner({ startWorker: () => new FakeWorker(READY, id => ({ kind: "failed", id, code: "unreadable", detail: "" })), runOnPage });
    await expect(run(JOB)).rejects.toMatchObject({ code: "unreadable" });
    expect(runOnPage).not.toHaveBeenCalled();
  });

  it("starts a new worker after one broke", async () => {
    const workers = [new FakeWorker(READY, () => "crash"), new FakeWorker(READY)];
    let started = 0;
    const run = createRunner({ startWorker: () => workers[started++], runOnPage: onPage() });
    await expect(run(JOB)).rejects.toMatchObject({ code: "failed" });
    expect((await run(JOB)).ranOn).toBe("worker");
    expect(workers[0].terminated).toBe(true);
  });
});

describe("work that never ends", () => {
  it.each([
    ["in the worker", true],
    ["on the page", false],
  ])("is given up %s, and the next picture is made", async (_name, inWorker) => {
    vi.useFakeTimers();
    const workers = [new FakeWorker(READY, () => null), new FakeWorker(READY)];
    let started = 0;
    const signals: AbortSignal[] = [];
    const runOnPage = vi.fn<RunnerParts["runOnPage"]>((_job, signal) => { signals.push(signal); return signals.length === 1 ? new Promise(() => undefined) : Promise.resolve(OUTPUT); });
    const run = createRunner({ startWorker: inWorker ? () => workers[started++] : null, runOnPage });
    const stuck = expect(run(JOB)).rejects.toMatchObject({ code: "failed" }), next = run(JOB);
    await vi.advanceTimersByTimeAsync(60_000); // An old phone may need this long.
    expect(workers[0].terminated).toBe(false);
    await vi.advanceTimersByTimeAsync(120_000);
    await stuck;
    expect((await next).ranOn).toBe(inWorker ? "worker" : "page");
    if (inWorker) expect(workers[0].terminated).toBe(true);
    else expect(signals[0].aborted).toBe(true);
  }, 2000);

  it("does not hold up the next picture after a cancel", async () => {
    vi.useFakeTimers();
    const workers = [new FakeWorker(READY, () => null), new FakeWorker(READY)];
    let started = 0;
    const run = createRunner({ startWorker: () => workers[started++], runOnPage: onPage() });
    const cancel = new AbortController();
    const stuck = expect(run(JOB, cancel.signal)).rejects.toMatchObject({ code: "cancelled" });
    await vi.advanceTimersByTimeAsync(10);
    cancel.abort();
    await stuck;
    const next = run(JOB);
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await next).ranOn).toBe("worker");
    expect(workers[0].terminated).toBe(true);
  }, 2000);
});

it("hands out only its own kind of error", async () => {
  const run = createRunner({ startWorker: null, runOnPage: () => Promise.reject(new TypeError("anything")) });
  await expect(run(JOB)).rejects.toMatchObject({ name: "GraphicsError", code: "failed" });
});

describe("one at a time", () => {
  it("opens the next photo only when the one before is finished, also after a failure", async () => {
    const log: string[] = [];
    let finishFirst: () => void = () => undefined;
    const runOnPage = vi.fn<RunnerParts["runOnPage"]>()
      .mockImplementationOnce(() => { log.push("first starts"); return new Promise((_, reject) => { finishFirst = () => { log.push("first ends"); reject(new GraphicsError("unreadable")); }; }); })
      .mockImplementationOnce(() => { log.push("second starts"); return Promise.resolve(OUTPUT); });
    const run = createRunner({ startWorker: null, runOnPage });
    const first = run(JOB), second = run(JOB);
    await vi.waitFor(() => { expect(log).toEqual(["first starts"]); });
    finishFirst();
    await expect(first).rejects.toMatchObject({ code: "unreadable" });
    await second;
    expect(log).toEqual(["first starts", "first ends", "second starts"]);
  });

  it("answers a cancel at once, tells the worker, and never starts a cancelled job that was waiting", async () => {
    const worker = new FakeWorker(READY, () => null); // busy until told otherwise
    const run = createRunner({ startWorker: () => worker, runOnPage: onPage() });
    const one = new AbortController(), two = new AbortController();
    const first = run(JOB, one.signal), second = run(JOB, two.signal);
    await vi.waitFor(() => { expect(worker.sent).toHaveLength(1); });
    two.abort();
    one.abort();
    await expect(first).rejects.toMatchObject({ code: "cancelled" });
    await expect(second).rejects.toMatchObject({ code: "cancelled" });
    expect(worker.sent).toEqual([{ kind: "run", id: 1, job: JOB }, { kind: "cancel", id: 1 }]);
    worker.say({ kind: "failed", id: 1, code: "cancelled", detail: "" });
    const third = run(JOB);
    await vi.waitFor(() => { expect(worker.sent).toHaveLength(3); });
    worker.say({ kind: "done", id: 2, output: OUTPUT });
    expect((await third).ranOn).toBe("worker");
  });
});

describe("what a worker needs", () => {
  class Canvas { convertToBlob() { return null; } getContext(): object | null { return {}; } }
  class No2d extends Canvas { override getContext() { return null; } }
  class NoEncoder { getContext() { return {}; } }
  const full = { OffscreenCanvas: Canvas, createImageBitmap: () => null, FontFace: class {}, fonts: {} };
  it.each([
    ["everything", full, true],
    ["no canvas", { ...full, OffscreenCanvas: undefined }, false],
    ["no 2D drawing", { ...full, OffscreenCanvas: No2d }, false],
    ["no encoder", { ...full, OffscreenCanvas: NoEncoder }, false],
    ["no decoder", { ...full, createImageBitmap: undefined }, false],
    ["no fonts", { ...full, fonts: undefined }, false],
  ])("%s", (_name, scope, usable) => { expect(canDrawInWorker(scope)).toBe(usable); });
});
