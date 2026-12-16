import { currentWindow, on } from "mygo-runtime";
import { useEffect, useLayoutEffect, useState } from "react";
import { api } from "../lib/api";
import { quickCaptureInput } from "../lib/nl";
import { applyTheme, useUi } from "../store/ui";
import { CaptureForm } from "./CaptureForm";

function closeWindow() {
  // The Go shell turns Close into Hide, keeping the page loaded for next time.
  void currentWindow.close().catch(() => {});
}

/** The standalone quick-capture panel, loaded by the dedicated mygo window. */
export function CaptureWindow() {
  const [nonce, setNonce] = useState(0);
  const theme = useUi((s) => s.theme);

  useEffect(() => applyTheme(theme), [theme]);

  useLayoutEffect(() => {
    const syncTheme = () => {
      api
        .getSettings()
        .then((settings) => {
          if (useUi.getState().theme !== settings.theme) {
            // Only this window's theme: do not touch prefs in localStorage,
            // which the main window owns.
            useUi.setState({ theme: settings.theme });
          }
        })
        .catch(() => {});
    };
    const open = () => {
      setNonce((n) => n + 1);
      syncTheme();
    };
    syncTheme();
    let unlisten = () => {};
    try {
      unlisten = on("quick-capture", open);
    } catch {
      // Outside MyGo (the dev server in a browser) there is no runtime.
    }
    return () => unlisten();
  }, []);

  return (
    <div className="w-[560px] bg-bg text-ink">
      <CaptureForm
        key={nonce}
        brand
        onSubmit={async (parsed) => {
          const result = await api.createTask(quickCaptureInput(parsed));
          await api.openTask(result.task.id);
          closeWindow();
        }}
        onClose={closeWindow}
      />
    </div>
  );
}
