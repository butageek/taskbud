import { listen } from "@tauri-apps/api/event";
import { useEffect } from "react";
import { toast } from "../components/Toaster";
import { api } from "../lib/api";
import type { UpdateView } from "../lib/types";
import { errorMessage } from "../lib/utils";
import { useTasks } from "../store/tasks";
import { applyTheme, useUi } from "../store/ui";
import { useUpdate } from "../store/update";

/** Event: the updater's state moved (payload: `UpdateView`). */
const UPDATE_EVENT = "taskbud:update";

/** Versions already announced this session, so a repeated check stays quiet. */
const announced = new Set<string>();

/**
 * Boots the app: loads tasks + settings, applies the theme, wires the OS-level
 * quick-capture hotkey (Rust emits `quick-capture`) and the updater's state
 * (Rust emits `taskbud:update`; a newer release becomes a toast).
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
    // The startup check may finish before this listener exists; the fetched
    // state covers that, and announce() de-duplicates by version.
    void useUpdate
      .getState()
      .load()
      .then(() => {
        const view = useUpdate.getState().view;
        if (view) announce(view);
      });
    const unlisten = listen("quick-capture", () => useUi.setState({ captureOpen: true })).catch((e) => {
      console.warn("quick-capture listener unavailable", e);
      return () => {};
    });
    const unlistenUpdate = listen<UpdateView>(UPDATE_EVENT, (event) => {
      const view = event.payload;
      useUpdate.getState().setView(view);
      announce(view);
    }).catch((e) => {
      console.warn("update listener unavailable", e);
      return () => {};
    });
    return () => {
      void unlisten.then((f) => f());
      void unlistenUpdate.then((f) => f());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setPrefs, setHotkey, load, onLoadError]);

  useEffect(() => applyTheme(theme), [theme]);
}

/** A newer release gets one non-blocking toast per session, with an install
 * action; the settings dialog keeps showing it afterwards. */
function announce(view: UpdateView) {
  const version = view.version;
  if (view.state !== "available" || !version || announced.has(version)) return;
  announced.add(version);
  toast(`Taskbud v${version} is available`, {
    description: "Installs in place and restarts Taskbud.",
    action: {
      label: "Install",
      onClick: () => {
        api.installUpdate().catch((e) => {
          toast.error("Couldn't start the update", { description: errorMessage(e) });
        });
      },
    },
  });
}
