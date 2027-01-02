// @vitest-environment node
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { Shell } from "./Shell";
import "./share/Notice"; // here too, so its first load is not counted against a test's time limit

// Where the line about shared files stands in the app frame. The frame is the real one; what it frames is not.
const browser = await vi.hoisted(async () => (await import("./testDom")).installDom());
const app = vi.hoisted(() => ({ pathname: "/mine", mounts: 0 }));

vi.mock("react-router", async () => {
  const { createElement: make } = await import("react");
  const link = ({ to, children }: { to: string; children?: unknown }) => make("a", { href: to }, children as never);
  return {
    Link: link, NavLink: link, Navigate: () => null, Outlet: () => make("p", null, "the screen"), useLocation: () => ({ pathname: app.pathname, search: "" }),
    matchPath: ({ path }: { path: string }, pathname: string) => (path === pathname ? {} : null),
  };
});
vi.mock("./session", () => ({ useSignOut: () => () => {} }));
vi.mock("./theme", () => ({ useTheme: () => ({ theme: "light", toggle: () => {} }) }));
vi.mock("./bell/Bell", () => ({ Bell: () => null }));
vi.mock("./routes", async importOriginal => ({ ...await importOriginal<typeof import("./routes")>(), preloadRoute: () => {} }));
vi.mock("./share/Notice", async () => {
  const { createElement: make, useEffect } = await import("react");
  return { Notice: () => { useEffect(() => { app.mounts++; }, []); return make("p", null, "the line"); } };
});

let root: Root;
let container: ReturnType<typeof browser.document.createElement>;
const open = async (pathname: string) => {
  app.pathname = pathname;
  for (let turn = 0; turn < 3; turn++) await act(async () => { root.render(createElement(Shell, { member: { name: "Alex Example", role: "editor" } })); });
  return container.textContent;
};

beforeAll(() => { vi.stubGlobal("navigator", { onLine: true }); });
beforeEach(() => {
  app.mounts = 0;
  container = browser.document.body.appendChild(browser.document.createElement("div"));
  root = createRoot(container as unknown as Element);
});
afterEach(async () => { await act(async () => { root.unmount(); }); browser.document.body.removeChild(container); });

it("stands between the top bar and the screen, and stays there from one screen to the next", async () => {
  expect(await open("/mine")).toContain("the linethe screen");
  expect(await open("/media")).toContain("the linethe screen");
  expect(app.mounts).toBe(1);
});

it("is not on the screen it opens", async () => {
  const text = await open("/compose/shared");
  expect([text.includes("the screen"), text.includes("the line")]).toEqual([true, false]);
});
