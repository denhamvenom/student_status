// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { chooseInstallView, isIOS, isInstallPromptEvent, isStandalone, manualInstallKind, runInstallPrompt } from "./install";

const IPHONE_SAFARI = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const IPHONE_CHROME = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0 Mobile/15E148 Safari/604.1";
const ANDROID_CHROME = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36";
const WINDOWS_EDGE = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 Edg/130.0";
const MAC_SAFARI = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const ANDROID_FIREFOX = "Mozilla/5.0 (Android 14; Mobile; rv:130.0) Gecko/130.0 Firefox/130.0";
const FIREFOX = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:130.0) Gecko/20100101 Firefox/130.0";

describe("chooseInstallView", () => {
  it.each([
    ["Chrome with an install prompt", { userAgent: WINDOWS_EDGE }, false, true, null, "prompt"],
    ["Chrome with no prompt yet", { userAgent: ANDROID_CHROME }, false, false, null, "manual"],
    ["the prompt was cancelled", { userAgent: WINDOWS_EDGE }, false, false, "dismissed", "dismissed"],
    ["cancelled, then the browser offers a new prompt", { userAgent: WINDOWS_EDGE }, false, true, "dismissed", "prompt"],
    ["the prompt failed", { userAgent: WINDOWS_EDGE }, false, false, "unavailable", "manual"],
    ["the prompt was accepted", { userAgent: WINDOWS_EDGE }, true, false, "accepted", "accepted"],
    ["already installed", { userAgent: WINDOWS_EDGE }, true, false, null, "none"],
    ["Safari on iPhone", { userAgent: IPHONE_SAFARI }, false, false, null, "ios"],
    ["Chrome on iPhone", { userAgent: IPHONE_CHROME }, false, false, null, "iosOtherBrowser"],
    ["iPhone home-screen app", { userAgent: IPHONE_SAFARI }, true, false, null, "none"],
  ] as const)("%s -> %s", (_name, device, installed, canInstall, outcome, expected) => {
    expect(chooseInstallView({ device, installed, canInstall, outcome })).toBe(expected);
  });
});

describe("device detection", () => {
  it("treats an iPad that reports a Mac as iOS, but a real Mac as not", () => {
    expect(isIOS({ userAgent: MAC_SAFARI, platform: "MacIntel", maxTouchPoints: 5 })).toBe(true);
    expect(isIOS({ userAgent: MAC_SAFARI, platform: "MacIntel", maxTouchPoints: 0 })).toBe(false);
  });

  it("knows an installed app by display mode or by the iPhone flag", () => {
    expect(isStandalone({ matchMedia: query => ({ matches: query === "(display-mode: standalone)" }) })).toBe(true);
    expect(isStandalone({ standalone: true })).toBe(true);
    expect(isStandalone({ matchMedia: () => ({ matches: false }), standalone: false })).toBe(false);
  });

  it.each([
    [FIREFOX, "firefox"],
    [ANDROID_FIREFOX, "android"],
    [ANDROID_CHROME, "android"],
    [MAC_SAFARI, "safariMac"],
    [WINDOWS_EDGE, "chromium"],
  ] as const)("picks the menu words for %s", (userAgent, expected) => {
    expect(manualInstallKind({ userAgent })).toBe(expected);
  });
});

describe("runInstallPrompt", () => {
  const prompt = (outcome: "accepted" | "dismissed") => ({ prompt: vi.fn(async () => undefined), userChoice: Promise.resolve({ outcome }) });

  it("reports the person's choice", async () => {
    expect(await runInstallPrompt(prompt("accepted"))).toBe("accepted");
    expect(await runInstallPrompt(prompt("dismissed"))).toBe("dismissed");
  });

  it("never hangs: no real prompt, or no answer in time, comes back as unavailable", async () => {
    expect(await runInstallPrompt({})).toBe("unavailable");
    expect(isInstallPromptEvent(new Event("beforeinstallprompt"))).toBe(false);
    expect(await runInstallPrompt({ prompt: async () => undefined, userChoice: new Promise(() => undefined) }, 10)).toBe("unavailable");
  });
});
