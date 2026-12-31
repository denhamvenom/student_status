import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionArgs } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import type { StaffRole } from "../access";
import { notificationChoices as copy } from "../copy";
import { ScreenBoundary } from "../ScreenBoundary";
import { RowsSkeleton } from "../Skeleton";

type Preference = FunctionArgs<typeof api.media.notifications.setPreference>["preference"];

/** Who is offered each choice: only a Reviewer or an Admin gets posts to review. */
const CHOICES: ReadonlyArray<{ preference: Preference; roles: readonly StaffRole[] }> = [
  { preference: "review", roles: ["reviewer", "admin"] },
  { preference: "decisions", roles: ["editor", "reviewer", "admin"] },
  { preference: "failed", roles: ["editor", "reviewer", "admin"] },
];

function Choices({ role }: { role: StaffRole }) {
  const chosen = useQuery(api.media.notifications.preferences);
  // The switch moves at once. If saving fails, Convex takes the change back by itself.
  const save = useMutation(api.media.notifications.setPreference).withOptimisticUpdate((store, { preference, on }) => {
    const current = store.getQuery(api.media.notifications.preferences, {});
    if (current) store.setQuery(api.media.notifications.preferences, {}, { ...current, [preference]: on });
  });
  const [failed, setFailed] = useState(false);

  if (chosen === undefined) return <RowsSkeleton rows={3} />;
  const change = (preference: Preference, on: boolean) => {
    setFailed(false);
    save({ preference, on }).catch(() => setFailed(true));
  };
  return (
    <>
      <ul className="choices-list">
        {CHOICES.filter(choice => choice.roles.includes(role)).map(({ preference }) => (
          <li key={preference}>
            <label className="choice">
              <span>{copy[preference]}</span>
              <input type="checkbox" role="switch" className="switch" checked={chosen[preference]} onChange={event => change(preference, event.target.checked)} />
            </label>
          </li>
        ))}
      </ul>
      {failed ? <p className="form-error" role="alert">{copy.saveFailed}</p> : null}
    </>
  );
}

/** Settings: which notifications the bell gets. */
export function NotificationChoices({ role }: { role: StaffRole }) {
  return (
    <section className="choices">
      <h2>{copy.heading}</h2>
      <p className="muted">{copy.note}</p>
      <ScreenBoundary message={copy.loadFailed}><Choices role={role} /></ScreenBoundary>
    </section>
  );
}
