import { useEffect } from "react";
import { useRouteError } from "react-router";
import { useAuthActions } from "@convex-dev/auth/react";
import { Logo } from "./components";
import { brand, failures } from "./copy";
import { useBrandBar } from "./theme";

/** Name and message only, with any address reduced to a placeholder, so a log line never carries a token or a query string. */
function describe(error: unknown): string {
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return text.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "<address>").slice(0, 300);
}

function useReportedError(error: unknown) {
  useEffect(() => { console.error("Venom Media could not load a screen.", describe(error)); }, [error]);
}

const reload = () => window.location.reload();

/**
 * The whole-page screen for anything unexpected: a failed access check, a failed download, a bug. It is on the sign-in surface,
 * with Try again as the one gold action and a plain Sign out, so a repeating error never traps the person.
 * `error` is passed by the gate; for a router error it comes from the route.
 */
export function LoadFailure({ error }: { error?: unknown }) {
  const { signOut } = useAuthActions();
  const routeError = useRouteError();
  useReportedError(error ?? routeError);
  useBrandBar();
  useEffect(() => { document.title = brand.name; }, []);
  return (
    <div className="signin">
      <div className="signin-backdrop" aria-hidden="true">8044</div>
      <main className="signin-main">
        <Logo className="signin-logo" />
        <h1 className="sr">{brand.name}</h1>
        <p className="lede lede-alone" role="alert">{failures.load}</p>
        <div className="actions">
          <button type="button" className="gbtn" onClick={reload}>{failures.tryAgain}</button>
          <button type="button" className="ghostbtn" onClick={() => { void signOut(); }}>{failures.signOut}</button>
        </div>
      </main>
    </div>
  );
}

/** The same message inside the shell, so one failing screen leaves the nav and top bar in place. */
export function RouteFailure() {
  useReportedError(useRouteError());
  return (
    <div className="empty">
      <p role="alert">{failures.screen}</p>
      <button type="button" className="btn" onClick={reload}>{failures.tryAgain}</button>
    </div>
  );
}
