import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

export type ToastTone = "ok" | "error";
type Toast = { id: number; text: string; tone: ToastTone };

const SHOW_MS = 4000;
const ERROR_MS = 7000;

/**
 * Short messages at the top right (DESIGN.md section 8, "Toasts"). The screen renders `region` once and calls `show`.
 * One live region announces each message. Timers are cleared when the screen closes.
 */
export function useToasts(): { show: (text: string, tone?: ToastTone) => void; region: ReactNode } {
  const [items, setItems] = useState<Toast[]>([]);
  const next = useRef(0);
  const timers = useRef(new Map<number, number>());

  useEffect(() => {
    const active = timers.current;
    return () => { active.forEach(timer => window.clearTimeout(timer)); active.clear(); };
  }, []);

  const show = useCallback((text: string, tone: ToastTone = "ok") => {
    const id = next.current++;
    setItems(current => [...current.slice(-2), { id, text, tone }]);
    timers.current.set(id, window.setTimeout(() => {
      timers.current.delete(id);
      setItems(current => current.filter(item => item.id !== id));
    }, tone === "error" ? ERROR_MS : SHOW_MS));
  }, []);

  const region = (
    <div className="toasts" role="status" aria-live="polite" aria-atomic="false">
      {items.map(item => <div key={item.id} className={`toast ${item.tone}`}>{item.text}</div>)}
    </div>
  );
  return { show, region };
}
