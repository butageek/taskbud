import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import "./index.css";
import { App } from "./App";
import { CaptureWindow } from "./components/CaptureWindow";

const capture = window.location.pathname.replace(/\/+$/, "") === "/capture";
if (capture) document.documentElement.dataset.window = "capture";

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>{capture ? <CaptureWindow /> : <App />}</StrictMode>,
);
