import { useState } from "react";
import { useAction, useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { dotOf, helpFor } from "../accounts";
import { accounts as copy } from "../copy";
import { messageFor } from "../errors";
import { agoInWords } from "../mediaLibrary";
import { useOffline } from "../review/hooks";
import { ScreenBoundary } from "../ScreenBoundary";
import { RowsSkeleton } from "../Skeleton";
import { useNow } from "../useNow";

type Check = { status: "idle" } | { status: "checking" } | { status: "finished" } | { status: "failed"; message: string };

/** "Check now". The result itself arrives in the list above, which updates by itself. */
function CheckNow() {
  const recheck = useAction(api.media.metaAccounts.recheck);
  const offline = useOffline();
  const [check, setCheck] = useState<Check>({ status: "idle" });
  const busy = check.status === "checking";
  const start = () => {
    if (busy || offline) return;
    setCheck({ status: "checking" });
    recheck({}).then(() => setCheck({ status: "finished" }), (error: unknown) => setCheck({ status: "failed", message: messageFor(error, copy.unconfirmed) }));
  };
  return (
    <div className="accounts-check">
      {offline ? <p className="muted accounts-note" role="status">{copy.offline}</p> : null}
      {check.status === "failed" ? <p className="form-error" role="alert">{check.message}</p> : null}
      <button type="button" className="btn" aria-disabled={busy || offline} onClick={start}>{busy ? copy.checking : copy.check}</button>
      {/* One line that is always there, so that both are announced. While checking, the button already shows it. */}
      <p className={busy ? "sr" : "muted accounts-note"} role="status">{busy ? copy.checking : check.status === "finished" ? copy.done : ""}</p>
    </div>
  );
}

function AccountList() {
  const answer = useQuery(api.media.metaAccounts.status);
  const now = useNow();
  if (answer === undefined) return <RowsSkeleton rows={2} />;
  // Only an Admin is told whether publishing is on, so this also says who gets the advice and the button. The server refuses everyone else anyway.
  const admin = answer.publishingOn !== null;
  return (
    <>
      <ul className="accounts-list">
        {answer.accounts.map(account => {
          const help = admin ? helpFor(account) : account.state === "attention" ? copy.tellCoach : null;
          // A check that did not go through only tried.
          const when = account.state === "check_failed" ? copy.lastTried : copy.checked;
          const name = account.handle ? `@${account.handle}` : account.name;
          return (
            <li key={account.platform}>
              <span className="accounts-top">
                <strong>{copy.platforms[account.platform]}</strong>
                <span className={`conn ${dotOf(account.state)}`}>{copy.states[account.state]}</span>
              </span>
              {name ? <span>{name}</span> : null}
              {account.checkedAt === null ? null : <span className="muted accounts-note">{when(agoInWords(account.checkedAt, now))}</span>}
              {help ? <span className="accounts-note">{help}</span> : null}
            </li>
          );
        })}
      </ul>
      {answer.publishingOn === false ? <p className="muted accounts-note">{copy.publishingOff}</p> : null}
      {/* Nothing to check while neither account is set up. */}
      {admin && answer.accounts.some(account => account.state !== "not_set_up") ? <CheckNow /> : null}
    </>
  );
}

/** The team's Facebook Page and Instagram account. How much of it a person sees is the server's choice: an Editor gets the state only. */
export function Accounts() {
  return (
    <section className="accounts" aria-labelledby="accounts-heading">
      <h2 id="accounts-heading">{copy.heading}</h2>
      <ScreenBoundary message={copy.loadFailed}><AccountList /></ScreenBoundary>
    </section>
  );
}
