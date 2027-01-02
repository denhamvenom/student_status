import { createMemoryRouter, type NavigateFunction } from "react-router";
import { describe, expect, it } from "vitest";
import type { Id } from "../../../../convex/_generated/dataModel";
import { stopAll } from "../upload/liveUploads";
import { openCompose, openComposeFromPhone, takeHanded, takeIncoming } from "./incoming";
import { openSentPost, takeSentPost } from "./sentPost";

function app() {
  const router = createMemoryRouter(["/media", "/compose", "/mine"].map(path => ({ path, element: null })), { initialEntries: ["/media"] });
  const navigate = ((to: string, options?: object) => router.navigate(to, options)) as NavigateFunction;
  return { router, navigate, at: () => router.state.location };
}

const files = [{ driveFileId: "d1", name: "Kickoff.jpg", kind: "image" as const }];
const postId = "post1" as Id<"posts">;

describe("what one screen hands to another", () => {
  it("reaches New post once: not again after a reload, or after Back", async () => {
    const { router, navigate, at } = app();
    openCompose(navigate, { driveFiles: files }, postId);
    expect(`${at().pathname}${at().search}`).toBe("/compose?post=post1");
    expect(takeIncoming(at(), navigate)).toEqual({ driveFiles: files });
    // The same entry, read as a reload reads it: the address is kept, the files are not.
    expect(`${at().pathname}${at().search}`).toBe("/compose?post=post1");
    expect(takeIncoming(at(), navigate)).toBeNull();
    await router.navigate("/media");
    await router.navigate(-1);
    expect(at().pathname).toBe("/compose");
    expect(takeIncoming(at(), navigate)).toBeNull();
  });

  it("drops files from a phone that still wait when the person leaves", () => {
    const { navigate, at } = app();
    openComposeFromPhone(navigate, [new File(["x"], "a.jpg", { type: "image/jpeg" })]);
    const key = takeIncoming(at(), navigate)!.phone!;
    stopAll(null);
    expect(takeHanded(key)).toEqual([]);
  });

  it("shows the sent post in My posts once, and Back does not return to where it was written", async () => {
    const { router, navigate, at } = app();
    await router.navigate("/compose");
    openSentPost(navigate, postId);
    expect(takeSentPost(at(), navigate)).toBe(postId);
    expect(takeSentPost(at(), navigate)).toBeNull();
    await router.navigate(-1);
    expect(at().pathname).toBe("/media");
  });
});
