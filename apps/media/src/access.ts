import type { FunctionReturnType } from "convex/server";
import type { api } from "../../../convex/_generated/api";

export type Me = FunctionReturnType<typeof api.media.access.me>;
/** A role that can use the app. "none" never reaches the shell. */
export type StaffRole = Exclude<Me["role"], "none">;

/** The people a screen is for. The server enforces access; this only decides what each role is shown. */
export type Audience = readonly StaffRole[];
export const EVERYONE: Audience = ["editor", "reviewer", "admin"];

/** Where each role lands after sign-in (demo `signin()`). */
export function homePath(role: StaffRole): string {
  switch (role) {
    case "editor": return "/mine";
    case "reviewer": return "/review";
    case "admin": return "/calendar";
    default: return assertNever(role);
  }
}

export function assertNever(value: never): never {
  throw new Error(`Unhandled value: ${String(value)}`);
}
