import { useEffect, useImperativeHandle, useLayoutEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type Ref } from "react";
import { Plus } from "lucide-react";
import { CAPTION_FIELDS, isCaptionField, isGraphicField, splitCaption, splitGraphicText, type GraphicField } from "../../../convex/lib/mediaFields";
import { fieldNames, templates } from "./copy";

// A text box whose fields show as chips with plain names ("Event name"), never as raw placeholder text (DESIGN.md section 5, "Chip field").
// The value it reports is the stored text, with each field written the way convex/lib/mediaFields.ts reads it.
// The box is built with DOM calls, never from HTML text: eslint bans innerHTML for Venom Media.

export type ChipFieldHandle = {
  insert: (field: GraphicField) => void;
  /** Puts `text` in the place of the "@…" that is being typed. */
  finishMention: (text: string) => void;
};

/** The "@te" right before the caret, in plain text. Null when there is none: an @ inside a word is an email address. */
function typedMention(box: HTMLElement | null): { node: Node; start: number; end: number; query: string } | null {
  const selection = window.getSelection();
  const node = selection?.anchorNode;
  if (!box || !selection?.isCollapsed || !node || node.nodeType !== Node.TEXT_NODE || !box.contains(node) || node.parentElement?.closest(".tokchip")) return null;
  const found = /(?:^|[^\p{L}\p{N}_])@([\w.]{0,30})$/u.exec((node.nodeValue ?? "").slice(0, selection.anchorOffset));
  return found ? { node, start: selection.anchorOffset - found[1].length - 1, end: selection.anchorOffset, query: found[1] } : null;
}

function chipElement(field: GraphicField): HTMLSpanElement {
  const chip = document.createElement("span");
  chip.className = "tokchip";
  chip.contentEditable = "false";
  chip.dataset.field = field;
  chip.textContent = fieldNames[field];
  return chip;
}

function fill(box: HTMLElement, value: string, graphic: boolean) {
  const nodes = (graphic ? splitGraphicText(value) : splitCaption(value)).flatMap((part): Node[] => {
    if (part.kind === "field") return [chipElement(part.field)];
    return part.text.split("\n").flatMap((line, index) => (index === 0 ? [document.createTextNode(line)] : [document.createElement("br"), document.createTextNode(line)]));
  });
  box.replaceChildren(...nodes);
}

/** Reads the box back into stored text: chips become fields, line breaks become new lines. */
function readValue(node: Node, graphic: boolean): string {
  let text = "";
  node.childNodes.forEach((child, index) => {
    if (child.nodeType === Node.TEXT_NODE) text += (child.nodeValue ?? "").replace(/\u00a0/g, " ");
    else if (child instanceof HTMLElement) {
      const field = child.dataset.field;
      if (field && (graphic ? isGraphicField(field) : isCaptionField(field))) text += `{{${field}}}`;
      else if (child.nodeName === "BR") text += graphic ? "" : "\n";
      else text += (index > 0 && /^(DIV|P)$/.test(child.nodeName) ? (graphic ? " " : "\n") : "") + readValue(child, graphic);
    }
  });
  return text;
}

type Props = {
  id: string; labelId: string; initial: string; placeholder: string; onChange: (text: string) => void; ref?: Ref<ChipFieldHandle>;
  /** For a box whose text can also change from outside (a template, Undo). Text this box reported itself never rebuilds it. */
  value?: string;
  /** What is typed after an "@", or null when the caret is not in one. */
  onMention?: (query: string | null) => void;
  /** A text on a graphic: one line, and it can hold the days to go. */
  graphic?: boolean;
  /** Sees each key first; true means it was used. */
  onKey?: (event: ReactKeyboardEvent) => boolean;
};

/** Starts from `initial` and then belongs to the person typing: it is not re-rendered from props, so the caret stays where it is. */
export function ChipField({ id, labelId, initial, placeholder, onChange, ref, value, graphic = false, onMention, onKey }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const caret = useRef<Range | null>(null);
  /** The text as this box last had it, from either side. */
  const known = useRef(initial);
  const report = useRef((_text: string) => {});
  const mention = useRef(onMention);
  useEffect(() => {
    report.current = text => { known.current = text; onChange(text); };
    mention.current = onMention;
  });

  // Filled once, when the box appears. Typing must never rebuild it, or the caret would jump back to the start.
  const start = useRef({ initial, graphic });
  useLayoutEffect(() => { if (box.current) fill(box.current, start.current.initial, start.current.graphic); }, []);

  useLayoutEffect(() => {
    if (value === undefined || value === known.current || !box.current) return;
    known.current = value;
    fill(box.current, value, graphic);
  }, [value, graphic]);

  // Remember the caret while it is inside the box, so Insert field can drop a chip where the person was typing.
  useEffect(() => {
    const remember = () => {
      const selection = window.getSelection();
      if (selection && selection.rangeCount > 0 && box.current?.contains(selection.anchorNode)) caret.current = selection.getRangeAt(0).cloneRange();
      mention.current?.(typedMention(box.current)?.query ?? null);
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
      report.current(readValue(element, graphic));
    },
    finishMention(text) {
      const element = box.current, at = typedMention(element);
      if (!element || !at) return;
      const range = document.createRange();
      range.setStart(at.node, at.start);
      range.setEnd(at.node, at.end);
      range.deleteContents();
      const words = document.createTextNode(`${text} `);
      range.insertNode(words);
      const selection = window.getSelection();
      selection?.collapse(words, words.length);
      report.current(readValue(element, graphic));
    },
  }), [graphic]);

  return (
    <div
      ref={box} id={id} className="inp tokfield" role="textbox" aria-multiline={!graphic} aria-labelledby={labelId} contentEditable suppressContentEditableWarning tabIndex={0} data-placeholder={placeholder}
      onInput={event => report.current(readValue(event.currentTarget, graphic))}
      onKeyDown={event => { if (onKey?.(event)) { event.preventDefault(); return; } if (event.key === "Enter") { event.preventDefault(); if (!graphic) document.execCommand("insertLineBreak"); } }}
      onPaste={event => { event.preventDefault(); document.execCommand("insertText", false, event.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n").replace(/\n+/g, graphic ? " " : "$&")); }}
    />
  );
}

/** The Insert field menu: a button that opens the list of fields. Picking one adds its chip to the box. */
/** `target` is the name of the text box it adds to, so each menu has its own name for a screen reader. */
export function InsertField({ target, onPick, fields = CAPTION_FIELDS }: { target: string; onPick: (field: GraphicField) => void; fields?: readonly GraphicField[] }) {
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
        {fields.map(field => (
          <button key={field} type="button" onClick={() => { onPick(field); if (menu.current) menu.current.open = false; }}>{fieldNames[field]}</button>
        ))}
      </div>
    </details>
  );
}
