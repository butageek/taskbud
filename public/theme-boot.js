// Paint the persisted theme before the first frame. This has to be a plain
// file, not an inline <script>: the app is served with a `script-src 'self'`
// CSP, which blocks inline scripts inside the packaged webview. Without it
// the window (revealed by Go once the page is ready) flashes light before
// React reads the saved theme over IPC.
(function () {
  try {
    var prefs = JSON.parse(localStorage.getItem("taskbud.ui") || "{}");
    var theme = prefs.theme || "system";
    var dark =
      theme === "dark" ||
      (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.classList.toggle("dark", dark);
  } catch (e) {
    // First run ("system" default) — applyTheme() settles it once React mounts.
  }
})();
