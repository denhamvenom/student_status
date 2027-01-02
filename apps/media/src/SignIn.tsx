import { Suspense, lazy, useEffect, useState } from "react";
import { useAuthActions } from "@convex-dev/auth/react";
import { brand, signIn as copy } from "./copy";
import { Logo } from "./components";
import { openedByShare } from "./share/inboxStore";
import { useBrandBar } from "./theme";

// The developer sign-in panel exists in development builds only. The build fails if it reaches a production bundle (devSignInGuard.ts).
const DeveloperSignIn = import.meta.env.DEV ? lazy(() => import("./DeveloperSignIn")) : null;

type Attempt = { status: "idle" } | { status: "starting" } | { status: "failed" };

export function SignIn() {
  const { signIn } = useAuthActions();
  const [attempt, setAttempt] = useState<Attempt>({ status: "idle" });
  useBrandBar();
  useEffect(() => { document.title = copy.documentTitle; }, []);

  const start = () => {
    if (attempt.status === "starting") return;
    setAttempt({ status: "starting" });
    // The return address is exactly this origin's entry page: no ?next= and no return path (IMPLEMENTATION.md section 3.4).
    signIn("google", { redirectTo: `${window.location.origin}/` }).catch((error: unknown) => {
      console.error("Google sign-in did not start.", error);
      setAttempt({ status: "failed" });
    });
  };

  return (
    <div className="signin">
      <div className="signin-backdrop" aria-hidden="true">8044</div>
      <main className="signin-main">
        <Logo className="signin-logo" />
        <h1>{brand.name}</h1>
        {openedByShare() ? <p className="lede">{copy.sharedFiles}</p> : null}
        <button type="button" className="gbtn" aria-disabled={attempt.status === "starting"} onClick={start}>
          <span className="google-g" aria-hidden="true">G</span> {copy.button}
        </button>
        <p className="sr" role="status">{attempt.status === "starting" ? copy.starting : ""}</p>
        {attempt.status === "failed" ? <p className="error" role="alert">{copy.failed}</p> : null}
        {DeveloperSignIn ? <Suspense fallback={null}><DeveloperSignIn /></Suspense> : null}
      </main>
    </div>
  );
}
