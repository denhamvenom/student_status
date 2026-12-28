import { expect, it } from "vitest";
import { calendarSyncStale } from "./calendarSchedule";

const MIN = 60_000, now = Date.parse("2026-11-10T09:00:00Z");
const healthy = { now, configured: true, error: null, lastSuccessAt: now - 15 * MIN };
it.each([
  ["just checked", {}, false],
  ["a minute short of an hour, in the middle of the night", { lastSuccessAt: now - 59 * MIN }, false],
  ["an hour without a success", { lastSuccessAt: now - 60 * MIN }, true],
  ["not set up", { configured: false }, true],
  ["an error", { error: "failed" }, true],
  ["never checked", { lastSuccessAt: null }, true],
])("Team Calendar is stale: %s", (_name, over, stale) => {
  expect(calendarSyncStale({ ...healthy, ...over })).toBe(stale);
});
