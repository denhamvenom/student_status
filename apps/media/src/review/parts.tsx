import { useState } from "react";
import { Check, MessageSquare, TriangleAlert, X } from "lucide-react";
import { review as copy } from "../copy";
import { Dialog } from "../Dialog";
import { useShortcutSetting } from "./keys";
import type { Flag } from "./logic";

// Pieces both review screens use: the three decisions, the flags, the offline line and the list of shortcuts.

type Actions = { onApprove: () => void; onChanges: () => void; onReject: () => void };

/** Approve, Request changes, Reject. Gold is only for the one set that is the screen's main action. `named` puts a row's title in the names a screen reader hears. */
export function DecisionButtons({ busy, gold, onApprove, onChanges, onReject, short, small, named }: Actions & { busy: boolean; gold: boolean; short?: boolean; small?: boolean; named?: string }) {
  const size = small ? "btn sm" : "btn";
  const press = (run: () => void) => () => { if (!busy) run(); };
  const keys = useShortcutSetting(setting => setting.on);
  const titled = (action: string, key: string) => (keys ? copy.withKey(action, key) : action);
  return (
    <>
      <button type="button" className={gold ? `${size} primary` : size} aria-disabled={busy} title={titled(copy.approve, "A")} aria-keyshortcuts={keys ? "A" : undefined} aria-label={named ? copy.approveNamed(named) : undefined} onClick={press(onApprove)}><Check aria-hidden="true" strokeWidth={2} /><span className="rv-label">{copy.approve}</span></button>
      <button type="button" className={size} aria-disabled={busy} title={titled(copy.requestChanges, "R")} aria-keyshortcuts={keys ? "R" : undefined} aria-label={named ? copy.changesNamed(named) : copy.requestChanges} onClick={press(onChanges)}>
        <MessageSquare aria-hidden="true" strokeWidth={1.75} />
        {short ? <><span className="rv-label rv-long">{copy.requestChanges}</span><span className="rv-short">{copy.changesShort}</span></> : <span className="rv-label">{copy.requestChanges}</span>}
      </button>
      <button type="button" className={`${size} quiet-danger`} aria-disabled={busy} title={copy.reject} aria-label={named ? copy.rejectNamed(named) : undefined} onClick={press(onReject)}><X aria-hidden="true" strokeWidth={1.75} /><span className="rv-label">{copy.reject}</span></button>
    </>
  );
}

export function Flags({ flags, heading }: { flags: readonly Flag[]; heading?: boolean }) {
  if (flags.length === 0) return null;
  return (
    <span className="rv-flags" role={heading ? "group" : undefined} aria-label={heading ? copy.flagsLabel : undefined}>
      {heading ? <strong>{copy.flagsLabel}</strong> : null}
      {flags.map(flag => <span key={flag} className="rv-flag"><TriangleAlert aria-hidden="true" strokeWidth={1.75} />{copy.flags[flag]}</span>)}
    </span>
  );
}

export function Offline({ offline }: { offline: boolean }) {
  return <div role="status">{offline ? <p className="rv-offline">{copy.offline}</p> : null}</div>;
}

export function useShortcutSheet() {
  const [open, setOpen] = useState(false);
  const { on, setOn } = useShortcutSetting();
  return {
    openSheet: () => setOpen(true),
    button: <button type="button" className="btn iconbtn rv-keys" aria-label={copy.shortcuts} title={on ? copy.withKey(copy.shortcuts, "?") : copy.shortcuts} aria-keyshortcuts={on ? "?" : undefined} onClick={() => setOpen(true)}>?</button>,
    sheet: open ? (
      <Dialog title={copy.shortcuts} onClose={() => setOpen(false)}>
        {() => (
          <>
            <label className="row"><input type="checkbox" role="switch" checked={on} onChange={event => setOn(event.target.checked)} />{copy.shortcutsSwitch}</label>
            <dl className="rv-keylist">
              {copy.shortcutRows.map(([key, what]) => <div key={key}><dt><kbd>{key}</kbd></dt><dd>{what}</dd></div>)}
            </dl>
          </>
        )}
      </Dialog>
    ) : null,
  };
}
