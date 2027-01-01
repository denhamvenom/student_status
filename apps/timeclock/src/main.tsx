import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import ReactDOM from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router";
import { ConvexReactClient, useConvex, useConvexAuth, useConvexConnectionState, useMutation, useQuery, useAction } from "convex/react";
import { ConvexAuthProvider, useAuthActions } from "@convex-dev/auth/react";
import { ThemeProvider, useTheme } from "next-themes";
import type { FunctionReturnType } from "convex/server";
import type { Id } from "../../../convex/_generated/dataModel";
import { api } from "../../../convex/_generated/api";
import { hasElapsedSession, isEarlyClockOut, startVisibleClock } from "./visibleClock";
import { eventQueryTime, eventAvailableAt, calendarStaleAt, skippedEntriesNotice } from "./eventClock";
import { createRosterSnapshot, rosterSnapshotScope } from "./rosterSnapshot";
import { prepareTypography } from "./prepare-typography";
import { clockRowFor, clockSingle, previewAgain, singleTapRequest } from "./tapFlow";
import { backendKnowsSubteams, createKeyFor, createRequest, endingNowNote, isPinRefusal, lengthNote, MEETING_GROUPS, meetingForText, nameReadersText, ranFor, toggleMeetingGroup, webAddressNote, type CreateKey } from "./meetingFor";
import "./theme.css";
import "./style.css";

type SessionId = Id<"timeclockSessions">;
type StudentId = Id<"students">;
type EventRow = FunctionReturnType<typeof api.timeclock.todayEvents>[number];
type Preview = Extract<FunctionReturnType<typeof api.timeclock.previewGroup>, { ok: true }>;
type ClockRequest = { sessionId: SessionId; mode: "in" | "out"; preview: Pick<Preview, "sessionRevision" | "expected" | "conflicts">; transfer: boolean };
type Retry = { label: string; execute: () => Promise<void> };
const newKey = () => crypto.randomUUID();
const time = (n: number | null) => n === null ? "To be set" : new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", timeZone: "America/Chicago" }).format(n);
const dateTime = (n: number | null) => n === null ? "Never" : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: "America/Chicago" }).format(n);
const errors: Record<string, string> = {
  SEASON_TRANSITION: "The season is being updated. New events, clock-ins, transfers, and extensions are paused. You can still clock students out. Try again after the Coach finishes the season change.",
  EXPIRED: "This event has ended. Choose another event.", FINISHED: "This event has finished.", UNAVAILABLE: "This event is unavailable.",
  STALE_SESSION: "The event changed. Review its current status and try again.", STALE_STUDENT: "A student's clock status changed. Review the roster and try again.", STALE_CONSOLE: "Another tab changed the selected event. Review it and try again.",
  TRANSFER_REQUIRED: "A student is clocked into another event. Review and confirm a transfer.", TRANSFER_CONFLICT: "A selected student is already in this event.", ALREADY_IN: "A selected student is already clocked in.", NOT_IN_EVENT: "A selected student is not in this event.",
  PIN_REQUIRED: "Enter the operator PIN.", GROUP_LOCKED: "Group clock-in is locked for this event. Choose Group and enter the operator PIN to unlock it.", PIN_INVALID: "That PIN was not accepted.", PIN_RATE_LIMITED: "Too many PIN attempts. Wait before trying again.", PIN_UNCONFIGURED: "The operator PIN has not been set up. Contact the Coach.",
  STUDENT_UNAVAILABLE: "A selected student is no longer on the active roster, so they cannot be clocked in or out. Reload VenomTime to update the roster. If the student should still be on it, contact the Coach.",
  CLOCK_IN_LIMIT: "A selected student has reached the clock-in limit for this event, so nobody was clocked in. Clock other students in one at a time, and ask the Coach to check that student's attendance.",
  EVENT_CAPACITY: "This event has reached its clock-in capacity.", GROUP_TOO_LARGE: "Select fewer students.", INVALID_GROUP: "Review the selected students.", EXTENSION_LIMIT: "The extension exceeds the limit.", INVALID_WINDOW: "Choose a valid time or duration.", KEY_REUSED: "This request changed. Start a new action.", GROUP_UNLOCK_LIMIT: "Group clock-in cannot be unlocked for more operators at this event. Use individual clock-in.",
  UNSCHEDULED_DAY_LIMIT: "You have created 10 unscheduled events today, the most one person can create in a day. Choose an event under Today's events, or ask another Coach, Mentor, or Travel Lead to sign in and create one.",
  UNSCHEDULED_MONTH_LIMIT: "No more unscheduled events can be created this month. Save this meeting as an event in Venom Status instead: it shows in VenomTime right away, and this limit doesn't stop saved events. Or a Coach or Travel Lead can add it to the Team Calendar. Then choose Refresh Calendar.",
  EVENT_TOO_LONG: "Unscheduled and all-day events can last up to 18 hours (1080 minutes). Choose an earlier end time or a shorter duration.",
  UNKNOWN_SUBTEAM: "One of those subteams isn't on the list, so no event was created. Reload VenomTime and choose again.",
  COACH_ONLY: "Only a Coach can end an event. Ask a Coach to end it from their own phone or computer.",
  NOT_STARTED: "This event has not started yet, so it cannot be ended. Choose Change event to leave it."
};
// The server enforces this limit; checking here gives the message before anything is sent.
const MAX_EVENT_MINUTES = 18 * 60;
const SUBTEAMS_NOT_READY = "No event was created. VenomTime is still finishing an update and can't start a meeting for certain subteams yet. Wait a few minutes and try again. If it keeps happening, contact the Coach.";
const errorText = (code?: string) => errors[code ?? ""] ?? `The action could not finish (${code ?? "unknown"}). Review the current state and try again.`;

