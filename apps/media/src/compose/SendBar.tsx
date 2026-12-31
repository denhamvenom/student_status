import { Check, Circle, CloudOff, Send } from "lucide-react";
import { compose as copy } from "./copy";
import type { Block } from "./checks";
import type { SaveView } from "./saving";

// The bar with the one gold action: how saving goes on the left, the first thing still to fix beside the button.

function SaveStatus({ save, sent, onTryAgain, onLoadAgain }: { save: SaveView; sent: boolean; onTryAgain: () => void; onLoadAgain: () => void }) {
  switch (save.status) {
    case "nothing": case "sent": case "removed": case "removing": return null;
    case "unchanged": return <span className="np-save">{copy.unchanged}</span>;
    case "saved": return sent ? null : <span className="np-save"><Check aria-hidden="true" strokeWidth={2} />{copy.save.saved}</span>;
    case "unsaved": return <span className="np-save"><Circle aria-hidden="true" strokeWidth={2} />{sent ? copy.save.notSent : copy.save.unsaved}</span>;
    case "saving": return <span className="np-save">{copy.save.saving}</span>;
    case "sending": return <span className="np-save">{copy.sending}</span>;
    case "offline": return <span className="np-save"><CloudOff aria-hidden="true" strokeWidth={2} />{sent ? copy.save.sentOffline : copy.save.offline}</span>;
    case "failed": return <><span className="form-error">{save.message}</span>{save.during !== "save" ? null : <button type="button" className="btn sm" onClick={onTryAgain}>{copy.save.tryAgain}</button>}</>;
    case "conflict": return <><span className="form-error">{copy.save.conflict}</span><button type="button" className="btn sm" onClick={onLoadAgain}>{copy.save.loadAgain}</button></>;
    default: { const unreachable: never = save; throw new Error(`Unknown state: ${String(unreachable)}`); }
  }
}

type Props = { save: SaveView; sent: boolean; block: Block | null; adding: boolean; sending: boolean; onSend: () => void; onFix: () => void; onTryAgain: () => void; onLoadAgain: () => void };

export function SendBar({ save, sent, block, adding, sending, onSend, onFix, onTryAgain, onLoadAgain }: Props) {
  // While a file is still being added, "Saved" beside a grey button reads as ready. What went wrong is still said.
  const quiet = adding && (save.status === "saved" || save.status === "unsaved" || save.status === "saving" || save.status === "unchanged");
  const problem = save.status === "failed" || save.status === "conflict" || save.status === "offline";
  const off = sending || block !== null || save.status === "conflict" || save.status === "offline";
  const why = sending ? undefined : block ? "np-why" : off ? "np-save-line" : undefined;
  return (
    <div className="np-bar">
      {/* A sentence gets its own line; one or two words sit beside the button. */}
      <div id="np-save-line" className={problem ? "np-bar-save np-bar-problem" : "np-bar-save"} role="status">{quiet ? null : <SaveStatus save={save} sent={sent} onTryAgain={onTryAgain} onLoadAgain={onLoadAgain} />}</div>
      <div className="np-bar-send">
        {block && !sending ? <span id="np-why" className="np-why">{block.words}</span> : null}
        <button type="button" className="btn primary" aria-disabled={off} aria-describedby={why} onClick={() => { if (sending) return; if (block) onFix(); else if (!off) onSend(); }}>
          <Send aria-hidden="true" strokeWidth={1.75} />{sending ? copy.sending : sent ? copy.sendAgain : copy.send}
        </button>
      </div>
    </div>
  );
}
