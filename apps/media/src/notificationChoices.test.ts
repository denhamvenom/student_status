// @vitest-environment node
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StaffRole } from "./access";
import { notificationChoices as copy } from "./copy";
import { NotificationChoices } from "./routes/NotificationChoices";

const browser = await vi.hoisted(async () => (await import("./testDom")).installDom());

// Only the server is stood in for. Taking a failed change back is Convex's own work; here it is checked that the switch is moved
// through it at once, and that a failure is said.
const server = vi.hoisted(() => ({
  chosen: { review: true, decisions: true, failed: true } as Record<string, boolean>,
  shown: [] as unknown[],
  saved: [] as unknown[],
  answer: () => Promise.resolve<unknown>(null),
}));
type Update = (store: { getQuery: () => unknown; setQuery: (query: unknown, args: unknown, value: unknown) => void }, args: unknown) => void;
vi.mock("convex/react", () => ({
  useQuery: () => server.chosen,
  useMutation: () => ({
    withOptimisticUpdate: (update: Update) => (args: unknown) => {
      update({ getQuery: () => server.chosen, setQuery: (_query, _args, value) => { server.shown.push(value); } }, args);
      server.saved.push(args);
      return server.answer();
    },
  }),
}));

type Node = ReturnType<typeof browser.document.createElement>;
const all = (node: Node, name: string): Node[] => node.childNodes.flatMap(child => [...(child.nodeName === name ? [child] : []), ...all(child, name)]);

let host: Node;
let root: Root;
beforeEach(() => {
  host = browser.document.createElement("div");
  browser.document.body.appendChild(host);
  root = createRoot(host as unknown as Element);
  server.shown = [];
  server.saved = [];
  server.answer = () => Promise.resolve(null);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  browser.document.body.removeChild(host);
});

const mount = (role: StaffRole) => act(async () => { root.render(createElement(NotificationChoices, { role })); });
const labels = () => all(host, "LABEL").map(label => label.textContent);
/** Turns the last switch off, as a press does. */
const turnOffLast = () => act(async () => {
  const input = all(host, "INPUT").at(-1) as Node & { checked: boolean };
  input.checked = false;
  input.fire("click");
});

describe("notification choices", () => {
  it.each([
    ["editor", [copy.decisions, copy.failed]],
    ["reviewer", [copy.review, copy.decisions, copy.failed]],
    ["admin", [copy.review, copy.decisions, copy.failed]],
  ] as const)("offers a %s these, and says they show in the app only", async (role, offered) => {
    await mount(role);
    expect(labels()).toEqual(offered);
    expect(host.textContent).toContain("These show in the app only.");
  });

  it("saves a switch at once and shows its new place", async () => {
    await mount("editor");
    await turnOffLast();
    expect(server.saved).toEqual([{ preference: "failed", on: false }]);
    expect(server.shown).toEqual([{ review: true, decisions: true, failed: false }]);
    expect(host.textContent).not.toContain(copy.saveFailed);
  });

  it("says so when saving fails", async () => {
    server.answer = () => Promise.reject(new Error("no"));
    await mount("editor");
    await turnOffLast();
    expect(host.textContent).toContain("That didn’t save. Try again. If it keeps happening, contact a Coach.");
  });
});
