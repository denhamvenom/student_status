import { useEffect } from "react";
import { useAuthActions } from "@convex-dev/auth/react";
import { Logo } from "./components";
import { noAccess as copy } from "./copy";
import { useBrandBar } from "./theme";

/** Shown to a signed-in person who has no Venom Media access. Says what happened and who to ask. Same surface as sign-in. */
export function NoAccess() {
  const { signOut } = useAuthActions();
  useBrandBar();
  useEffect(() => { document.title = copy.documentTitle; }, []);
  return (
    <div className="signin">
      <div className="signin-backdrop" aria-hidden="true">8044</div>
      <main className="signin-main">
        <Logo className="signin-logo" />
        <h1>{copy.heading}</h1>
        <p className="lede">{copy.body}</p>
        <button type="button" className="ghostbtn" onClick={() => { void signOut(); }}>{copy.signOut}</button>
      </main>
    </div>
  );
}
