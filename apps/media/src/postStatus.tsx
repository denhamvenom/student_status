import type { Doc } from "../../../convex/_generated/dataModel";
import { feedback, postStatus } from "./copy";

/** A post's status: its shape and its name, never color alone (DESIGN.md section 3.1). Every list of posts uses this. */
export function StatusMark({ status, decision }: { status: Doc<"posts">["status"]; /** What the Reviewer decided, where its author is told. */ decision?: "changes" | "rejected" }) {
  return (
    <span className={`status st-${status}`}>
      <span className="status-shape" aria-hidden="true" />
      {status === "cancelled" && decision === "rejected" ? feedback.status : postStatus[status]}
    </span>
  );
}
