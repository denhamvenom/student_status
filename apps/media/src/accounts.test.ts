// @vitest-environment node
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { helpFor, type Account } from "./accounts";
import { accounts as copy } from "./copy";
import { Accounts } from "./routes/Accounts";

const browser = await vi.hoisted(async () => (await import("./testDom")).installDom());

// Only the server is stood in for.
const server = vi.hoisted(() => ({
  answer: undefined as unknown,
  checks: 0,
  check: () => Promise.resolve<unknown>(null),
  connected: true,
}));
vi.mock("convex/react", () => ({
  useQuery: () => server.answer,
  useAction: () => () => { server.checks += 1; return server.check(); },
  useConvexConnectionState: () => ({ hasEverConnected: true, isWebSocketConnected: server.connected }),
}));

type Node = ReturnType<typeof browser.document.createElement>;
const all = (node: Node, name: string): Node[] => node.childNodes.flatMap(child => [...(child.nodeName === name ? [child] : []), ...all(child, name)]);

const account = (platform: Account["platform"], change: Partial<Account> = {}): Account =>
  ({ platform, state: "working", name: "Made-up Page", handle: null, checkedAt: Date.now(), reason: null, ...change });
const admin = (first: Partial<Account> = {}, second: Partial<Account> = {}, publishingOn = true) =>
  ({ publishingOn, accounts: [account("facebook", first), account("instagram", { name: "made.up_team", handle: "made.up_team", ...second })] });
const reviewer = (first: Partial<Account> = {}) => ({ publishingOn: null, accounts: admin(first).accounts });

let host: Node;
let root: Root;
beforeEach(() => {
  host = browser.document.createElement("div");
  browser.document.body.appendChild(host);
  root = createRoot(host as unknown as Element);
  server.checks = 0;
  server.connected = true;
  server.check = () => Promise.resolve(null);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  browser.document.body.removeChild(host);
});

const mount = (answer: unknown) => { server.answer = answer; return act(async () => { root.render(createElement(Accounts)); }); };
const button = () => all(host, "BUTTON").at(-1) as Node;
const press = () => act(async () => { button().fire("click"); });

describe("Settings › Accounts", () => {
  it("shows a line for each platform: name, words for its state and when it was checked", async () => {
    await mount(admin());
    const [facebook, instagram] = all(host, "LI").map(row => row.textContent);
    expect(facebook).toContain("Facebook");
    expect(facebook).toContain("Made-up Page");
    expect(facebook).toContain("Working");
    expect(facebook).toContain("Checked just now");
    expect(instagram).toContain("@made.up_team");
    expect(host.textContent).not.toContain(copy.publishingOff);
  });

  it.each([
    ["attention", "auth", "Needs attention", copy.help.auth],
    ["attention", "permission", "Needs attention", copy.help.permission],
    ["attention", "network", "Needs attention", copy.help.noAnswer],
    ["check_failed", "server", "Last check didn’t go through", copy.help.noAnswer],
    ["check_failed", "rate_limited", "Last check didn’t go through", copy.help.rate_limited],
    ["check_failed", "unknown", "Last check didn’t go through", copy.help.other],
    ["not_checked", null, "Not checked yet", copy.help.not_checked],
  ] as const)("says %s (%s) and what an Admin does next", async (state, reason, words, help) => {
    await mount(admin({ state, reason }));
    const facebook = all(host, "LI")[0].textContent;
    expect(facebook).toContain(words);
    expect(facebook).toContain(help);
    expect(all(host, "BUTTON").map(item => item.textContent)).toEqual([copy.check]);
  });

  it("offers no check while neither account is set up, and says who sets it up", async () => {
    const off = { state: "not_set_up", name: null, handle: null, checkedAt: null } as const;
    await mount(admin(off, off, false));
    expect(host.textContent).toContain("Not set up");
    expect(host.textContent).toContain(copy.help.not_set_up);
    expect(host.textContent).toContain(copy.publishingOff);
    expect(all(host, "BUTTON")).toEqual([]);
  });

  it("gives a Reviewer the status only", async () => {
    await mount(reviewer({ state: "attention" }));
    expect(host.textContent).toContain("Needs attention");
    expect(host.textContent).not.toContain(helpFor({ state: "attention", reason: null })!);
    expect(host.textContent).not.toContain(copy.publishingOff);
    expect(all(host, "BUTTON")).toEqual([]);
  });

  it("says it is checking, asks once, then says it finished", async () => {
    let finish = () => undefined as void;
    server.check = () => new Promise<void>(resolve => { finish = resolve; });
    await mount(admin());
    await press();
    await press();
    expect(server.checks).toBe(1);
    expect(button().textContent).toBe(copy.checking);
    await act(async () => { finish(); });
    expect(button().textContent).toBe(copy.check);
    expect(host.textContent).toContain(copy.done);
  });

  it.each([
    ["the server’s sentence", new ConvexError("You’ve checked 10 times in the last hour. Try again later."), "You’ve checked 10 times in the last hour. Try again later."],
    ["its own for anything else", new Error("https://example.invalid failed"), copy.failed],
  ])("shows %s when the check fails", async (_what, error, words) => {
    server.check = () => Promise.reject(error);
    await mount(admin());
    await press();
    expect(host.textContent).toContain(words);
    expect(host.textContent).not.toContain("example.invalid");
  });

  it("does not ask while offline", async () => {
    server.connected = false;
    await mount(admin());
    await press();
    expect(server.checks).toBe(0);
    expect(host.textContent).toContain(copy.offline);
  });
});
