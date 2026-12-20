// How the Team roster loads: the light rows in pages of 100 (`coachRoster.directory`), and the enriched rows of the ids already
// loaded in parallel requests of 20. Pure helpers, so the number of round trips and the chunking can be tested without a browser.

/** Students per directory request (the server refuses more than 100, `coachRoster.directory`). */
export const ROSTER_DIRECTORY_PAGE = 100
/** Students per `coachRoster.overview` page (server cap OVERVIEW_PAGE_MAX). The screen switches to it in a follow-up PR; it then needs 2 round trips at 120 students. */
export const ROSTER_OVERVIEW_PAGE = 500
/** Student ids per enriched-rows request (the server refuses more than 20, `coachRoster.rowsByIds`). */
export const ROSTER_CHUNK_SIZE = 20

/** The ids split into requests of at most `size`, in the order given. Empty input gives no requests. */
export function chunkStudentIds<T>(ids: readonly T[], size = ROSTER_CHUNK_SIZE): T[][] {
  const chunks: T[][] = []
  for (let start = 0; start < ids.length; start += size) chunks.push(ids.slice(start, start + size))
  return chunks
}

/**
 * Round trips in a row (each waits for the one before) until the table can show, on the directory path: one per page of 100,
 * then one for the enriched rows of the last page. The chunks of an earlier page go out together with the next page, so 120
 * students take 3: page 1; page 2 with the first 5 chunks; the last chunk. The first page is asked at the same time as the
 * next-transition query.
 */
export function rosterRoundTrips(studentCount: number): number {
  const pages = Math.max(1, Math.ceil(studentCount / ROSTER_DIRECTORY_PAGE))
  return pages + (studentCount > 0 ? 1 : 0)
}

type ChunkResult<Row> = readonly Row[] | Error | undefined
/**
 * The enriched rows of every chunk, in order. `ready` is true only when every chunk has answered: the chips count the same
 * rows the table shows, so a missing chunk must hold the screen back rather than give smaller counts. A chunk that failed is
 * returned as `error` so the screen shows its normal "try again" page instead of a roster that quietly lacks students.
 */
export function mergeRosterChunks<Row>(results: readonly ChunkResult<Row>[]): { rows: Row[]; ready: boolean; error: Error | null } {
  const rows: Row[] = []
  let ready = true
  for (const result of results) {
    if (result instanceof Error) return { rows: [], ready: false, error: result }
    if (result === undefined) ready = false
    else rows.push(...result)
  }
  return { rows, ready, error: null }
}

/**
 * What the screen shows while chunks reload (a student was added, archived or removed, so later chunks changed). Once the roster
 * has been complete once (`settled` is the directory having every page and every chunk having answered), the last complete rows
 * stay up until the new ones are complete: the table and the chips come from the same rows, so counts still match the table, and
 * "Loading roster…" shows only on first load.
 */
export function rosterRowsToShow<Row>(merged: { rows: Row[]; ready: boolean; error: Error | null }, settled: boolean, lastComplete: Row[] | null): { rows: Row[]; ready: boolean; error: Error | null } {
  if (merged.error) return merged
  if (merged.ready && settled) return merged
  if (lastComplete !== null) return { rows: lastComplete, ready: true, error: null }
  return merged
}
