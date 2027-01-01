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

// The server gives no Venom Status event to a meeting whose name has a web address: titleShownInApp in
// convex/lib/createEventCore.ts, server code the tablet can't load. src/lib/tablet-meeting.test.ts checks that both agree.
const WEB_ADDRESS = /:\/\/|\bwww\.|[a-z0-9]\.(?:com|org|net|edu|gov|io|gg|me|us|co|app|dev|ly|link|info|tv)\b|[\p{L}\p{N}]\.\p{L}{2,}\/\S/iu;
/** Look-alike characters are folded to plain ones and invisible ones removed before the check, as the server does. */
export const titleHasWebAddress = (title: string) => WEB_ADDRESS.test(title.trim().normalize("NFKC").replace(/\p{Cf}/gu, ""));

const familiesFor = (groups: readonly string[]) => groups.length ? `Students in ${meetingForText(groups)} and their parents` : "Students and parents";

/** Read before the name is typed, when the backend shows tablet meetings in Venom Status. */
export const nameReadersText = (groups: readonly string[]) => `${familiesFor(groups)} will see this name in Venom Status.`;

/** Said under the name box once the name has a web address; null otherwise. Such a meeting has no event, and attendance still shows it. */
export const webAddressNote = (groups: readonly string[], title: string) => titleHasWebAddress(title)
  ? `This name has a web address, so it won't be added to Events. ${familiesFor(groups)} can still see it on Attendance. Take the address out.`
  : null;

export type CreateRequest = { title: string; durationMs: number; subteams?: string[]; showInApp?: true };

/** `showsInApp`: the backend shows tablet meetings in Venom Status. An earlier one takes no `showInApp` (and no PIN). */
export const createRequest = (title: string, minutes: number, groups: readonly string[], showsInApp: boolean): CreateRequest =>
  ({ title, durationMs: minutes * 60_000, ...subteamArgs(groups), ...(showsInApp ? { showInApp: true as const } : {}) });

export type CreateKey = { request: string; key: string };

/** The same request keeps its key, so a meeting that did start is returned instead of started twice. */
export function createKeyFor(previous: CreateKey | null, request: CreateRequest, newKey: () => string): CreateKey {
  const text = JSON.stringify(request);
  return previous?.request === text ? previous : { request: text, key: newKey() };
}

/** The operator PIN was refused, so it is cleared and typed again. */
export const isPinRefusal = (code?: string) => !!code?.startsWith("PIN_");

/** Said under the length when a meeting for subteams would be too short to count; null when there is nothing to say. */
export const lengthNote = (groups: readonly string[], minutes: number) => groups.length && minutes > 0 && minutes * 60_000 < SUBTEAM_COUNTS_FROM_MS ? SHORT_SUBTEAM_MEETING : null;

/**
 * How long ending now would leave the meeting, as the server counts it: from its planned start, or from when staff opened it if
 * that was later (tooShortForSubteams). An earlier backend sends no `openedAt`.
 */
export const ranFor = (session: { scheduledStart: number; openedAt?: number }, now: number) => now - Math.max(session.scheduledStart, session.openedAt ?? session.scheduledStart);

/**
 * Added to the End event question when ending now means nobody gets credit: under 45 minutes for subteams, one hour for the whole
 * team. The minute of slack covers an event created since the last screen tick.
 */
export function endingNowNote(forSubteams: boolean, ran: number | null): string {
  if (ran === null || ran <= -60_000 || ran >= (forSubteams ? SUBTEAM_COUNTS_FROM_MS : HOUR_MS)) return "";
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
