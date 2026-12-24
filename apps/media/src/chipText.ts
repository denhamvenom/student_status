import { isCaptionField, isGraphicField } from "../../../convex/lib/mediaFields";

// Reads a chip box back into stored text, with exactly the lines the box shows. Every browser builds lines its own way: as a new line in the text,
// as a <br>, or as a block of its own with a <br> in it when it is empty. chipText.test.ts lists the shapes that were seen.

/** What is read of a DOM node. */
export type BoxNode = { readonly nodeName: string; readonly nodeValue: string | null; readonly childNodes: Iterable<BoxNode>; readonly dataset?: { readonly field?: string } };

const BLOCK = /^(?:DIV|P)$/;

export function readBox(box: BoxNode, graphic: boolean): string {
  const isField = graphic ? isGraphicField : isCaptionField;
  /** What each block, and each run of text between blocks, holds. Every one starts on a new line. */
  const blocks: string[] = [];
  let run: string | null = null;
  const add = (text: string) => { run = (run ?? "") + text; };
  function endRun() {
    // The last break of a run shows nothing: the browser puts one there to keep the line before it open.
    if (run !== null) blocks.push(run.replace(/\n$/, ""));
    run = null;
  }
  function read(node: BoxNode) {
    for (const child of node.childNodes) {
      const field = child.dataset?.field;
      if (child.nodeName === "#text") { if (child.nodeValue) add(child.nodeValue.replace(/\u00a0/g, " ")); }
      else if (field && isField(field)) add(`{{${field}}}`);
      else if (child.nodeName === "BR") add("\n");
      else if (BLOCK.test(child.nodeName)) { endRun(); read(child); endRun(); }
      else read(child);
    }
  }
  read(box);
  endRun();
  return graphic ? blocks.filter(Boolean).join(" ").replace(/\n+/g, " ") : blocks.join("\n");
}
