// The review shortcuts (DESIGN.md section 5): J next, K previous, A approve, R request changes, ? the list of them.

export type KeyCommand = "next" | "previous" | "approve" | "changes" | "help";

type Press = { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean; repeat: boolean; defaultPrevented: boolean };

/** Off while typing, while a dialog is open, with a modifier held, and for a key that is being held down. ? needs Shift on many keyboards. */
export function keyCommand(press: Press, where: { typing: boolean; dialogOpen: boolean }): KeyCommand | null {
  if (where.typing || where.dialogOpen || press.defaultPrevented || press.repeat || press.ctrlKey || press.metaKey || press.altKey) return null;
  if (press.key === "?") return "help";
  if (press.shiftKey) return null;
  switch (press.key.toLowerCase()) {
    case "j": return "next";
    case "k": return "previous";
    case "a": return "approve";
    case "r": return "changes";
    default: return null;
  }
}

/** A field that takes letters. A checkbox or a button does not. */
export function takesTyping(element: { tagName: string; type?: string; isContentEditable?: boolean } | null): boolean {
  if (!element) return false;
  if (element.isContentEditable || element.tagName === "TEXTAREA" || element.tagName === "SELECT") return true;
  return element.tagName === "INPUT" && !["checkbox", "radio", "button", "submit", "reset"].includes(element.type ?? "text");
}
