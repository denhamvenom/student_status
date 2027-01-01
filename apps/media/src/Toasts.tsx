import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { fixedTimeout, pausableTimeout, type PausableTimeout } from "./toastTimer";
import { pushToast } from "./toastQueue";

export type ToastTone = "ok" | "error";
/**
 * A button in the toast, such as Undo. It runs once and the toast goes away. `forMs` is for a button that stops working then: the toast leaves at that
 * time, held or not. `title` and `shortcut` name a key that presses it, which the screen listens for and hands to `runAction`.
 */
export type ToastAction = { label: string; run: () => void; forMs?: number; title?: string; shortcut?: string };
type Toast = { id: number; text: string; tone: ToastTone; action?: ToastAction };

const SHOW_MS = 4000;
const ACTION_MS = 8000;
const ERROR_MS = 7000;

/**
 * Short messages at the bottom right (DESIGN.md section 8, "Toasts"). The screen renders `region` once and calls `show`.
 * One live region announces each message. A toast with an action stays longer, so there is time to use it, and
 * none goes away while the pointer is on it or focus is in it. Timers are cleared when the screen closes.
 */
export function useToasts(): { show: (text: string, tone?: ToastTone, action?: ToastAction) => void; runAction: () => void; region: ReactNode } {
  const [items, setItems] = useState<Toast[]>([]);
  const next = useRef(0);
  const timers = useRef(new Map<number, PausableTimeout>());
  // The ids on screen, oldest first: the same list as `items`, kept here so a new toast can tell which ones it pushes out.
  const shown = useRef<number[]>([]);
  // The buttons of the toasts on screen.
  const actions = useRef(new Map<number, ToastAction>());

  useEffect(() => {
    const active = timers.current;
    return () => { active.forEach(timer => timer.cancel()); active.clear(); };
  }, []);

  const dismiss = useCallback((id: number) => {
    timers.current.get(id)?.cancel();
    timers.current.delete(id);
    actions.current.delete(id);
    shown.current = shown.current.filter(other => other !== id);
    setItems(current => current.filter(item => item.id !== id));
  }, []);

  /** Presses the button of the newest toast that has one. */
  const runAction = useCallback(() => {
    const id = [...shown.current].reverse().find(other => actions.current.has(other));
    const action = id === undefined ? undefined : actions.current.get(id);
    if (id === undefined || !action) return;
    dismiss(id);
    action.run();
  }, [dismiss]);

  const show = useCallback((text: string, tone: ToastTone = "ok", action?: ToastAction) => {
    const id = next.current++;
    const { ids, dropped } = pushToast(shown.current, id);
    // A toast pushed out is gone for good, so its timer is cancelled and removed with it.
    for (const gone of dropped) { timers.current.get(gone)?.cancel(); timers.current.delete(gone); actions.current.delete(gone); }
    shown.current = ids;
    if (action) actions.current.set(id, action);
    setItems(current => [...current.filter(item => !dropped.includes(item.id)), { id, text, tone, ...(action ? { action } : {}) }]);
    const done = () => dismiss(id);
    timers.current.set(id, action?.forMs !== undefined ? fixedTimeout(action.forMs, done) : pausableTimeout(action ? ACTION_MS : tone === "error" ? ERROR_MS : SHOW_MS, done));
  }, [dismiss]);

  const region = (
    <div className="toasts" role="status" aria-live="polite" aria-atomic="false">
      {items.map(({ id, text, tone, action }) => (
        <div
          key={id} className={`toast ${tone}`}
          onPointerEnter={() => timers.current.get(id)?.hold("pointer", true)} onPointerLeave={() => timers.current.get(id)?.hold("pointer", false)}
          onFocus={() => timers.current.get(id)?.hold("focus", true)} onBlur={() => timers.current.get(id)?.hold("focus", false)}
        >
          <span>{text}</span>
          {action ? <button type="button" title={action.title} aria-keyshortcuts={action.shortcut} onClick={() => { dismiss(id); action.run(); }}>{action.label}</button> : null}
        </div>
      ))}
    </div>
  );
  return { show, runAction, region };
}
