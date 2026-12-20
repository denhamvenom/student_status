/**
 * Clock status join and single-student tap plan. Kept free of React and Convex so the tests can drive them.
 *
 * `timeclockRoster.clockActivity` lists only students with activity; everyone else on the roster has no activity.
 * A single-student tap sends clockGroup once, using the live status as the expected state. The server re-checks
 * every lock, revision and PIN rule; when it reports a conflict or stale state, the kiosk falls back to the
 * preview flow (previewGroup, then the transfer step with the PIN when needed).
 */

/**
 * Which live status query the kiosk subscribes to. `consoleStatus` reports `activityStatus: true` once the backend
 * has `clockActivity`; the site can publish before the backend deploy, so without the field it keeps clockStatus.
 * Null until the console state has loaded.
 */
export function statusQueryFor(consoleState: { activityStatus?: true } | undefined): "clockActivity" | "clockStatus" | null {
  if (consoleState === undefined) return null;
  return consoleState.activityStatus === true ? "clockActivity" : "clockStatus";
}

export type ClockRow<S extends string = string, E extends string = string, I extends string = string> = {
  studentId: S;
  status: "in" | "out" | "no_activity";
  activeSessionId: E | null;
  activeIntervalId: I | null;
  hasConflict: boolean;
};

/** Status for one roster student: a student with no row has no activity, no active visit and no conflict. */
export function clockRowFor<S extends string, E extends string, I extends string>(rows: ReadonlyMap<S, ClockRow<S, E, I>>, studentId: S): ClockRow<S, E, I> {
  return rows.get(studentId) ?? { studentId, status: "no_activity", activeSessionId: null, activeIntervalId: null, hasConflict: false };
}

export type DirectRequest<S extends string, E extends string, I extends string> = {
  sessionRevision: number;
  expected: [{ studentId: S; intervalId: I | null; sessionId: E | null }];
  conflicts: [];
};

/**
 * The clockGroup request for a one-student tap, or null when the kiosk must preview first (a clock-in for a
 * student shown in another event needs the transfer step and the operator PIN).
 */
export function singleTapRequest<S extends string, E extends string, I extends string>(mode: "in" | "out", row: ClockRow<S, E, I>, sessionRevision: number): DirectRequest<S, E, I> | null {
  if (mode === "in" && row.hasConflict) return null;
  return { sessionRevision, expected: [{ studentId: row.studentId, intervalId: row.activeIntervalId, sessionId: row.activeSessionId }], conflicts: [] };
}

/** Results that mean the live status was behind the server: preview again instead of showing an error. */
const PREVIEW_AGAIN = new Set(["TRANSFER_REQUIRED", "STALE_STUDENT", "STALE_SESSION"]);
export function previewAgain(code?: string) { return PREVIEW_AGAIN.has(code ?? ""); }

/**
 * One tap: send the direct request when there is one, otherwise preview. `send` returns undefined when the
 * response was lost (the caller offers a same-key retry), so no preview follows an uncertain request.
 */
export async function clockSingle<R extends { ok: boolean; code?: string }, Q>(request: Q | null, deps: { send: (request: Q) => Promise<R | undefined>; preview: () => Promise<void> }) {
  if (request === null) { await deps.preview(); return; }
  const result = await deps.send(request);
  if (result && !result.ok && previewAgain(result.code)) await deps.preview();
}
