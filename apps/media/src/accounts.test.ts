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
const statusLine = () => all(host, "P").filter(line => line.getAttribute("role") === "status").at(-1) as Node;
const press = () => act(async () => { button().fire("click"); });

describe("Settings › Accounts", () => {
  it("shows a line for each platform: name, words for its state and when it was checked", async () => {
    await mount(admin());
    const [facebook, instagram] = all(host, "LI").map(row => row.textContent);
    expect(facebook).toContain("Facebook");
    expect(facebook).toContain("Made-up Page");
    expect(facebook).toContain("Connected");
    expect(host.textContent).toContain("Team accounts");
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

  it("gives a Reviewer the status only, and says to tell a Coach about a problem", async () => {
    await mount(reviewer({ state: "attention" }));
    const [facebook, instagram] = all(host, "LI").map(row => row.textContent);
    expect(facebook).toContain("Needs attention");
    expect(facebook).toContain("Tell a Coach.");
    expect(instagram).not.toContain("Tell a Coach.");
    expect(host.textContent).not.toContain(helpFor({ state: "attention", reason: null })!);
    expect(host.textContent).not.toContain(copy.publishingOff);
    expect(all(host, "BUTTON")).toEqual([]);
  });

  it("shows an Editor the states, with no name, time or button", async () => {
    const hidden = { name: null, handle: null, checkedAt: null } as const;
    await mount({ publishingOn: null, accounts: [account("facebook", { ...hidden, state: "attention" }), account("instagram", { ...hidden, state: "check_failed" })] });
    const [facebook, instagram] = all(host, "LI").map(row => row.textContent);
    expect(facebook).toBe("FacebookNeeds attentionTell a Coach.");
    expect(instagram).toBe("InstagramLast check didn’t go through");
    expect(all(host, "BUTTON")).toEqual([]);
  });

  it("says when a check that did not go through was last tried, not that it was checked", async () => {
    await mount(admin({ state: "check_failed", reason: "network" }));
    const [facebook, instagram] = all(host, "LI").map(row => row.textContent);
    expect(facebook).toContain("Last tried just now");
    expect(facebook).not.toContain("Checked");
    expect(instagram).toContain("Checked just now");
  });

  it("says it is checking, asks once, then says it finished", async () => {
    let finish = () => undefined as void;
    server.check = () => new Promise<void>(resolve => { finish = resolve; });
    await mount(admin());
    await press();
    await press();
    expect(server.checks).toBe(1);
    expect(button().textContent).toBe(copy.checking);
    expect(statusLine().textContent).toBe(copy.checking);
    expect(statusLine().getAttribute("class")).toBe("sr");
    await act(async () => { finish(); });
    expect(button().textContent).toBe(copy.check);
    expect(statusLine().textContent).toBe("Check finished. The results are above.");
    expect(statusLine().getAttribute("class")).not.toBe("sr");
    await press();
    expect(host.textContent).not.toContain(copy.done);
  });

  it.each([
    ["the server’s own sentence when it refuses", new ConvexError("You’ve used all 10 checks for now. Try again in an hour."), "You’ve used all 10 checks for now. Try again in an hour."],
    ["that the result couldn’t be confirmed when the connection drops", new Error("Connection lost while action was in flight https://example.invalid"), copy.unconfirmed],
  ])("shows %s", async (_what, error, words) => {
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
