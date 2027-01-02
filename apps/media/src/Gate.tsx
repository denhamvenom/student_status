import { useConvexAuth, useQueries } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useLayoutEffect, useState } from "react";
import { api } from "../../../convex/_generated/api";
import { assertNever } from "./access";
import { accessState } from "./accessRefusal";
import { Connecting } from "./Connecting";
import { LoadFailure } from "./LoadFailure";
import { Loading } from "./Loading";
import { NoAccess } from "./NoAccess";
import { inboxOf, refuseInbox } from "./share/inboxOwner";
import { Shell } from "./Shell";
import { SignIn } from "./SignIn";
import { sawSignIn, sawUser, stopAll } from "./upload/liveUploads";

// One fixed request, so the hook keeps the same live subscription across renders.
const ACCESS_QUERY = { me: { query: api.media.access.me, args: {} } };

function SignedIn() {
  // useQueries returns an error as a value instead of throwing it, so the subscription stays live:
  // a grant that is restored (or removed) changes the screen at once, with no reload.
  const answer = useQueries(ACCESS_QUERY).me;
  const state = accessState(answer);
  const userId = state.status === "ready" ? (answer as FunctionReturnType<typeof api.media.access.me>).userId : null;
  const refused = state.status === "noAccess";
  // The screens wait until the uploads know who this is: anything of someone else's is gone before they show.
  const [seen, setSeen] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (refused) stopAll(null);
    if (userId === null || userId === seen) return;
    sawUser(userId);
    setSeen(userId);
  }, [userId, seen, refused]);
  // After the above has said who this is. The app never waits for the shared files; where they are shown, that waits for this.
  useLayoutEffect(() => {
    if (refused) refuseInbox();
    else if (userId !== null) inboxOf(userId).catch(() => undefined); // asked again, and said, where they are shown
  }, [userId, refused]);
  switch (state.status) {
    case "checking": return <Connecting />;
    case "noAccess": return <NoAccess />;
    case "failed": return <LoadFailure error={answer} />;
    case "ready": return userId === seen ? <Shell member={state.member} /> : <Loading />;
    default: return assertNever(state);
  }
}

export function Gate() {
  const { isLoading, isAuthenticated } = useConvexAuth();
  useLayoutEffect(() => { sawSignIn(isLoading, isAuthenticated); }, [isLoading, isAuthenticated]);
  if (isLoading) return <Connecting />;
  if (!isAuthenticated) return <SignIn />;
  return <SignedIn />;
}
