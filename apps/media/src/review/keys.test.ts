// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { keyCommand, takesTyping, useShortcutSetting } from "./keys";

const press = (key: string, extra: Partial<Parameters<typeof keyCommand>[0]> = {}) => ({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, defaultPrevented: false, ...extra });
const idle = { typing: false, dialogOpen: false };

describe("review shortcuts", () => {
  it.each([["j", "next"], ["k", "previous"], ["a", "approve"], ["r", "changes"], ["?", "help"], ["J", "next"], ["z", "undo"]])("%s means %s", (key, command) => {
    expect(keyCommand(press(key), idle)).toBe(command);
  });

  it("takes ? with Shift, which many keyboards need for it", () => {
    expect(keyCommand(press("?", { shiftKey: true }), idle)).toBe("help");
  });

  it("is off while typing and with a dialog open", () => {
    expect(keyCommand(press("a"), { typing: true, dialogOpen: false })).toBeNull();
    expect(keyCommand(press("a"), { typing: false, dialogOpen: true })).toBeNull();
  });

  it.each(["ctrlKey", "metaKey", "altKey", "shiftKey"] as const)("is off with %s held", modifier => {
    expect(keyCommand(press("a", { [modifier]: true }), idle)).toBeNull();
  });

  it("does not repeat while a key is held down, so one press approves one post", () => {
    expect(keyCommand(press("a", { repeat: true }), idle)).toBeNull();
  });

  it("leaves other keys and already handled presses alone", () => {
    expect(keyCommand(press("x"), idle)).toBeNull();
    expect(keyCommand(press("Enter"), idle)).toBeNull();
    expect(keyCommand(press("a", { defaultPrevented: true }), idle)).toBeNull();
  });

  it.each(["j", "k", "a", "r", "z", "?"])("does nothing for %s once shortcuts are turned off", key => {
    expect(keyCommand(press(key), { ...idle, off: true })).toBeNull();
  });

  it("is on until turned off, and keeps the choice", () => {
    const saved = new Map<string, string>();
    vi.stubGlobal("window", { localStorage: { getItem: (name: string) => saved.get(name) ?? null, setItem: (name: string, value: string) => saved.set(name, value) } });
    expect(useShortcutSetting.getState().on).toBe(true);
    useShortcutSetting.getState().setOn(false);
    expect([useShortcutSetting.getState().on, [...saved]]).toEqual([false, [["venom-media:shortcuts", "off"]]]);
    useShortcutSetting.getState().setOn(true);
    expect(saved.get("venom-media:shortcuts")).toBe("on");
    vi.unstubAllGlobals();
  });

  it("counts text fields as typing, but not a checkbox or a button", () => {
    expect(takesTyping({ tagName: "TEXTAREA" })).toBe(true);
    expect(takesTyping({ tagName: "INPUT", type: "search" })).toBe(true);
    expect(takesTyping({ tagName: "SELECT" })).toBe(true);
    expect(takesTyping({ tagName: "DIV", isContentEditable: true })).toBe(true);
    expect(takesTyping({ tagName: "INPUT", type: "checkbox" })).toBe(false);
    expect(takesTyping({ tagName: "BUTTON" })).toBe(false);
    expect(takesTyping(null)).toBe(false);
  });
});
