import type { MyPost } from "./myPosts";
import { feedback as copy } from "./copy";

/** What the Reviewer decided and wrote, for the author, and what to do `next`. Spans only, so it can sit inside a row that is a link. */
export function Feedback({ feedback, className, next }: { feedback: NonNullable<MyPost["feedback"]>; className: string; next?: string }) {
  return (
    <span className={`fb ${className}`}>
      <strong>{feedback.decision === "changes" ? copy.changes(feedback.byName) : copy.rejected(feedback.byName)}</strong>
      {feedback.note ? <span className="fb-note">{copy.note(feedback.note)}</span> : null}
      {next ? <span>{next}</span> : null}
    </span>
  );
}
