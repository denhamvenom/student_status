/**
 * Give the display font a short chance to load before the first render so headings do not flash in a fallback.
 * A slow or failed font must never block the app: after `timeoutMs` the app renders in the fallback font.
 */
export async function prepareTypography(timeoutMs = 1500): Promise<void> {
  try {
    if (typeof document === "undefined" || !document.fonts) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>(resolve => { timer = setTimeout(resolve, timeoutMs); });
    try { await Promise.race([document.fonts.load('16px "Nasalization"'), timeout]); } finally { clearTimeout(timer); }
  } catch {
    // The fallback font is acceptable.
  }
}
