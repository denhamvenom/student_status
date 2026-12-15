import { Component, useEffect, useRef, useState, type ReactNode } from "react";
import { useAuthActions } from "@convex-dev/auth/react";
import { useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { developerSignIn as copy } from "./copy";
import { DEV_KEY_STORAGE } from "./session";
import { userFacingMessage } from "./userFacingMessage";
import "./DeveloperSignIn.css";

// Development only. SignIn.tsx loads this behind `import.meta.env.DEV`, and devSignInGuard.ts fails any production build that
// contains it. It signs in as one of a fixed list of fictional accounts on the development deployment; see docs/DECISIONS.md
// "Developer sign-in". The server decides everything: the panel only shows the list the backend returns and sends the key.
const MIN_KEY_LENGTH = 32; // Mirrors convex/lib/developerSignIn.ts; the server is the real check.
const SIGN_IN_TIMEOUT_MS = 20_000;
const OPEN_APP_TIMEOUT_MS = 10_000;
const TIMED_OUT = Symbol("timed out");

type Attempt = { status: "idle" } | { status: "signingIn"; persona: string } | { status: "failed"; message: string };

function readKey(): string {
  try {
    return window.sessionStorage.getItem(DEV_KEY_STORAGE) ?? "";
  } catch {
    return ""; // Storage is blocked: the key is typed each time.
  }
}

function saveKey(value: string) {
  try {
    window.sessionStorage.setItem(DEV_KEY_STORAGE, value);
  } catch {
    // Tab-only convenience; without storage the key is typed each time.
  }
}

/** A backend without this feature must never break the normal sign-in screen. */
class HideOnError extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? null : this.props.children; }
}

export default function DeveloperSignIn() {
  return <HideOnError><Panel /></HideOnError>;
}

function Panel() {
  const personas = useQuery(api.developerSignIn.available);
  const { signIn } = useAuthActions();
  const [key, setKey] = useState(readKey);
  const [attempt, setAttempt] = useState<Attempt>({ status: "idle" });
  const input = useRef<HTMLInputElement>(null);
  const watchdog = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(watchdog.current), []);
  if (!personas) return null;

  const busy = attempt.status === "signingIn";
  const fail = (message: string) => { clearTimeout(watchdog.current); setAttempt({ status: "failed", message }); };

  const choose = async (persona: string) => {
    if (busy) return;
    // Read the field itself: password managers and autofill can fill it without a React change event.
    const typed = (input.current?.value ?? key).trim();
    if (typed !== key) setKey(typed);
    if (typed.length < MIN_KEY_LENGTH) {
      setAttempt({ status: "failed", message: copy.keyTooShort(MIN_KEY_LENGTH) });
      input.current?.focus();
      return;
    }
    setAttempt({ status: "signingIn", persona });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([signIn("developer", { persona, key: typed }), new Promise<typeof TIMED_OUT>(resolve => { timer = setTimeout(() => resolve(TIMED_OUT), SIGN_IN_TIMEOUT_MS); })]);
      if (result === TIMED_OUT) return fail(copy.slow);
      if (!result.signingIn) return fail(copy.rejected);
      saveKey(typed);
      // Success unmounts this panel once the app loads the account. If that never happens, say so instead of spinning forever.
      watchdog.current = setTimeout(() => fail(copy.stuck), OPEN_APP_TIMEOUT_MS);
    } catch (cause) {
      console.error("Developer sign-in failed.", cause instanceof Error ? cause.name : "unknown");
      fail(userFacingMessage(cause, copy.failed));
    } finally {
      clearTimeout(timer);
    }
  };

  const signingInAs = attempt.status === "signingIn" ? personas.find(persona => persona.id === attempt.persona)?.label : undefined;
  return (
    <section className="dev-panel" data-testid="developer-sign-in-panel" aria-labelledby="dev-panel-heading" aria-busy={busy}>
      <h2 id="dev-panel-heading">{copy.heading}</h2>
      <p>{copy.note}</p>
      <label htmlFor="dev-panel-key">{copy.keyLabel}</label>
      <input ref={input} id="dev-panel-key" type="password" autoComplete="off" value={key} onChange={event => { setKey(event.target.value); if (attempt.status === "failed") setAttempt({ status: "idle" }); }} disabled={busy} />
      <div className="accounts" role="group" aria-label={copy.accounts}>
        {personas.map(persona => (
          <div key={persona.id} className="account-choice">
            <button type="button" aria-describedby={`dev-panel-${persona.id}`} disabled={busy} onClick={() => void choose(persona.id)}>
              {attempt.status === "signingIn" && attempt.persona === persona.id ? copy.signingIn : persona.label}
            </button>
            <p id={`dev-panel-${persona.id}`}>{persona.description}</p>
          </div>
        ))}
      </div>
      <p className="sr" role="status">{signingInAs ? copy.signingInAs(signingInAs) : ""}</p>
      {attempt.status === "failed" ? <p className="problem" role="alert">{attempt.message}</p> : null}
    </section>
  );
}
