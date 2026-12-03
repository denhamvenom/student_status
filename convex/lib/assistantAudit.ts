import type { Id } from "../_generated/dataModel";

/** Marks one function run as acting through an assistant key, so every audit row it writes names the key. */
export type AssistantAuditMarker = { keyId: Id<"assistantKeys">; keyName: string };

// Keyed by the run's database object: helpers pass ctx (and so ctx.db) through unchanged.
const markers = new WeakMap<object, AssistantAuditMarker>();

export function markAssistantRun(ctx: { db: object }, marker: AssistantAuditMarker) {
  markers.set(ctx.db, marker);
}

export function assistantRunMarker(ctx: { db: object }): AssistantAuditMarker | null {
  return markers.get(ctx.db) ?? null;
}

/**
 * Fields for a background job row (or scheduled-work args) started in a marked run, so the worker that finishes the job
 * later marks its own audit rows with the same key. Empty when no assistant key is acting.
 */
export function assistantJobFields(ctx: { db: object }): { assistantKeyId?: Id<"assistantKeys">; assistantKeyName?: string } {
  const marker = assistantRunMarker(ctx);
  return marker ? { assistantKeyId: marker.keyId, assistantKeyName: marker.keyName } : {};
}

/** Called by a worker before it writes: if an assistant key started the job, the worker's audit rows name that key too. */
export function remarkAssistantJob(ctx: { db: object }, job: { assistantKeyId?: Id<"assistantKeys">; assistantKeyName?: string } | null | undefined) {
  if (job?.assistantKeyId) markAssistantRun(ctx, { keyId: job.assistantKeyId, keyName: job.assistantKeyName ?? "Assistant key" });
}
