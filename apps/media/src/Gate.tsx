import { useConvexAuth, useQueries } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { assertNever } from "./access";
import { accessState } from "./accessRefusal";
import { LoadFailure } from "./LoadFailure";
import { Loading } from "./Loading";
import { NoAccess } from "./NoAccess";
import { Shell } from "./Shell";
import { SignIn } from "./SignIn";

// One fixed request, so the hook keeps the same live subscription across renders.
const ACCESS_QUERY = { me: { query: api.media.access.me, args: {} } };

function SignedIn() {
  // useQueries returns an error as a value instead of throwing it, so the subscription stays live:
  // a grant that is restored (or removed) changes the screen at once, with no reload.
  const answer = useQueries(ACCESS_QUERY).me;
  const state = accessState(answer);
  switch (state.status) {
    case "checking": return <Loading />;
    case "noAccess": return <NoAccess />;
    case "failed": return <LoadFailure error={answer} />;
    case "ready": return <Shell member={state.member} />;
    default: return assertNever(state);
  }
}

export function Gate() {
  const { isLoading, isAuthenticated } = useConvexAuth();
  if (isLoading) return <Loading />;
  if (!isAuthenticated) return <SignIn />;
  return <SignedIn />;
}
