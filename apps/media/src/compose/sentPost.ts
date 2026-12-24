import { useEffect, useState } from "react";
import { useLocation, useNavigate, type Location, type NavigateFunction } from "react-router";
import type { Id } from "../../../../convex/_generated/dataModel";
import { takeState } from "./incoming";

// After Send, New post goes to My posts, which shows the post that was sent and says that it was.

/** For New post, once a post is sent. Back does not return to the screen it was written on. */
export function openSentPost(navigate: NavigateFunction, postId: Id<"posts">): void {
  void navigate("/mine", { replace: true, state: { sentPost: postId } });
}

export const takeSentPost = (entry: Pick<Location, "pathname" | "search" | "hash" | "state">, navigate: NavigateFunction) =>
  takeState<Id<"posts">>(entry, navigate, "sentPost");

/** For My posts: the post that was just sent, once. A reload or Back does not show it again. */
export function useSentPost(): Id<"posts"> | null {
  const location = useLocation();
  const navigate = useNavigate();
  const [sent, setSent] = useState<Id<"posts"> | null>(null);
  useEffect(() => {
    const taken = takeSentPost(location, navigate);
    if (taken) setSent(taken);
  }, [location, navigate]);
  return sent;
}
