// Install detection and which install help to show. Adapted from Venom Status (src/pwa/install.ts and installBanner.ts).
// Each helper takes its browser inputs as arguments, so it is tested without a browser.

type StandaloneEnv = { matchMedia?: (query: string) => { matches: boolean }; standalone?: boolean };
type DeviceEnv = { userAgent: string; platform?: string; maxTouchPoints?: number };

const browserStandaloneEnv = (): StandaloneEnv => (typeof window === "undefined" ? {} : { matchMedia: query => window.matchMedia(query), standalone: (window.navigator as Navigator & { standalone?: boolean }).standalone });
const browserDeviceEnv = (): DeviceEnv => (typeof navigator === "undefined" ? { userAgent: "" } : navigator);

/** True when the app runs from the home screen or as an installed app instead of in a browser tab. */
export function isStandalone(env: StandaloneEnv = browserStandaloneEnv()): boolean {
  if (env.standalone === true) return true; // iPhone and iPad home-screen apps
  return ["standalone", "fullscreen", "minimal-ui"].some(mode => env.matchMedia?.(`(display-mode: ${mode})`).matches === true);
}

/** iPhone, iPod and iPad, including iPadOS 13 and later, which reports a Mac browser but has a touch screen. */
export function isIOS(env: DeviceEnv = browserDeviceEnv()): boolean {
  if (/iPad|iPhone|iPod/.test(env.userAgent)) return true;
  return env.platform === "MacIntel" && (env.maxTouchPoints ?? 0) > 1;
}

/** Safari itself on iPhone or iPad. Chrome, Firefox, Edge and in-app browsers on iOS cannot add to the Home Screen the same way. */
export function isIOSSafari(env: DeviceEnv = browserDeviceEnv()): boolean {
  return isIOS(env) && /Safari\//.test(env.userAgent) && !/CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|GSA\/|YaBrowser|DuckDuckGo|FBAN|FBAV|Instagram|Line\//.test(env.userAgent);
}

export type InstallOutcome = "accepted" | "dismissed" | "unavailable";
export type InstallView = "none" | "ios" | "iosOtherBrowser" | "prompt" | "accepted" | "dismissed" | "manual";

/**
 * Which install help to show. iPhone and iPad outside the Home Screen app get the Add to Home Screen steps (or a note to open Safari);
 * browsers that offered an install prompt get a button; with no prompt (or after a cancel) the page says where the browser menu
 * has it instead of showing a button that does nothing.
 */
export function chooseInstallView(input: { device: DeviceEnv; installed: boolean; canInstall: boolean; outcome: InstallOutcome | null }): InstallView {
  if (input.outcome === "accepted") return "accepted";
  if (input.installed) return "none";
  if (isIOS(input.device)) return isIOSSafari(input.device) ? "ios" : "iosOtherBrowser";
  if (input.outcome === "unavailable") return "manual";
  // The Install button shows only while the browser has a prompt to run. After a cancel it comes back only if the browser offers a new one.
  if (input.outcome === "dismissed") return input.canInstall ? "prompt" : "dismissed";
  return input.canInstall ? "prompt" : "manual";
}

export type ManualInstallKind = "chromium" | "android" | "safariMac" | "firefox";

/** Which "install from the browser menu" words fit this browser. */
export function manualInstallKind(env: DeviceEnv = browserDeviceEnv()): ManualInstallKind {
  const ua = env.userAgent;
  if (/Android/.test(ua)) return "android"; // Firefox on Android can add to the home screen, so it gets the Android words
  if (/Firefox\//.test(ua)) return "firefox";
  if (/Macintosh/.test(ua) && /Safari\//.test(ua) && !/Chrome\/|Chromium\/|Edg\//.test(ua)) return "safariMac";
  return "chromium";
}

/** Chrome, Edge and Android's deferred install prompt. Only a real one has prompt() and userChoice. */
export type BeforeInstallPromptEvent = Event & { prompt: () => Promise<unknown>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };

export function isInstallPromptEvent(value: unknown): value is BeforeInstallPromptEvent {
  if (typeof value !== "object" || value === null) return false;
  const event = value as { prompt?: unknown; userChoice?: { then?: unknown } };
  return typeof event.prompt === "function" && typeof event.userChoice?.then === "function";
}

/** How long the install prompt may take before the button comes back and the menu words appear instead. */
export const INSTALL_PROMPT_TIMEOUT_MS = 8000;

/**
 * Shows the captured install prompt and says how it ended. It never hangs: with no real prompt, an error, or no answer within the
 * timeout (a hidden prompt can leave userChoice pending forever), it answers "unavailable".
 */
export async function runInstallPrompt(prompt: unknown, timeoutMs = INSTALL_PROMPT_TIMEOUT_MS): Promise<InstallOutcome> {
  if (!isInstallPromptEvent(prompt)) return "unavailable";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<InstallOutcome>(resolve => { timer = setTimeout(() => resolve("unavailable"), timeoutMs); });
  const choice = (async (): Promise<InstallOutcome> => {
    await prompt.prompt();
    const { outcome } = await prompt.userChoice;
    return outcome === "accepted" ? "accepted" : "dismissed";
  })();
  try {
    return await Promise.race([choice, timedOut]);
  } catch (error) {
    console.error("The install prompt failed.", error instanceof Error ? error.name : "unknown");
    return "unavailable";
  } finally {
    clearTimeout(timer);
  }
}
