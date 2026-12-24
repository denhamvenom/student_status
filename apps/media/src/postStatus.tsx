import type { Doc } from "../../../convex/_generated/dataModel";
import { postStatus } from "./copy";

/** A post's status: its shape and its name, never color alone (DESIGN.md section 3.1). Every list of posts uses this. */
export function StatusMark({ status }: { status: Doc<"posts">["status"] }) {
  return (
    <span className={`status st-${status}`}>
      <span className="status-shape" aria-hidden="true" />
      {postStatus[status]}
    </span>
  );
}
