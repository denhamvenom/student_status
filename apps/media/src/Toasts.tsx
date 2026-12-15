import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

export type ToastTone = "ok" | "error";
/** A button in the toast, such as Undo. It runs once and the toast goes away. */
export type ToastAction = { label: string; run: () => void };
type Toast = { id: number; text: string; tone: ToastTone; action?: ToastAction };

const SHOW_MS = 4000;
const ACTION_MS = 8000;
const ERROR_MS = 7000;

/**
 * Short messages at the top right (DESIGN.md section 8, "Toasts"). The screen renders `region` once and calls `show`.
 * One live region announces each message. A toast with an action stays longer, so there is time to use it.
 * Timers are cleared when the screen closes.
 */
export function useToasts(): { show: (text: string, tone?: ToastTone, action?: ToastAction) => void; region: ReactNode } {
  const [items, setItems] = useState<Toast[]>([]);
  const next = useRef(0);
  const timers = useRef(new Map<number, number>());

  useEffect(() => {
    const active = timers.current;
    return () => { active.forEach(timer => window.clearTimeout(timer)); active.clear(); };
  }, []);

  const dismiss = useCallback((id: number) => {
    const timer = timers.current.get(id);
    if (timer !== undefined) window.clearTimeout(timer);
    timers.current.delete(id);
    setItems(current => current.filter(item => item.id !== id));
  }, []);

  const show = useCallback((text: string, tone: ToastTone = "ok", action?: ToastAction) => {
    const id = next.current++;
    setItems(current => [...current.slice(-2), { id, text, tone, ...(action ? { action } : {}) }]);
    timers.current.set(id, window.setTimeout(() => dismiss(id), action ? ACTION_MS : tone === "error" ? ERROR_MS : SHOW_MS));
  }, [dismiss]);

  const region = (
    <div className="toasts" role="status" aria-live="polite" aria-atomic="false">
      {items.map(({ id, text, tone, action }) => (
        <div key={id} className={`toast ${tone}`}>
          <span>{text}</span>
          {action ? <button type="button" onClick={() => { dismiss(id); action.run(); }}>{action.label}</button> : null}
        </div>
      ))}
    </div>
  );
  return { show, region };
}
