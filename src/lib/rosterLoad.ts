// How the Team roster loads: every student's light row in one request, then the enriched rows in parallel requests of 20.
// Pure helpers, so the number of round trips and the chunking can be tested without a browser.

/** Students per overview request (the server caps a page at this many, convex/coachRoster.ts OVERVIEW_PAGE_MAX). */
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
 * Round trips in a row (each waits for the one before) until the table can show: the overview pages, then one step for all
 * enriched-row requests together. The first overview page is asked at the same time as the next-transition query.
 */
export function rosterRoundTrips(studentCount: number): number {
  const overviewPages = Math.max(1, Math.ceil(studentCount / ROSTER_OVERVIEW_PAGE))
  return overviewPages + (studentCount > 0 ? 1 : 0)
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
