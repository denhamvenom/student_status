// Sets the theme before the first paint. It is a file, not inline script, because the Content Security Policy
// allows scripts from this origin only. Keep the storage key in step with src/theme.ts.
(function () {
  var theme = null;
  try {
    theme = window.localStorage.getItem("venom-media:theme");
  } catch {
    // Storage is unavailable here, so the device setting below decides.
  }
  if (theme !== "light" && theme !== "dark") theme = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  document.documentElement.dataset.theme = theme;
  var bar = document.querySelector('meta[name="theme-color"]');
  if (bar) bar.setAttribute("content", theme === "dark" ? "#1a1720" : "#ffffff");
}());