function useNow() {
  const [now, setNow] = useState(Date.now());
  useEffect(() => startVisibleClock(() => setNow(Date.now()), 15000), []);
  return now;
}
function useProfileId() {
  const [id, setId] = useState<string | null>(null);
  const [warning, setWarning] = useState("");
  useEffect(() => {
    let active = true;
    const storageKey = `timeclock:profile:${import.meta.env.VITE_CONVEX_URL}`;
    const create = () => {
      const existing = localStorage.getItem(storageKey);
      if (existing && /^[A-Za-z0-9_-]{16,128}$/.test(existing)) return existing;
      const next = crypto.randomUUID();
      localStorage.setItem(storageKey, next);
      return next;
    };
    void (async () => {
      try {
        if (!navigator.locks) throw new Error("Web Locks unavailable");
        const value = await navigator.locks.request(storageKey, create);
        if (active) setId(value);
      } catch { if (active) setWarning("Browser storage or tab coordination is unavailable. Enable it to share event selection across tabs."); }
    })();
    const onStorage = (event: StorageEvent) => { if (event.key === storageKey && event.newValue && /^[A-Za-z0-9_-]{16,128}$/.test(event.newValue)) setId(event.newValue); };
    addEventListener("storage", onStorage);
    return () => { active = false; removeEventListener("storage", onStorage); };
  }, []);
  return { id, warning };
}
function Button({ children, onClick, disabled, primary, danger, pressed }: { children: React.ReactNode; onClick?: () => void; disabled?: boolean; primary?: boolean; danger?: boolean; pressed?: boolean }) {
  return <button type="button" className={`tc-button ${primary ? "tc-button-primary" : ""} ${danger ? "tc-button-danger" : ""}`} aria-pressed={pressed} onClick={onClick} disabled={disabled}>{children}</button>;
}
// A refusal appears under the buttons, which on a small screen is below what is showing. Outside the component so it runs only
// when the message first appears.
const bringIntoView = (node: HTMLElement | null) => { node?.scrollIntoView({ block: "nearest" }); };
function Dialog({ title, children, close, feedback }: { title: string; children: React.ReactNode; close: () => void; feedback?: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = ref.current;
    const trigger = document.activeElement;
    node?.showModal();
    return () => { node?.close(); if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus(); };
  }, []);
  return <dialog ref={ref} className="tc-dialog" aria-label={title} onKeyDown={event => {
    if (event.key !== "Tab") return;
    const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]')].filter(node => node.getClientRects().length > 0);
    const first = controls[0];
    const last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  }} onCancel={event => { event.preventDefault(); close(); }}><h2>{title}</h2>{children}{feedback}</dialog>;
}
// Step 1 of creating an unscheduled event. Nothing is chosen at first; "Whole team" moves straight on.
function MeetingFor({ certain, groups, chooseWholeTeam, chooseCertain, toggle, next, cancel }: { certain: boolean; groups: string[]; chooseWholeTeam: () => void; chooseCertain: () => void; toggle: (group: string) => void; next: () => void; cancel: () => void }) {
  return <><p className="tc-step">Step 1 of 2</p><h3 className="tc-question">Who is this meeting for?</h3><p>Anyone can still clock in. For certain subteams, only their students get subteam attendance, after at least 30 minutes in a row.</p>
    <div className="tc-choices tc-choices-main" role="group" aria-label="Who is this meeting for?"><button type="button" className="tc-button tc-choice" onClick={chooseWholeTeam}>Whole team</button><button type="button" className="tc-button tc-choice" aria-pressed={certain} onClick={chooseCertain}>Certain subteams</button></div>
    {certain && <><p className="tc-meta tc-choices-label">Choose one or more.</p><div className="tc-choices" role="group" aria-label="Subteams">{MEETING_GROUPS.map(group => <button type="button" key={group} className="tc-button tc-choice" aria-pressed={groups.includes(group)} onClick={() => toggle(group)}>{group}</button>)}</div></>}
    <div className="tc-dialog-actions"><Button onClick={cancel}>Cancel</Button>{certain && <Button primary disabled={!groups.length} onClick={next}>Next</Button>}</div></>;
}
function Pin({ value, change }: { value: string; change: (value: string) => void }) {
  return <label className="tc-label">Operator PIN<input className="tc-input" type="password" inputMode="numeric" autoComplete="off" value={value} onChange={e => change(e.target.value)} /></label>;
}
// Reuses the Student Status email-code sign-in (parentEmail provider). The server decides which accounts receive a
// code and whether the signed-in account may operate VenomTime; this form only collects the email and code.
function EmailSignIn({ back }: { back: () => void }) {
  const requestCode = useAction(api.parentEmailAuth.requestCode);
  const { signIn } = useAuthActions();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [resendAt, setResendAt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const normalized = email.trim().toLowerCase();
  const send = async () => {
    if (busy || !normalized || Date.now() < resendAt) return;
    setBusy(true); setError("");
    try { await requestCode({ email: normalized }); setCode(""); setSent(true); setResendAt(Date.now() + 60_000); }
    catch { setError("The code could not be sent. Check the connection and try again."); }
    finally { setBusy(false); }
  };
  const verify = async () => {
    if (busy || !/^\d{6}$/.test(code)) return;
    setBusy(true); setError("");
    try { const result = await signIn("parentEmail", { kind: "otp", email: normalized, code }); if (!result?.signingIn) setError("That code could not be verified. Request a new code and try again."); }
    catch { setError("That code could not be verified. Request a new code and try again."); }
    finally { setBusy(false); }
  };
  return <>{sent ? <form onSubmit={event => { event.preventDefault(); void verify(); }}>
    <p>If {normalized} belongs to an approved Coach, Mentor, or Travel Lead account, a 6-digit code is on its way. It expires in 10 minutes.</p>
    <label className="tc-label">Sign-in code<input className="tc-input" type="text" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={e => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} /></label>
    <div className="tc-actions"><button type="submit" className="tc-button tc-button-primary" disabled={busy || code.length !== 6}>{busy ? "Checking code…" : "Sign in"}</button><Button disabled={busy || Date.now() < resendAt} onClick={() => void send()}>Send a new code</Button><Button disabled={busy} onClick={() => { setSent(false); setCode(""); setError(""); }}>Use a different email</Button></div>
  </form> : <form onSubmit={event => { event.preventDefault(); void send(); }}>
    <p>Use the email address connected to your Coach, Mentor, or Travel Lead account. We will email you a one-time sign-in code.</p>
    <label className="tc-label">Email address<input className="tc-input" type="email" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} /></label>
    <div className="tc-actions"><button type="submit" className="tc-button tc-button-primary" disabled={busy || !normalized}>{busy ? "Sending code…" : "Email me a code"}</button><Button disabled={busy} onClick={back}>Back</Button></div>
  </form>}{error && <p role="alert" className="tc-banner">{error}</p>}</>;
}
function Access() {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const { signIn, signOut } = useAuthActions();
  const status = useQuery(api.timeclockRoster.operatorStatus, isAuthenticated ? {} : "skip");
  const [error, setError] = useState("");
  const [byEmail, setByEmail] = useState(false);
  if (isLoading) return <section className="tc-panel">Checking sign-in…</section>;
  if (!isAuthenticated) return <section className="tc-panel"><h2>Operator sign-in</h2>{byEmail ? <EmailSignIn back={() => setByEmail(false)} /> : <><p>Sign in with an approved Coach, Mentor, or Travel Lead account, using Google or your email address.</p><div className="tc-actions"><Button primary onClick={() => { setError(""); void signIn("google", { redirectTo: `${location.origin}/` }).catch(() => setError("Sign-in could not start. Please try again.")); }}>Sign in with Google</Button><Button onClick={() => { setError(""); setByEmail(true); }}>Sign in with email</Button></div>{error && <p role="alert" className="tc-banner">{error}</p>}</>}</section>;
  if (status === undefined) return <section className="tc-panel">Checking access…</section>;
  if (!status.allowed) return <section className="tc-panel"><h2>Access unavailable</h2><p role="alert">VenomTime is available only to approved Coaches, Mentors, and Travel Leads. Contact the Coach if you need access.</p><Button onClick={() => { setByEmail(false); void signOut(); }}>Sign out and use another account</Button></section>;
  return <Timeclock role={status.role!} />;
}
function Timeclock({ role }: { role: "coach" | "mentor" }) {
  const now = useNow();
  const convex = useConvex();
  const { signOut } = useAuthActions();
  const { resolvedTheme, setTheme } = useTheme();
  const connection = useConvexConnectionState();
  const { id: profileId, warning } = useProfileId();
  const queryTime = eventQueryTime(now);
  const calendarRow = useQuery(api.calendarState.status, { now: queryTime });
  const calendar = calendarRow && { ...calendarRow, stale: calendarStaleAt(calendarRow, now) };
  const calendarLate = !!calendar && (!calendar.configured || calendar.stale || !!calendar.error);
  const skippedNotice = calendar && skippedEntriesNotice(calendar, calendarLate);
  const consoleState = useQuery(api.timeclock.consoleStatus, profileId ? { profileId } : "skip");
  const sessionId = consoleState?.selectedSessionId ?? null;
  const rosterScope = rosterSnapshotScope(sessionId, now);
  const rosterStore = useMemo(() => createRosterSnapshot(() => convex.query(api.timeclockRoster.list, {})), [convex]);
  const rosterSnapshot = useSyncExternalStore(rosterStore.subscribe, rosterStore.getSnapshot);
  const consoleReady = consoleState !== undefined;
  useEffect(() => {
    if (!consoleReady) return;
    void rosterStore.load(rosterScope);
  }, [rosterStore, rosterScope, consoleReady]);
  const roster = rosterSnapshot.scope === rosterScope ? rosterSnapshot.data : undefined;
  const rosterError = rosterSnapshot.scope === rosterScope && rosterSnapshot.error;
  const refreshCalendarAction = useAction(api.calendar.refreshNow);
  const [calendarRefreshing, setCalendarRefreshing] = useState(false);
  const [calendarMessage, setCalendarMessage] = useState('');
  const [calendarFailed, setCalendarFailed] = useState(false);
  const refreshCalendar = async () => {
    setCalendarRefreshing(true); setCalendarMessage(''); setCalendarFailed(false);
    try {
      const result = await refreshCalendarAction({});
      setCalendarFailed(result.status === 'failed');
      setCalendarMessage(result.status === 'refreshed' ? 'Calendar refreshed.' : result.status === 'skipped' ? 'Calendar refresh could not start. Wait a minute and try again. If it continues, contact the Coach.' : 'Calendar refresh failed. Check the connection and try again.');
    } catch { setCalendarFailed(true); setCalendarMessage('Calendar refresh failed. Check the connection and try again.'); }
    finally { setCalendarRefreshing(false); }
  };
  const sessionRef = useRef(sessionId);
  sessionRef.current = sessionId;
  // clockActivity reads only students with activity; rows join to the memory-only roster below.
  const clock = useQuery(api.timeclockRoster.clockActivity, sessionId ? { sessionId } : "skip");
  const openMutation = useMutation(api.timeclock.openOccurrence);
  const createMutation = useMutation(api.timeclock.createUnscheduled);
  const selectMutation = useMutation(api.timeclock.selectConsole);
  const groupMutation = useMutation(api.timeclock.clockGroup);
  const unlockGroupMutation = useMutation(api.timeclock.unlockGroupClock);
  const outAllMutation = useMutation(api.timeclock.clockOutAll);
  const extendMutation = useMutation(api.timeclock.extend);
  const endMutation = useMutation(api.timeclock.endEvent);
  const signOutAuthorization = useMutation(api.timeclockPinControl.authorizeSignOutControl);
  const [checked, setChecked] = useState<Set<StudentId>>(new Set());
  const [rosterMode, setRosterMode] = useState<"individual" | "group">("individual");
  const [dialog, setDialog] = useState<"allDay" | "unscheduled" | "switch" | "extend" | "outAll" | "endEvent" | "signOut" | "groupUnlock" | null>(null);
  const [opening, setOpening] = useState<EventRow | null>(null);
  const [target, setTarget] = useState<SessionId | null>(null);
  const [transfer, setTransfer] = useState<ClockRequest | null>(null);
  const [earlyOut, setEarlyOut] = useState<{ studentId: StudentId; name: string; scheduledEnd: number } | null>(null);
  const [pin, setPin] = useState("");
  const [allDayEnd, setAllDayEnd] = useState("");
  const [title, setTitle] = useState("");
  const [duration, setDuration] = useState(60);
  // Who the new event is for: nothing chosen, then the whole team (no groups) or certain subteams.
  const [certain, setCertain] = useState(false);
  const [groups, setGroups] = useState<string[]>([]);
  const [createStep, setCreateStep] = useState<1 | 2>(1);
  const nameInput = useRef<HTMLInputElement>(null);
  // Closing the dialog while the backend is being checked stops the event from being created.
  const createAttempt = useRef(0);
  const createKey = useRef<CreateKey | null>(null);
  useEffect(() => { if (createStep === 2) nameInput.current?.focus(); }, [createStep]);
  const [halfHours, setHalfHours] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const [retry, setRetry] = useState<Retry | null>(null);
  const uncertainRef = useRef(false);
  const elapsed = hasElapsedSession(!!sessionId, consoleState?.session?.effectiveEnd ?? null, now, clock?.state);
  const active = !!sessionId && !elapsed;
  // The event list is needed only while choosing an event; the active heading comes from consoleStatus.
  const eventRows = useQuery(api.timeclock.todayEvents, consoleState !== undefined && !active ? { asOf: queryTime } : "skip");
  const events = eventRows?.map(event => ({ ...event, available: eventAvailableAt(event, now) }));
  const statuses = useMemo(() => new Map(clock?.students.map(s => [s.studentId, s]) ?? []), [clock]);
  // clockActivity leaves out students without activity, so a missing row means no activity.
  const statusFor = (id: StudentId) => clock ? clockRowFor(statuses, id) : undefined;
  const inCount = clock && roster ? roster.students.filter(s => statuses.get(s.studentId)?.status === "in").length : 0;
  // Group clock-in opens only after the operator PIN unlocks it on the server for this console and event. The
  // unlock lasts until the event ends or the console changes events; the server enforces it on every group clock-in.
  // The status time stays fixed per selected event so the subscription does not restart on every clock tick; the
  // elapsed check below leaves Group mode at the effective end, and the server closes the event at that time.
  const [groupAsOf, setGroupAsOf] = useState(() => Date.now());
  const groupStatus = useQuery(api.timeclock.groupClockStatus, profileId && sessionId && active ? { profileId, sessionId, asOf: groupAsOf } : "skip");
  const groupUnlocked = active && groupStatus?.unlocked === true;
  useEffect(() => { setChecked(new Set()); setTransfer(null); setEarlyOut(null); setDialog(null); setPin(""); setRosterMode("individual"); setGroupAsOf(Date.now()); }, [sessionId]);
  // An ended event is locked: close dialogs and leave Group mode even before the server closes the session.
  useEffect(() => { if (elapsed) { setDialog(null); setTransfer(null); setEarlyOut(null); setPin(""); setRosterMode("individual"); setChecked(previous => previous.size ? new Set() : previous); } }, [elapsed]);
  const dialogOpen = dialog !== null || transfer !== null || earlyOut !== null;
  // Opening a dialog clears a stale success banner; while it is open, errors show only inside the dialog.
  useEffect(() => { if (dialogOpen) setNotice(""); }, [dialogOpen]);
  const groupLocked = groupStatus !== undefined && !groupStatus.unlocked;
  // A lost unlock (event ended, console switched elsewhere) returns the roster to individual clocking.
  useEffect(() => { if (groupLocked) { setRosterMode(mode => mode === "group" ? "individual" : mode); setChecked(previous => previous.size ? new Set() : previous); } }, [groupLocked]);
  const close = () => { createAttempt.current++; setDialog(null); setTransfer(null); setEarlyOut(null); setPin(""); setError(""); };
  const openGroup = () => {
    setError("");
    if (groupUnlocked) { setRosterMode("group"); return; }
    setPin(""); setDialog("groupUnlock");
  };
  const unlockGroup = () => {
    if (!profileId || !sessionId || !pin) return;
    const args = { profileId, sessionId, pin };
    void run("Group clock-in unlock", () => unlockGroupMutation(args), () => { close(); setRosterMode("group"); });
  };
  // Returns the result, or undefined when nothing ran or the response was lost. `quiet` codes are left to the
  // caller (a one-tap clock that previews again); a same-key retry always reports its result. `success` may return
  // its own success message.
  const run = async <T extends { ok: boolean; code?: string }>(label: string, command: () => Promise<T>, success?: (result: T) => void | string | Promise<void>, retrying = false, quiet?: (code?: string) => boolean): Promise<T | undefined> => {
    if (uncertainRef.current && !retrying) return;
    setBusy(true); setError(""); setRetry(null);
    try {
      const result = await command();
      uncertainRef.current = false;
      if (!result.ok) { if (!quiet?.(result.code)) setError(errorText(result.code)); return result; }
      const message = await success?.(result); setNotice(message || `${label} completed.`);
      return result;
    } catch {
      uncertainRef.current = true;
      setError("The connection was interrupted. This action may have completed. Retry the same request to check safely.");
      setRetry({ label, execute: async () => { await run(label, command, success, true); } });
    } finally { setBusy(false); }
  };
  const select = async (next?: SessionId, enteredPin?: string) => {
    if (!profileId || !consoleState) return;
    setBusy(true); setError("");
    try {
      const result = await selectMutation({ profileId, expectedRevision: consoleState.revision, selectedSessionId: next, pin: enteredPin });
      if (!result.ok) { setError(errorText(result.code)); return; }
      close(); setNotice(next ? "Event selected." : "Returned to event selection.");
    } catch { setError("Could not change the selected event. Check the connection and try again."); }
    finally { setBusy(false); }
  };
  const choose = (next?: SessionId) => {
    setError("");
    if (active && consoleState?.selectedSessionId !== next) { setTarget(next ?? null); setPin(""); setDialog("switch"); }
    else void select(next);
  };
  const open = (item: EventRow) => {
    if (item.sessionId && item.state === "open") { choose(item.sessionId); return; }
    if (item.allDay) { setOpening(item); setAllDayEnd(""); setDialog("allDay"); return; }
    const commandKey = newKey();
    void run("Event opening", () => openMutation({ occurrenceId: item.occurrenceId, key: commandKey }), async result => { close(); if (result.sessionId) await select(result.sessionId); });
  };
  const startCreating = () => { setTitle(""); setDuration(60); setCertain(false); setGroups([]); setCreateStep(1); setPin(""); setError(""); setDialog("unscheduled"); };
  // Present on a backend that shows a meeting started here to families. It asks for the operator PIN before it does.
  const showsInApp = !!consoleState?.startsShowInApp;
  const webNote = webAddressNote(groups, title);
  const create = async () => {
    const cleaned = title.trim();
    if (!cleaned || cleaned.length > 160 || !Number.isInteger(duration) || duration <= 0) { setError("Enter a title and a positive whole-minute duration."); return; }
    if (duration > MAX_EVENT_MINUTES) { setError(errorText("EVENT_TOO_LONG")); return; }
    if (groups.length) {
      const attempt = ++createAttempt.current;
      setBusy(true); setError("");
      const ready = await backendKnowsSubteams(() => convex.query(api.subteamAttendance.student, {}));
      setBusy(false);
      if (createAttempt.current !== attempt) return;
      if (!ready) { setError(SUBTEAMS_NOT_READY); return; }
    }
    const request = createRequest(cleaned, duration, groups, showsInApp);
    const saved = createKeyFor(createKey.current, request, newKey);
    createKey.current = saved;
    const args = { ...request, ...(showsInApp ? { pin } : {}), key: saved.key };
    const command = () => createMutation(args).then(result => { if (!result.ok && isPinRefusal(result.code)) setPin(""); return result; });
    void run("Unscheduled event creation", command, async result => { createKey.current = null; close(); if (result.sessionId) await select(result.sessionId); });
  };
  const endingNote = endingNowNote(!!consoleState?.session?.forSubteams, consoleState?.session ? ranFor(consoleState.session, now) : null);
  // The console returns to event selection by itself once the server closes the event.
  const endEvent = () => {
    if (!sessionId || !consoleState?.session || !pin) return;
    const args = { sessionId, expectedRevision: consoleState.session.revision, pin, key: newKey() };
    void run("Event ending", () => endMutation(args), result => { close(); return result.count ? `Event ended. ${result.count} student${result.count === 1 ? " was" : "s were"} clocked out.` : "Event ended. No students were still clocked in."; });
  };
  const submitClock = async (request: ClockRequest, enteredPin?: string, quiet?: (code?: string) => boolean) => {
    if (!active || sessionRef.current !== request.sessionId) { setError("The selected event changed. Preview the students again."); return; }
    const commandKey = newKey();
    const args = { sessionId: request.sessionId, mode: request.transfer ? "transfer" as const : request.mode, expectedRevision: request.preview.sessionRevision, expected: request.preview.expected, pin: enteredPin, profileId: profileId ?? undefined, key: commandKey };
    // Without a PIN on the request, a group clock-in relies on the Group unlock; report a lost unlock plainly.
    const command = () => groupMutation(args).then(result => !result.ok && result.code === "PIN_REQUIRED" && args.mode === "in" && args.pin === undefined ? { ...result, code: "GROUP_LOCKED" } : result);
    return await run(request.mode === "in" ? "Clock-in" : "Clock-out", command, () => { setChecked(new Set()); setTransfer(null); setPin(""); }, false, quiet);
  };
  const preview = async (mode: "in" | "out", ids: StudentId[]) => {
    if (!sessionId || !active || !ids.length || uncertainRef.current) return;
    const previewSession = sessionId;
    setBusy(true); setError(""); setRetry(null);
    try {
      const result = await convex.query(api.timeclock.previewGroup, { sessionId, studentIds: ids });
      if (sessionRef.current !== previewSession) return;
      if (!result.ok) { setError(errorText(result.code)); return; }
      const request = { sessionId: previewSession, mode, preview: result, transfer: mode === "in" && result.conflicts.length > 0 };
      if (request.transfer) { setPin(""); setTransfer(request); }
      else await submitClock(request);
    } catch { setError("Could not preview current clock status. Check the connection and try again."); }
    finally { setBusy(false); }
  };
  // One student, one server call: the live status is the expected state and clockGroup re-checks it. A student
  // shown in another event, or a server answer that the status was behind, goes through the preview flow.
  const tapSingle = async (mode: "in" | "out", id: StudentId) => {
    const row = statusFor(id);
    if (!sessionId || !active || !clock || !row || uncertainRef.current) return;
    const tapSession = sessionId;
    await clockSingle(singleTapRequest(mode, row, clock.revision), {
      send: direct => submitClock({ sessionId: tapSession, mode, preview: direct, transfer: false }, undefined, previewAgain),
      preview: () => preview(mode, [id]),
    });
  };
  // Clock-in stays one tap. Clock-out before the meeting's scheduled end asks first.
  const clockIndividual = (id: StudentId, name: string, isIn: boolean) => {
    const scheduledEnd = consoleState?.session?.scheduledEnd ?? null;
    if (isIn && scheduledEnd !== null && isEarlyClockOut(Date.now(), scheduledEnd)) { setError(""); setEarlyOut({ studentId: id, name, scheduledEnd }); return; }
    void tapSingle(isIn ? "out" : "in", id);
  };
  const selected = [...checked];
  const selectedIn = selected.filter(id => statuses.get(id)?.status === "in");
  const selectedOut = selected.filter(id => statuses.get(id)?.status !== "in");
  const commandLocked = busy || !!retry || !connection.isWebSocketConnected;
  const dialogFeedback = <>{error && <p ref={bringIntoView} className="tc-banner" role="alert">{error}</p>}{retry &&<div className="tc-banner" role="alert">The last request may have reached the server. <Button disabled={busy || !connection.isWebSocketConnected} onClick={() => void retry.execute()}>Retry same {retry.label.toLowerCase()} request</Button></div>}</>;
  const themeSwitch = <button type="button" className="tc-theme-switch" role="switch" aria-checked={resolvedTheme === "dark"} aria-label="Dark mode" onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M20.9 13A9 9 0 0 1 11 3.1 9 9 0 1 0 20.9 13Z" /></svg><span className="tc-theme-track"><span /></span></button>;
  return <div className={`tc-shell ${active ? "tc-shell-active" : ""}`}>
    {!active && <div className="tc-toolbar"><span className="tc-status">Connected as {role === "coach" ? "Coach" : "Mentor"}</span><div className="tc-actions">{themeSwitch}<Button disabled={commandLocked} onClick={() => { setPin(""); setDialog("signOut"); }}>Sign out</Button></div></div>}
    <div className="tc-actions"><Button disabled={calendarRefreshing || !connection.isWebSocketConnected} onClick={() => void refreshCalendar()}>{calendarRefreshing ? 'Refreshing Calendar…' : 'Refresh Calendar'}</Button>{calendar?.configured !== false && <span className="tc-meta">Calendar updates every 15 minutes.</span>}</div>
    {calendarMessage && <p className="tc-banner" role={calendarFailed ? 'alert' : 'status'}>{calendarMessage}</p>}
    {rosterError && <div className="tc-banner" role="alert">The student roster could not load. <Button disabled={rosterSnapshot.pending || !connection.isWebSocketConnected} onClick={() => void rosterStore.load(rosterScope)}>Retry roster</Button></div>}
    {warning && <p className="tc-banner" role="alert">{warning}</p>}
    {!connection.isWebSocketConnected && <p className="tc-banner" role="status">Connection interrupted. Clocking is paused until the connection returns. Any submitted request may still be completing.</p>}
    {calendar && calendarLate && <p className="tc-banner" role="status">Calendar {calendar.configured ? "updates are delayed" : "is not configured"}. {calendar.lastSuccessAt ? `Last updated ${dateTime(calendar.lastSuccessAt)}.` : "No successful update yet."} Open events may use the last confirmed schedule.{calendar.configured && " Select Refresh Calendar to try again."}</p>}
    {skippedNotice && <p className="tc-banner" role="status">{skippedNotice}</p>}
    {error && !dialogOpen && <p className="tc-banner" role="alert">{error}</p>}{notice && <p className="tc-banner" role="status">{notice}</p>}
    {retry && !dialogOpen && <div className="tc-banner">The last request may have reached the server. <Button disabled={busy || !connection.isWebSocketConnected} onClick={() => void retry.execute()}>Retry same {retry.label.toLowerCase()} request</Button></div>}
    {!profileId || !consoleState ? <section className="tc-panel"><p>Loading your event selection…</p></section> : !active ? <section className="tc-panel"><div className="tc-title"><div><p className="eyebrow">Event selection</p><h2>Today's events</h2></div><Button primary disabled={commandLocked} onClick={startCreating}>Create unscheduled event</Button></div>
      {elapsed && <p className="tc-banner" role="status">The selected event has ended. Select another event to continue.</p>}
      {events === undefined ? <p>Loading events…</p> : events.length === 0 ? <p>No events are listed for today. You can create an unscheduled event.</p> : <div className="tc-card-grid">{events.map(item => <article className="tc-card" key={item.occurrenceId}><p className="eyebrow">{item.allDay ? "All day" : "Scheduled"} · {item.state}</p><h3>{item.title}</h3><p className="tc-meta">{item.allDay && item.scheduledStart === null ? "Set an end time when opening" : `${time(item.scheduledStart)} – ${time(item.effectiveEnd ?? item.scheduledEnd)}`}</p>{item.needsReview && <p className="tc-banner">Calendar change needs review</p>}<Button primary disabled={!item.available || commandLocked} onClick={() => open(item)}>{item.sessionId && item.state === "open" ? "Select event" : "Open event"}</Button></article>)}</div>}
    </section> : <><section className="tc-panel tc-event-panel"><div className="tc-title"><div><h2>{consoleState.session?.title ?? "Selected event"}</h2><p className="tc-meta">Scheduled {time(consoleState.session?.scheduledStart ?? null)} – {time(consoleState.session?.scheduledEnd ?? null)} · Closes {time(consoleState.session?.effectiveEnd ?? null)} (Chicago time)</p></div><div className="tc-event-tools"><span className="tc-status">{inCount} clocked in</span>{themeSwitch}</div></div><div className="tc-actions"><Button disabled={commandLocked} onClick={() => choose()}>Change event</Button><Button disabled={commandLocked} onClick={() => { setPin(""); setHalfHours(1); setDialog("extend"); }}>Extend event</Button><Button danger disabled={commandLocked || inCount === 0} onClick={() => setDialog("outAll")}>Clock out all</Button>{consoleState.canEndEvent && <Button danger disabled={commandLocked} onClick={() => { setPin(""); setDialog("endEvent"); }}>End event</Button>}</div></section>
      <section className="tc-panel tc-roster-panel"><div className="tc-title tc-roster-title"><div><h2>Clock students</h2></div><span className="tc-meta">{rosterMode === "group" ? `${checked.size} selected` : "Individual"}</span></div>{roster?.unreviewedCount ? <p className="tc-banner">{roster.unreviewedCount} student name{roster.unreviewedCount === 1 ? " needs" : "s need"} Coach review before clocking. Contact the Coach for name review.</p> : null}<div className="tc-actions" role="group" aria-label="Clocking mode"><Button primary={rosterMode === "individual"} pressed={rosterMode === "individual"} onClick={() => { setRosterMode("individual"); setChecked(new Set()); }}>Individual</Button><Button primary={rosterMode === "group"} pressed={rosterMode === "group"} disabled={commandLocked && rosterMode !== "group"} onClick={openGroup}>Group</Button></div>{rosterMode === "group" && <div className="tc-actions"><Button primary disabled={commandLocked || !!retry || selectedOut.length === 0} onClick={() => void preview("in", selectedOut)}>Clock in selected ({selectedOut.length})</Button><Button disabled={commandLocked || !!retry || selectedIn.length === 0} onClick={() => void preview("out", selectedIn)}>Clock out selected ({selectedIn.length})</Button><Button disabled={checked.size === 0} onClick={() => setChecked(new Set())}>Clear selection</Button></div>}
        {roster === undefined || clock === undefined ? <p>Loading live roster…</p> : roster.students.length === 0 ? <p>No reviewed students are available for clocking.</p> : <div className="tc-roster">{roster.students.map(student => { const state = statusFor(student.studentId); const isIn = state?.status === "in"; return <div className="tc-roster-row" key={student.studentId}>{rosterMode === "group" ? <label className="tc-check"><input type="checkbox" disabled={student.collision} checked={checked.has(student.studentId)} onChange={() => setChecked(previous => { const next = new Set(previous); if (next.has(student.studentId)) next.delete(student.studentId); else next.add(student.studentId); return next; })} aria-label={`Select ${student.displayName}${student.subteam ? ` · ${student.subteam}` : ""}`} /><span><strong>{student.displayName}</strong>{student.subteam && <small> · {student.subteam}</small>}{student.collision && <small> · Name collision needs review</small>}</span></label> : <span><strong>{student.displayName}</strong>{student.subteam && <small> · {student.subteam}</small>}{student.collision && <small> · Name collision needs review</small>}</span>}<span className="tc-status">{isIn ? "In" : state?.status === "out" ? "Out" : "No activity"}{state?.hasConflict ? " · In another event" : ""}</span>{rosterMode === "individual" && <Button disabled={commandLocked || !!retry || !state || student.collision} onClick={() => clockIndividual(student.studentId, student.displayName, isIn)}>{isIn ? "Clock out" : state?.hasConflict ? "Transfer in" : "Clock in"}</Button>}</div>; })}</div>}
      </section></>}
    {dialog === "allDay" && opening && <Dialog title="Open all-day event" close={close} feedback={dialogFeedback}><p>{opening.title} starts when you confirm. Choose an end time in Chicago time, up to 18 hours from now.</p><label className="tc-label">Event end (Chicago)<input className="tc-input" type="datetime-local" value={allDayEnd} onChange={e => setAllDayEnd(e.target.value)} /></label><div className="tc-dialog-actions"><Button onClick={close}>Cancel</Button><Button primary disabled={commandLocked || !allDayEnd} onClick={() => { const end = chicagoInputToEpoch(allDayEnd); if (end === null || end <= Date.now()) { setError("Choose a future Chicago end time."); return; } if (end - Date.now() > MAX_EVENT_MINUTES * 60000) { setError(errorText("EVENT_TOO_LONG")); return; } const commandKey = newKey(); void run("Event opening", () => openMutation({ occurrenceId: opening.occurrenceId, allDayEnd: end, key: commandKey }), async result => { close(); if (result.sessionId) await select(result.sessionId); }); }}>Open event</Button></div></Dialog>}
    {dialog === "unscheduled" && <Dialog title="Create unscheduled event" close={close} feedback={dialogFeedback}>{createStep === 1 ? <MeetingFor certain={certain} groups={groups} chooseWholeTeam={() => { setCertain(false); setGroups([]); setError(""); setCreateStep(2); }} chooseCertain={() => setCertain(true)} toggle={group => setGroups(previous => toggleMeetingGroup(previous, group))} next={() => { setError(""); setCreateStep(2); }} cancel={close} /> : <><p className="tc-step">Step 2 of 2</p><p className="tc-for">For: <strong>{meetingForText(groups)}</strong></p><p>{groups.length ? `Starts as Not required.${lengthNote(groups, duration) ? "" : " It counts toward subteam attendance for students there at least 30 minutes in a row."}` : "Starts as Not required. A Coach can change this in Venom Status, under Attendance."}</p>{showsInApp && <p id="tc-name-readers" className="tc-readers">{nameReadersText(groups)}</p>}<label className="tc-label">Event name<input ref={nameInput} className="tc-input" maxLength={160} value={title} aria-describedby={showsInApp ? "tc-name-readers tc-name-web" : undefined} onChange={e => setTitle(e.target.value)} /></label>{showsInApp && <div id="tc-name-web" role="status">{webNote && <p className="tc-banner tc-web-note">{webNote}</p>}</div>}<label className="tc-label">Duration in minutes<input className="tc-input" type="number" min={1} max={MAX_EVENT_MINUTES} step={1} value={duration} onChange={e => setDuration(Number(e.target.value))} /></label><div role="status">{lengthNote(groups, duration) && <p className="tc-note">{lengthNote(groups, duration)}</p>}</div>{showsInApp && <Pin value={pin} change={setPin} />}<div className="tc-dialog-actions"><Button onClick={close}>Cancel</Button><Button disabled={busy || !!retry} onClick={() => { setError(""); setCreateStep(1); }}>Back</Button><Button primary disabled={commandLocked || !title.trim() || duration <= 0 || (showsInApp && !pin)} onClick={() => void create()}>Create event</Button></div></>}</Dialog>}
    {dialog === "switch" && <Dialog title="Change selected event" close={close} feedback={dialogFeedback}><p>Enter the operator PIN to leave this active event. This changes the selected event in all tabs of this browser.</p><Pin value={pin} change={setPin} /><div className="tc-dialog-actions"><Button onClick={close}>Cancel</Button><Button primary disabled={commandLocked || !pin} onClick={() => void select(target ?? undefined, pin)}>Confirm change</Button></div></Dialog>}
    {transfer && <Dialog title="Confirm student transfer" close={close} feedback={dialogFeedback}><p>The following students are clocked into another event. Confirming clocks them out there and into this event. Selected students who are not already clocked in will also be clocked in.</p><ul>{transfer.preview.conflicts.map(conflict => { const student = roster?.students.find(row => row.studentId === conflict.studentId); return <li key={conflict.studentId}>{student ? `${student.displayName}${student.subteam ? ` · ${student.subteam}` : ""}` : "Selected student"}</li>; })}</ul><Pin value={pin} change={setPin} /><div className="tc-dialog-actions"><Button onClick={close}>Cancel</Button><Button danger disabled={commandLocked || !!retry || !pin || !active} onClick={() => void submitClock(transfer, pin)}>Confirm transfer</Button></div></Dialog>}
    {dialog === "groupUnlock" && <Dialog title="Unlock Group clock-in" close={close} feedback={dialogFeedback}><p>Enter the operator PIN to open Group clock-in. It stays unlocked for you on this device until this event ends or the selected event changes.</p><Pin value={pin} change={setPin} /><div className="tc-dialog-actions"><Button onClick={close}>Cancel</Button><Button primary disabled={commandLocked || !!retry || !pin || !active} onClick={unlockGroup}>Unlock Group clock-in</Button></div></Dialog>}
    {earlyOut && <Dialog title="Clock out early?" close={close} feedback={dialogFeedback}><p><strong>{earlyOut.name}</strong>, the meeting is scheduled until {time(earlyOut.scheduledEnd)}. Clock out early?</p><div className="tc-dialog-actions tc-dialog-actions-large"><Button primary onClick={close}>No, stay clocked in</Button><Button danger disabled={commandLocked || !!retry || !active} onClick={() => { const id = earlyOut.studentId; setEarlyOut(null); void tapSingle("out", id); }}>Yes, clock me out</Button></div></Dialog>}
    {dialog === "extend" && <Dialog title="Extend event" close={close} feedback={dialogFeedback}><p>Add time in half-hour increments. The total extension limit is four hours.</p><label className="tc-label">Half-hour increments<select className="tc-select" value={halfHours} onChange={e => setHalfHours(Number(e.target.value))}>{Array.from({ length: 8 }, (_, i) => <option key={i + 1} value={i + 1}>{(i + 1) * 30} minutes</option>)}</select></label><Pin value={pin} change={setPin} /><div className="tc-dialog-actions"><Button onClick={close}>Cancel</Button><Button primary disabled={commandLocked || !pin || !active} onClick={() => { if (!sessionId || !consoleState?.session) return; const commandKey = newKey(); const revision = consoleState.session.revision; const args = { sessionId, halfHours, expectedRevision: revision, pin, key: commandKey }; void run("Extension", () => extendMutation(args), close); }}>Extend event</Button></div></Dialog>}
    {dialog === "outAll" && <Dialog title="Clock out all students" close={close} feedback={dialogFeedback}><p>Clock out everyone currently in this event?</p><div className="tc-dialog-actions"><Button onClick={close}>Cancel</Button><Button danger disabled={commandLocked || !active} onClick={() => { if (!sessionId || !consoleState?.session) return; const commandKey = newKey(); const revision = consoleState.session.revision; void run("Clock-out all", () => outAllMutation({ sessionId, expectedRevision: revision, key: commandKey }), close); }}>Clock out all</Button></div></Dialog>}
    {dialog === "endEvent" && <Dialog title="End this event?" close={close} feedback={dialogFeedback}><p><strong>{consoleState?.session?.title ?? "The selected event"}</strong> will end now, and everyone still clocked in will be clocked out. The event cannot be reopened. Attendance so far is kept.{endingNote}</p><Pin value={pin} change={setPin} /><div className="tc-dialog-actions"><Button onClick={close}>Cancel</Button><Button danger disabled={commandLocked || !pin || !active} onClick={endEvent}>End event</Button></div></Dialog>}
    {dialog === "signOut" && <Dialog title="Sign out" close={close} feedback={dialogFeedback}><p>Enter the operator PIN to sign out of VenomTime.</p><Pin value={pin} change={setPin} /><div className="tc-dialog-actions"><Button onClick={close}>Cancel</Button><Button primary disabled={commandLocked || !pin} onClick={() => { setBusy(true); setError(""); void signOutAuthorization({ pin }).then(result => { if (!result.ok) { setError(errorText(result.code)); return; } setPin(""); return signOut(); }).catch(() => setError("Sign-out authorization could not be completed. Check the connection and try again.")).finally(() => setBusy(false)); }}>Sign out</Button></div></Dialog>}
  </div>;
}
// Interpret the all-day end in the team's time zone, including daylight-saving transitions.
function chicagoInputToEpoch(input: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(input);
  if (!match) return null;
  const [, year, month, day, hour, minute] = match.map(Number);
  const desired = Date.UTC(year, month - 1, day, hour, minute);
  const formatter = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const parts = (epoch: number) => Object.fromEntries(formatter.formatToParts(epoch).filter(p => p.type !== "literal").map(p => [p.type, Number(p.value)]));
  for (const offset of [5, 6]) {
    const candidate = desired + offset * 3600000;
    const p = parts(candidate);
    if (p.year === year && p.month === month && p.day === day && p.hour === hour && p.minute === minute) return candidate;
  }
  return null;
}
class Boundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <section className="tc-panel"><p role="alert">Unable to connect. Reload this page to try again.</p></section> : this.props.children; }
}
const convexUrl = import.meta.env.VITE_CONVEX_URL;
const client = convexUrl ? new ConvexReactClient(convexUrl) : null;
const app = <main className="tc-app"><header className="tc-header"><div className="tc-brand-link"><img src="/assets/logos/logo-mark-white-text.png" width={39} height={34} alt="" className="tc-brand" /><h1><span className="sr-only">VenomTime</span><span aria-hidden="true">Venom<span className="tc-wordmark-accent">Time</span></span></h1></div><p className="tc-header-note">FIRST TEAM 8044{import.meta.env.DEV && ' · DEVELOPMENT'}</p></header><Boundary>{client ? <ConvexAuthProvider client={client} storageNamespace={`timeclock:${convexUrl}`}><Access /></ConvexAuthProvider> : <section className="tc-panel"><p role="alert">VenomTime is unavailable. Please contact the Coach for help.</p></section>}</Boundary><footer className="tc-footer"><span>Denham Venom · VenomTime</span><nav aria-label="Public information"><a href="https://students.team8044.org/about">About</a><a href="https://students.team8044.org/privacy">Privacy</a><a href="https://students.team8044.org/terms">Terms</a></nav></footer></main>;
const router = createBrowserRouter([{ path: "*", element: app }]);
await prepareTypography();
ReactDOM.createRoot(document.getElementById("root")!).render(<React.StrictMode><ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange><RouterProvider router={router} /></ThemeProvider></React.StrictMode>);
