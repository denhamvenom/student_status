import { asGraphicsError, GraphicsError, type FromWorker, type GraphicsErrorCode, type Job, type JobOutput, type ToWorker } from "./jobs";

// Chooses where a picture is made: in the worker, or on the page when the worker can't start or can't draw. One job at a time on either path, so two
// large photos are never open together on a phone.

type WorkerLike = Pick<Worker, "postMessage" | "terminate" | "addEventListener" | "removeEventListener">;
export type Runner = (job: Job, signal?: AbortSignal) => Promise<JobOutput & { ranOn: "worker" | "page" }>;
export type RunnerParts = {
  /** Null: never use a worker. */
  startWorker: (() => WorkerLike) | null;
  /** Stops at its next step when the signal is aborted. */
  runOnPage: (job: Job, signal: AbortSignal) => Promise<JobOutput>;
};

/** A worker that has not answered by then is given up. */
const START_LIMIT_MS = 15_000;
/** Work that takes longer has stopped. Generous: an old phone with several 48-megapixel photos in one graphic must fit. */
const JOB_LIMIT_MS = 120_000;
/** After a cancel, the time to reach the next step. Opening a photo can't be interrupted, so longer than that ends the worker. */
const CANCEL_GRACE_MS = 3_000;

export function createRunner({ startWorker, runOnPage }: RunnerParts): Runner {
  /** The usable worker, or null when this browser has none. */
  let starting: Promise<WorkerLike | null> | null = null;
  let nextId = 1;
  let last: Promise<unknown> = Promise.resolve();

  async function run(job: Job, signal: AbortSignal | undefined): ReturnType<Runner> {
    throwIfAborted(signal);
    const worker = await (starting ??= startWorker ? startedWorker(startWorker) : Promise.resolve(null));
    throwIfAborted(signal);
    if (worker) {
      const id = nextId++;
      const forget = () => { worker.terminate(); starting = null; }; // The next job starts a new one.
      try {
        return { ...await limited(askWorker(worker, id, job, forget), signal, { cancel: () => worker.postMessage({ kind: "cancel", id } satisfies ToWorker), end: forget }), ranOn: "worker" };
      } catch (error) {
        // Fonts can fail only inside a worker, so the page gets a try before anyone hears about it.
        if (!(error instanceof GraphicsError) || error.code !== "assets_failed") throw error;
        throwIfAborted(signal);
      }
    }
    const stop = new AbortController();
    const cancel = () => stop.abort();
    return { ...await limited(runOnPage(job, stop.signal), signal, { cancel, end: cancel }), ranOn: "page" };
  }

  return (job, signal) => {
    const mine = last.then(() => run(job, signal)).catch((error: unknown) => { throw asGraphicsError(error); });
    last = mine.catch(() => undefined); // The caller gets the error; the next job only waits for the end.
    return signal ? orAborted(mine, signal) : mine;
  };
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new GraphicsError("cancelled");
}

/** Waits for the work, but not for ever: past the limit, or the grace after a cancel, it is ended and the next job can start. */
function limited(work: Promise<JobOutput>, signal: AbortSignal | undefined, { cancel, end }: { cancel: () => void; end: () => void }): Promise<JobOutput> {
  return new Promise((resolve, reject) => {
    const endAfter = (ms: number, code: GraphicsErrorCode) => setTimeout(() => { end(); reject(new GraphicsError(code, "no answer")); }, ms);
    let timer = endAfter(JOB_LIMIT_MS, "failed");
    const onAbort = () => { clearTimeout(timer); timer = endAfter(CANCEL_GRACE_MS, "cancelled"); cancel(); };
    signal?.addEventListener("abort", onAbort, { once: true });
    work.then(resolve, reject).finally(() => { clearTimeout(timer); signal?.removeEventListener("abort", onAbort); });
  });
}

/** Answers a cancel at once, though the job itself stops at its next step. */
function orAborted<T extends JobOutput>(job: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(new GraphicsError("cancelled"));
    if (signal.aborted) stop();
    signal.addEventListener("abort", stop, { once: true });
    job.then(output => {
      // Finished in the moment it was cancelled: nobody will use the picture.
      if (signal.aborted && output.kind === "preview") output.picture.close();
      resolve(output);
    }, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

function startedWorker(start: () => WorkerLike): Promise<WorkerLike | null> {
  let worker: WorkerLike;
  try { worker = start(); } catch { return Promise.resolve(null); } // No Worker at all, or not allowed: the page does the work.
  return new Promise(resolve => {
    const settle = (usable: boolean) => {
      clearTimeout(timer);
      worker.removeEventListener("message", onMessage);
      worker.removeEventListener("error", onError);
      if (!usable) worker.terminate();
      resolve(usable ? worker : null);
    };
    const onMessage = (event: Event) => {
      const message = (event as MessageEvent<FromWorker>).data;
      if (message.kind === "ready") settle(message.usable);
    };
    const onError = () => settle(false);
    const timer = setTimeout(onError, START_LIMIT_MS);
    worker.addEventListener("message", onMessage);
    worker.addEventListener("error", onError);
  });
}

function askWorker(worker: WorkerLike, id: number, job: Job, forget: () => void): Promise<JobOutput> {
  return new Promise((resolve, reject) => {
    const stopListening = () => {
      worker.removeEventListener("message", onMessage);
      worker.removeEventListener("error", onError);
    };
    const onMessage = (event: Event) => {
      const message = (event as MessageEvent<FromWorker>).data;
      if (message.kind === "ready" || message.id !== id) return;
      stopListening();
      if (message.kind === "done") resolve(message.output);
      else reject(new GraphicsError(message.code, message.detail));
    };
    // The engine answers for its own errors, so this is the worker itself breaking.
    const onError = () => { stopListening(); forget(); reject(new GraphicsError("failed", "the worker stopped")); };
    worker.addEventListener("message", onMessage);
    worker.addEventListener("error", onError);
    worker.postMessage({ kind: "run", id, job } satisfies ToWorker);
  });
}
