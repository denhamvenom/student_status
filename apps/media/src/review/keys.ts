import { create } from "zustand";

// The review shortcuts (DESIGN.md section 5): J next, K previous, A approve, R request changes, Z undo, ? the list of them.

// Single-key shortcuts can be turned off (WCAG 2.1.4), on the "Keyboard shortcuts" sheet. The choice is kept on this device; on until turned off.
const KEY = "venom-media:shortcuts";

function storedOn(): boolean {
  try {
    return window.localStorage.getItem(KEY) !== "off";
  } catch {
    return true;
  }
}

export const useShortcutSetting = create<{ on: boolean; setOn: (on: boolean) => void }>(set => ({
  on: storedOn(),
  setOn: on => {
    try { window.localStorage.setItem(KEY, on ? "on" : "off"); } catch (error) { console.warn("Shortcut choice could not be saved on this device.", error); }
    set({ on });
  },
}));

export type KeyCommand = "next" | "previous" | "approve" | "changes" | "undo" | "help";

type Press = { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean; repeat: boolean; defaultPrevented: boolean };

/** Off when turned off, while typing, while a dialog is open, with a modifier held, and for a key that is being held down. ? needs Shift on many keyboards. */
export function keyCommand(press: Press, where: { typing: boolean; dialogOpen: boolean; off?: boolean }): KeyCommand | null {
  if (where.off || where.typing || where.dialogOpen || press.defaultPrevented || press.repeat || press.ctrlKey || press.metaKey || press.altKey) return null;
  if (press.key === "?") return "help";
  if (press.shiftKey) return null;
  switch (press.key.toLowerCase()) {
    case "j": return "next";
    case "k": return "previous";
    case "a": return "approve";
    case "r": return "changes";
    case "z": return "undo";
    default: return null;
  }
}

/** A field that takes letters. A checkbox or a button does not. */
export function takesTyping(element: { tagName: string; type?: string; isContentEditable?: boolean } | null): boolean {
  if (!element) return false;
  if (element.isContentEditable || element.tagName === "TEXTAREA" || element.tagName === "SELECT") return true;
  return element.tagName === "INPUT" && !["checkbox", "radio", "button", "submit", "reset"].includes(element.type ?? "text");
}
