import { useEffect, useImperativeHandle, useLayoutEffect, useRef, type Ref } from "react";
import { Plus } from "lucide-react";
import { CAPTION_FIELDS, fieldToken, isCaptionField, splitCaption, type CaptionField } from "../../../convex/lib/mediaFields";
import { fieldNames, templates } from "./copy";

// A text box whose fields show as chips with plain names ("Event name"), never as raw placeholder text (DESIGN.md section 5, "Chip field").
// The value it reports is the stored text, with each field written the way convex/lib/mediaFields.ts reads it.
// The box is built with DOM calls, never from HTML text: eslint bans innerHTML for Venom Media.

export type ChipFieldHandle = { insert: (field: CaptionField) => void };

function chipElement(field: CaptionField): HTMLSpanElement {
  const chip = document.createElement("span");
  chip.className = "tokchip";
  chip.contentEditable = "false";
  chip.dataset.field = field;
  chip.textContent = fieldNames[field];
  return chip;
}

function fill(box: HTMLElement, value: string) {
  const nodes = splitCaption(value).flatMap((part): Node[] => {
    if (part.kind === "field") return [chipElement(part.field)];
    return part.text.split("\n").flatMap((line, index) => (index === 0 ? [document.createTextNode(line)] : [document.createElement("br"), document.createTextNode(line)]));
  });
  box.replaceChildren(...nodes);
}

/** Reads the box back into stored text: chips become fields, line breaks become new lines. */
function readValue(node: Node): string {
  let text = "";
  node.childNodes.forEach((child, index) => {
    if (child.nodeType === Node.TEXT_NODE) text += (child.nodeValue ?? "").replace(/\u00a0/g, " ");
    else if (child instanceof HTMLElement) {
      const field = child.dataset.field;
      if (field && isCaptionField(field)) text += fieldToken(field);
      else if (child.nodeName === "BR") text += "\n";
      else text += (index > 0 && /^(DIV|P)$/.test(child.nodeName) ? "\n" : "") + readValue(child);
    }
  });
  return text;
}

type Props = { id: string; labelId: string; initial: string; placeholder: string; onChange: (text: string) => void; ref?: Ref<ChipFieldHandle> };

/** Starts from `initial` and then belongs to the person typing: it is not re-rendered from props, so the caret stays where it is. */
export function ChipField({ id, labelId, initial, placeholder, onChange, ref }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const caret = useRef<Range | null>(null);
  const report = useRef(onChange);
  useEffect(() => { report.current = onChange; });

  // Filled once, when the box appears. Typing must never rebuild it, or the caret would jump back to the start.
  const start = useRef(initial);
  useLayoutEffect(() => { if (box.current) fill(box.current, start.current); }, []);

  // Remember the caret while it is inside the box, so Insert field can drop a chip where the person was typing.
  useEffect(() => {
    const remember = () => {
      const selection = window.getSelection();
      if (selection && selection.rangeCount > 0 && box.current?.contains(selection.anchorNode)) caret.current = selection.getRangeAt(0).cloneRange();
    };
    document.addEventListener("selectionchange", remember);
    return () => document.removeEventListener("selectionchange", remember);
  }, []);

  useImperativeHandle(ref, () => ({
    insert(field) {
      const element = box.current;
      if (!element) return;
      const chip = chipElement(field);
      let range = caret.current && element.contains(caret.current.startContainer) ? caret.current : null;
      if (!range) { range = document.createRange(); range.selectNodeContents(element); range.collapse(false); }
      range.deleteContents();
      range.insertNode(chip);
      const before = chip.previousSibling;
      if (before && (before.nodeType !== Node.TEXT_NODE || /\S$/.test(before.nodeValue ?? ""))) chip.before(" ");
      element.focus();
      const after = document.createRange();
      after.setStartAfter(chip);
      after.collapse(true);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(after);
      report.current(readValue(element));
    },
  }), []);

  return (
    <div
      ref={box} id={id} className="inp tokfield" role="textbox" aria-multiline="true" aria-labelledby={labelId} contentEditable suppressContentEditableWarning tabIndex={0} data-placeholder={placeholder}
      onInput={event => report.current(readValue(event.currentTarget))}
      onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); document.execCommand("insertLineBreak"); } }}
      onPaste={event => { event.preventDefault(); document.execCommand("insertText", false, event.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n")); }}
    />
  );
}

/** The Insert field menu: a button that opens the list of fields. Picking one adds its chip to the box. */
/** `target` is the name of the text box it adds to, so each menu has its own name for a screen reader. */
export function InsertField({ target, onPick }: { target: string; onPick: (field: CaptionField) => void }) {
  const menu = useRef<HTMLDetailsElement>(null);
  // Close on a click outside or Escape, as a menu should.
  useEffect(() => {
    const away = (event: Event) => { if (menu.current?.open && event.target instanceof Node && !menu.current.contains(event.target)) menu.current.open = false; };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape" && menu.current?.open) { menu.current.open = false; menu.current.querySelector("summary")?.focus(); event.stopPropagation(); } };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", escape, true);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", escape, true); };
  }, []);
  return (
    <details ref={menu} className="insfield">
      <summary className="btn sm" aria-label={templates.insertFieldIn(target)}><Plus aria-hidden="true" strokeWidth={1.75} />{templates.insertField}</summary>
      <div className="ins-menu card" role="group" aria-label={templates.insertFieldIn(target)}>
        {CAPTION_FIELDS.map(field => (
          <button key={field} type="button" onClick={() => { onPick(field); if (menu.current) menu.current.open = false; }}>{fieldNames[field]}</button>
        ))}
      </div>
    </details>
  );
}
