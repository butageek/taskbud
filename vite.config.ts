import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// The Go exe embeds dist/ (main.go: `//go:embed all:dist`) and mygo serves it
// as the app's frontend. For live reload while working on the UI, run
// `npm run dev` and a development build of the exe (one built without mygo's
// production flag, see scripts/build-exe.mjs) with MYGO_DEV_URL pointing
// here: the fixed port keeps that one URL.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  build: {
    // WebView2 is Evergreen Chromium; this is the floor the releases kept.
    target: "chrome105",
  },
});
