import { review as copy } from "../copy";
import { StatusMark } from "../postStatus";
import { whenWords, type ReviewDetail, type Target } from "./logic";
import { DecisionButtons } from "./parts";

// What can be done with the open post. It follows the post's status, so a decision made elsewhere takes the buttons away.

export const targetOf = ({ id, revision, title, authorName }: Target): Target => ({ id, revision, title, authorName });

type Props = {
  detail: ReviewDetail; now: number; busy: boolean;
  /** Admin only: a Coach may approve their own post, and only the server knows who is a Coach. */
  mayBeCoach: boolean;
  /** Phones: the three decisions sit in a bar above the tab bar. */
  dock?: boolean;
  onApprove: () => void; onChanges: () => void; onReject: () => void; onApproveOwn: () => void;
};

export function Decide({ detail, now, busy, mayBeCoach, dock, onApprove, onChanges, onReject, onApproveOwn }: Props) {
  const waiting = detail.status === "pending";
  const latest = detail.decisions.at(0);
  return (
    <>
      <div role="status">
        {waiting ? null : (
          <p className="rv-decided">
            <StatusMark status={detail.status} />
            {latest ? <span>{copy.decidedBy(copy.decisions[latest.decision], latest.byName, whenWords(latest.at, now))}</span> : null}
          </p>
        )}
      </div>
      {!waiting ? null : detail.mine ? (
        <div className="rv-own">
          <p>{copy.ownPost}</p>
          {mayBeCoach ? <button type="button" className="btn" aria-disabled={busy} onClick={() => { if (!busy) onApproveOwn(); }}>{copy.approveOwn}</button> : null}
        </div>
      ) : (
        <div className={dock ? "rv-acts rv-bar" : "rv-acts"}>
          <DecisionButtons busy={busy} gold short={dock} onApprove={onApprove} onChanges={onChanges} onReject={onReject} />
        </div>
      )}
    </>
  );
}
