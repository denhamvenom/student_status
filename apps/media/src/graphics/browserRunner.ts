import type { RunnerParts } from "./client";
import { asGraphicsError, stepper } from "./jobs";

// A file from our own address, as the page's policy asks (`worker-src 'self'`): never blob: and never inline.
export const startWorker = () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module", name: "pictures" });

/** The engine is a separate download, and only a browser without a usable worker needs it on the page. */
export const runOnPage: RunnerParts["runOnPage"] = async (job, signal) => {
  const { runJob } = await import("./engine").catch((error: unknown) => { throw asGraphicsError(error, "assets_failed"); });
  return runJob(job, stepper(() => signal.aborted));
};
