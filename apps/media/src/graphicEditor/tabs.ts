/** The tab an arrow key, Home or End goes to (DESIGN.md section 5, "Tabs"), or null for any other key. */
export function tabAfter<Tab>(key: string, tabs: readonly Tab[], current: Tab): Tab | null {
  const at = tabs.indexOf(current), last = tabs.length - 1;
  switch (key) {
    case "ArrowRight": return tabs[at === last ? 0 : at + 1];
    case "ArrowLeft": return tabs[at <= 0 ? last : at - 1];
    case "Home": return tabs[0];
    case "End": return tabs[last];
    default: return null;
  }
}

/** The address of a tab of this screen. The post it was opened for stays; the graphic that was picked does not. */
export function tabAddress(tab: "caption" | "graphic", now: URLSearchParams): URLSearchParams {
  const post = now.get("post");
  return new URLSearchParams({ ...(tab === "graphic" ? { tab } : {}), ...(post ? { post } : {}) });
}
