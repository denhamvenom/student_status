/**
 * The one place that words "this change was made through an assistant connection" on history screens.
 * Backend projections (convex/lib/assistantHistory.ts) send the connection's name as it was when the change was made
 * and how it was approved. Wording (docs/LANGUAGE.md, Assistant keys): "{Coach} through {connection name}", plus
 * ", approved there" when the Coach approved it inside the assistant's own chat (the name is not repeated).
 */
export type AssistantStampView = { assistantKeyName?: string | null; assistantApproval?: string | null }

/** "through Duet" or "through Duet, approved there" (the Coach said yes in that assistant's own chat); an empty string when no connection made the change. */
export function assistantThrough(stamp: AssistantStampView | null | undefined): string {
  const name = stamp?.assistantKeyName?.trim()
  if (!name) return ''
  return stamp?.assistantApproval === 'assistant' ? `through ${name}, approved there` : `through ${name}`
}

/** A person's name followed by how the change was made: "Daniel Eiland through Duet". The name alone for a change a person made directly. */
export function nameThrough(name: string, stamp: AssistantStampView | null | undefined): string {
  const through = assistantThrough(stamp)
  return through ? `${name} ${through}` : name
}
