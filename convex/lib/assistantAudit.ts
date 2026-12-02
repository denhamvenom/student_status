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
