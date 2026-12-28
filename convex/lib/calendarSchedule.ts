/** Team Calendar is checked every 15 minutes (crons.ts); an hour without a success means the checks are failing. */
export const CALENDAR_STALE_MS = 60 * 60_000;

export function calendarSyncStale({ now, configured, lastSuccessAt, error }: {
  now: number; configured: boolean; lastSuccessAt: number | null | undefined; error: unknown;
}): boolean {
  return !configured || !!error || lastSuccessAt == null || now >= lastSuccessAt + CALENDAR_STALE_MS;
}
