// "Who is this meeting for?" for an unscheduled meeting. Pure, so it is tested without a screen.
import { AUDIENCE_GROUPS } from "../../../convex/lib/eventAudienceRules";
import { HOUR_MS, SHORT_SUBTEAM_MEETING, SUBTEAM_COUNTS_FROM_MS } from "../../../convex/lib/timeclock";

export const MEETING_GROUPS: readonly string[] = AUDIENCE_GROUPS;

/** Adds or removes a group, keeping the list's order. */
export const toggleMeetingGroup = (groups: readonly string[], group: string): string[] =>
  MEETING_GROUPS.filter(name => name === group ? !groups.includes(name) : groups.includes(name));

/** What the chosen groups are called; none means the whole team. */
export const meetingForText = (groups: readonly string[]) => groups.length ? new Intl.ListFormat("en-US").format(groups) : "Whole team";

/** A whole-team meeting sends no `subteams` argument, so it still works on a backend that doesn't know it yet. */
export const subteamArgs = (groups: readonly string[]) => groups.length ? { subteams: [...groups] } : {};

/** Said under the length when a meeting for subteams would be too short to count; null when there is nothing to say. */
export const lengthNote = (groups: readonly string[], minutes: number) => groups.length && minutes > 0 && minutes * 60_000 < SUBTEAM_COUNTS_FROM_MS ? SHORT_SUBTEAM_MEETING : null;

/**
 * Added to the End event question when ending now means nobody gets credit: under 45 minutes for subteams, one hour for the whole
 * team. The minute of slack covers an event created since the last screen tick.
 */
export function endingNowNote(forSubteams: boolean, startedAgo: number | null): string {
  if (startedAgo === null || startedAgo <= -60_000 || startedAgo >= (forSubteams ? SUBTEAM_COUNTS_FROM_MS : HOUR_MS)) return "";
  return forSubteams ? " It has run for less than 45 minutes, so it won't count toward subteam attendance." : " It has run for less than 1 hour, so nobody will be counted as having attended.";
}

/**
 * The website publishes a few minutes before the backend. `probe` runs a query that only the new backend has: an answer, or a
 * refusal the server wrote on purpose (it carries `data`), means the backend is ready.
 */
export async function backendKnowsSubteams(probe: () => Promise<unknown>): Promise<boolean> {
  try {
    await probe();
    return true;
  } catch (error) {
    return typeof error === "object" && error !== null && "data" in error;
  }
}
