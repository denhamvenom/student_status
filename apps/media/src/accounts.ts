import type { FunctionReturnType } from "convex/server";
import type { api } from "../../../convex/_generated/api";
import { assertNever } from "./access";
import { accounts as copy } from "./copy";

// The rules of Settings › Accounts that need no screen.

export type Account = FunctionReturnType<typeof api.media.metaAccounts.status>["accounts"][number];

/** The dot beside the words. The words always say it too: the colour alone never does. */
export function dotOf(state: Account["state"]): "ok" | "warn" | "off" {
  switch (state) {
    case "working": return "ok";
    case "attention": case "check_failed": return "warn";
    case "not_set_up": case "not_checked": return "off";
    default: return assertNever(state);
  }
}

/** What an Admin should do about it, or null when nothing needs doing. */
export function helpFor({ state, reason }: Pick<Account, "state" | "reason">): string | null {
  switch (state) {
    case "working": return null;
    case "not_set_up": return copy.help.not_set_up;
    case "not_checked": return copy.help.not_checked;
    case "attention": case "check_failed":
      if (reason === "auth" || reason === "permission" || reason === "rate_limited") return copy.help[reason];
      return reason === "network" || reason === "server" ? copy.help.noAnswer : copy.help.other;
    default: return assertNever(state);
  }
}
