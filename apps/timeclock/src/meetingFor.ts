// "Who is this meeting for?" for an unscheduled meeting. Pure, so it is tested without a screen.
import { AUDIENCE_GROUPS } from "../../../convex/lib/eventAudienceRules";

export const MEETING_GROUPS: readonly string[] = AUDIENCE_GROUPS;

/** Adds or removes a group, keeping the list's order. */
export const toggleMeetingGroup = (groups: readonly string[], group: string): string[] =>
  MEETING_GROUPS.filter(name => name === group ? !groups.includes(name) : groups.includes(name));

/** What the chosen groups are called; none means the whole team. */
export const meetingForText = (groups: readonly string[]) => groups.length ? new Intl.ListFormat("en-US").format(groups) : "Whole team";

/** A whole-team meeting sends no `subteams` argument, so it still works on a backend that doesn't know it yet. */
export const subteamArgs = (groups: readonly string[]) => groups.length ? { subteams: [...groups] } : {};

// The server keeps a meeting out of Venom Status when its title has a web address: titleShownInApp in
// convex/lib/createEventCore.ts, which is server code the tablet can't load. meetingFor.test.ts checks that both agree.
const WEB_ADDRESS = /:\/\/|\bwww\.|[a-z0-9]\.(?:com|org|net|edu|gov|io|gg|me|us|co|app|dev|ly|link|info|tv)\b/i;
export const titleHasWebAddress = (title: string) => WEB_ADDRESS.test(title.trim());

/** Next to the title box, when the backend shows tablet meetings in Venom Status: who will read what is typed there. */
export function titleReadersText(groups: readonly string[], title: string) {
  if (titleHasWebAddress(title)) return "Venom Status won't show this meeting because the title has a web address. Take the address out to show it.";
  return groups.length
    ? `Students in ${meetingForText(groups)} and their parents will see this title in Venom Status.`
    : "Students and parents will see this title in Venom Status.";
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
