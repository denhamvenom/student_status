import { runJob } from "./engine";
import { GraphicsError, stepper, type FromWorker, type ToWorker } from "./jobs";
import { canDrawInWorker } from "./capabilities";

// The worker side: one file from our own address, started by client.ts. The client sends one job at a time.

type WorkerScope = {
  postMessage(message: FromWorker, transfer: Transferable[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent<ToWorker>) => void): void;
};
const scope = self as unknown as WorkerScope;
const cancelled = new Set<number>();

async function run({ id, job }: Extract<ToWorker, { kind: "run" }>): Promise<void> {
  try {
    const output = await runJob(job, stepper(() => cancelled.has(id)));
    scope.postMessage({ kind: "done", id, output }, output.kind === "jpeg" ? [output.bytes.buffer, output.encoded.buffer] : [output.picture]);
  } catch (error) {
    const code = error instanceof GraphicsError ? error.code : "failed";
    scope.postMessage({ kind: "failed", id, code, detail: String(error) }, []);
  } finally {
    cancelled.delete(id);
  }
}

scope.addEventListener("message", ({ data }) => {
  if (data.kind === "cancel") cancelled.add(data.id);
  else void run(data);
});
scope.postMessage({ kind: "ready", usable: canDrawInWorker(globalThis) }, []);
