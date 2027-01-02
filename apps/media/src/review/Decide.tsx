import { review as copy } from "../copy";
import { StatusMark } from "../postStatus";
import { canApprove, whenWords, type ReviewDetail, type Target } from "./logic";
import { DecisionButtons } from "./parts";

// What can be done with the open post. It follows the post's status, so a decision made elsewhere takes the buttons away.

export const targetOf = ({ id, revision, title, authorName, mine }: Target): Target => ({ id, revision, title, authorName, mine });

type Props = {
  detail: ReviewDetail; now: number; busy: boolean;
  /** Phones: the three decisions sit in a bar above the tab bar. */
  dock?: boolean;
  onApprove: () => void; onChanges: () => void; onReject: () => void;
};

export function Decide({ detail, now, busy, dock, onApprove, onChanges, onReject }: Props) {
  const waiting = detail.status === "pending";
  const latest = detail.decisions.at(0);
  return (
    <>
      <div role="status">
        {waiting ? null : (
          <p className="rv-decided">
            <StatusMark status={detail.status} decision={latest?.decision === "rejected" ? "rejected" : undefined} />
            {latest ? <span>{copy.decidedBy(copy.decisions[latest.decision], latest.byName, whenWords(latest.at, now))}</span> : null}
          </p>
        )}
      </div>
      {waiting && detail.mine ? <p>{detail.maySelfApprove ? copy.ownPostOrApprove : copy.ownPost}</p> : null}
      {waiting && canApprove(detail) ? (
        <div className={dock ? "rv-acts rv-bar" : "rv-acts"}>
          <DecisionButtons busy={busy} gold onApprove={onApprove} {...(detail.mine ? {} : { onChanges, onReject })} />
        </div>
      ) : null}
    </>
  );
}
