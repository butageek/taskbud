import { listen } from "@tauri-apps/api/event";
import { useEffect } from "react";
import { api } from "../lib/api";
import { errorMessage } from "../lib/utils";
import { useTasks } from "../store/tasks";
import { applyTheme, useUi } from "../store/ui";

/**
 * Boots the app: loads tasks + settings, applies the theme, wires the OS-level
 * quick-capture hotkey (Rust emits `quick-capture`).
 */
export function useAppInit(onLoadError?: (msg: string) => void) {
  const load = useTasks((s) => s.load);
  const setPrefs = useUi((s) => s.setPrefs);
  const setHotkey = useUi((s) => s.setHotkey);
  const theme = useUi((s) => s.theme);

  useEffect(() => {
    void load().catch((e) => {
      console.error("failed to load tasks", e);
      onLoadError?.(errorMessage(e));
    });
    api
      .getSettings()
      .then((settings) => {
        setPrefs({ theme: settings.theme });
        setHotkey(settings.hotkey);
      })
      .catch((e) => console.warn(errorMessage(e)));
    const unlisten = listen("quick-capture", () => useUi.setState({ captureOpen: true })).catch((e) => {
      console.warn("quick-capture listener unavailable", e);
      return () => {};
    });
    return () => {
      void unlisten.then((f) => f());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setPrefs, setHotkey, load, onLoadError]);

  useEffect(() => applyTheme(theme), [theme]);
}
