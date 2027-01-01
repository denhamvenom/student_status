// @vitest-environment node
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChooserRow, EventList } from "./Choosers";

// The rows that open a list in place, run by the real react-dom in the stand-in browser of testDom.ts.
const browser = await vi.hoisted(async () => (await import("../testDom")).installBrowser());

// More events than a screenful, so the list has its search box.
vi.mock("convex/react", async importOriginal => ({
  ...await importOriginal<typeof import("convex/react")>(),
  useQuery: () => Array.from({ length: 9 }, (_, n) => ({ _id: `e${n}`, name: `Event ${n}`, destination: "", startsAt: n, allDay: true, locationType: "local" })),
}));

function EventRow() {
  const [open, setOpen] = useState(false);
  return createElement(ChooserRow, {
    row: "event", label: "Event", value: "None", open, onOpen: setOpen, failed: "failed",
    children: createElement(EventList, { chosen: null, onPick: () => {} }),
  });
}

type Node_ = ReturnType<typeof browser.document.createElement>;
let root: Root;
let container: Node_;
const find = (match: (node: Node_) => boolean, from: Node_ = container): Node_[] => [...(from.nodeType === 1 && match(from) ? [from] : []), ...from.childNodes.flatMap(child => find(match, child))];
const row = () => find(node => node.getAttribute("id") === "np-event")[0];
const box = () => find(node => node.nodeName === "INPUT")[0];
const option = () => find(node => node.getAttribute("class") === "np-option")[1];
const click = (node: Node_) => act(async () => { node.focus(); node.fire("click"); });
/** A key pressed on the node, with what it did to the press. */
async function press(node: Node_, key: string) {
  const did = { preventDefault: vi.fn(), stopPropagation: vi.fn() };
  await act(async () => { node.focus(); node.fire("keydown", { key, ...did }); });
  return did;
}

beforeEach(async () => {
  container = browser.document.body.appendChild(browser.document.createElement("div"));
  root = createRoot(container as unknown as Element);
  await act(async () => { root.render(createElement(EventRow)); });
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  browser.document.body.removeChild(container);
});

describe("Esc on an open list", () => {
  it.each([["the row", row], ["the search box", () => box()], ["the list", option]] as const)("closes it from %s, goes to the row, and does nothing more", async (_, from) => {
    await click(row());
    expect(box()).toBeDefined();
    const did = await press(from(), "Escape");
    expect(row().getAttribute("aria-expanded")).toBe("false");
    expect(box()).toBeUndefined();
    expect(browser.document.activeElement).toBe(row());
    expect(did.preventDefault).toHaveBeenCalled();
    expect(did.stopPropagation).toHaveBeenCalled();
  });

  it("leaves any other key, and Esc on a closed row, alone", async () => {
    const closed = await press(row(), "Escape");
    expect(closed.preventDefault).not.toHaveBeenCalled();
    expect(closed.stopPropagation).not.toHaveBeenCalled();
    await click(row());
    const typed = await press(box(), "a");
    expect(row().getAttribute("aria-expanded")).toBe("true");
    expect(typed.preventDefault).not.toHaveBeenCalled();
  });
});
