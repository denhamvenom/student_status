// @vitest-environment node
import { describe, expect, it } from "vitest";
import { keyCommand, takesTyping } from "./keys";

const press = (key: string, extra: Partial<Parameters<typeof keyCommand>[0]> = {}) => ({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, defaultPrevented: false, ...extra });
const idle = { typing: false, dialogOpen: false };

describe("review shortcuts", () => {
  it.each([["j", "next"], ["k", "previous"], ["a", "approve"], ["r", "changes"], ["?", "help"], ["J", "next"]])("%s means %s", (key, command) => {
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
