import { describe, expect, it } from "vitest";
import { readBox, type BoxNode } from "./chipText";

// What each browser puts in the box, as seen on December 24, 2026 in Chrome 159 and Firefox 162, and the text it stands for: exactly the lines shown.
const text = (nodeValue: string): BoxNode => ({ nodeName: "#text", nodeValue, childNodes: [] });
const element = (nodeName: string, ...childNodes: BoxNode[]): BoxNode => ({ nodeName, nodeValue: null, childNodes });
const div = (...childNodes: BoxNode[]) => element("DIV", ...childNodes);
const br = element("BR");
const chip = (field: string): BoxNode => ({ ...element("SPAN", text("Event name")), dataset: { field } });

describe("the text of a caption box", () => {
  it.each<[string, BoxNode[], string]>([
    ["nothing", [], ""],
    ["everything deleted, in both", [br], ""],
    ["Chrome: two pasted lines", [text("a"), div(text("b"))], "a\nb"],
    ["Chrome: a pasted blank line, and the same after Undo", [text("a"), div(br), div(text("b"))], "a\n\nb"],
    ["Chrome: two pasted blank lines", [text("a"), div(br), div(br), div(text("b"))], "a\n\n\nb"],
    ["Chrome: a paste that ends in a new line", [text("a"), div(br)], "a\n"],
    ["Chrome: a paste in the middle of a line", [text("xa"), div(br), div(text("by"))], "xa\n\nby"],
    ["Chrome: a paste after Enter", [text("x\na"), div(br), div(text("b"))], "x\na\n\nb"],
    ["Chrome: Backspace over a pasted blank line", [text("a"), div(element("SPAN", text("b")))], "a\nb"],
    ["Chrome: Enter after a paste", [text("a"), div(br), div(text("b\nc"))], "a\n\nb\nc"],
    ["Chrome: a paste after a field", [chip("event.name"), text("a"), div(br), div(text("b"))], "{{event.name}}a\n\nb"],
    ["Chrome: Enter at the end", [text("a\n\n")], "a\n"],
    ["Firefox: Enter at the end, and a paste that ends in a new line", [text("a\n"), br], "a\n"],
    ["both: Enter, Shift+Enter and Firefox’s paste", [text("a\n\nb")], "a\n\nb"],
    ["lines this box was filled with", [text("a"), br, text(""), br, text("b")], "a\n\nb"],
    ["a new line at the end that this box was filled with", [text("a"), br, text(""), br], "a\n"],
    ["a field on a line of its own, then the browser’s own last break", [text("a\n"), chip("event.name"), br], "a\n{{event.name}}"],
    ["a line in blocks inside a block", [div(div(text("a")), div(text("b")))], "a\nb"],
    ["paragraphs", [element("P", text("a")), element("P", br), element("P", text("b"))], "a\n\nb"],
    ["spaces that do not break", [text("a\u00a0b")], "a b"],
    ["a field only a graphic has, as its words", [chip("event.days")], "Event name"],
  ])("%s", (_name, nodes, expected) => { expect(readBox(div(...nodes), false)).toBe(expected); });
});

describe("the one line of a graphic’s text box", () => {
  it.each<[string, BoxNode[], string]>([
    ["everything deleted", [br], ""],
    ["lines in blocks", [text("a"), div(br), div(text("b"))], "a b"],
    ["a field with the browser’s own last break", [chip("event.days"), br], "{{event.days}}"],
  ])("%s", (_name, nodes, expected) => { expect(readBox(div(...nodes), true)).toBe(expected); });
});
