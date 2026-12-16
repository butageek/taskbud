import { on } from "mygo-runtime";
import { useEffect } from "react";
import { toast } from "../components/Toaster";
import { api } from "../lib/api";
import type { TaskResult, UpdateView } from "../lib/types";
import { errorMessage } from "../lib/utils";
import { revealTask } from "../store/navigation";
import { useTasks } from "../store/tasks";
import { applyTheme, useUi } from "../store/ui";
import { useUpdate } from "../store/update";

/** Event: the updater's state moved (payload: `UpdateView`). */
const UPDATE_EVENT = "taskbud:update";

/** Event: a task was created through the service (payload: `TaskResult`). */
const TASK_CREATED_EVENT = "taskbud:task-created";

/** Event: the quick-capture panel added a task and asks the main window to open it. */
const REVEAL_TASK_EVENT = "taskbud:reveal-task";

/**
 * Subscribes to an event the Go side sends (internal/app/run.go, mygo.
 * NewEvent) and returns what unsubscribes. Outside the app — the dev server
 * in a browser — there is no runtime, so nothing can arrive and the
 * unsubscribe does nothing.
 */
function listen<T>(name: string, handler: (payload: T) => void): () => void {
  try {
    return on<T>(name, handler);
  } catch (e) {
    console.warn(`${name} listener unavailable`, e);
    return () => {};
  }
}

/** Versions already announced this session, so a repeated check stays quiet. */
const announced = new Set<string>();

/**
 * Boots the app: loads tasks + settings, applies the theme, keeps the store
 * in sync with tasks created in the quick-capture window and opens tasks it
 * asks to reveal (Go emits `taskbud:task-created` / `taskbud:reveal-task`),
 * and wires the updater's state (Go emits `taskbud:update`; a newer release
 * becomes a toast).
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
    const unlistenTask = listen<TaskResult>(TASK_CREATED_EVENT, (result) => {
      const store = useTasks.getState();
      if (store.loaded) {
        store.applyResult(result);
      } else {
        void store
          .load()
          .then(() => useTasks.getState().applyResult(result))
          .catch((e) => console.error("failed to reload tasks", e));
      }
    });
    const unlistenReveal = listen<string>(REVEAL_TASK_EVENT, (id) => {
      const reveal = () => {
        if (useTasks.getState().byId[id]) revealTask(id);
      };
      const store = useTasks.getState();
      if (store.loaded && store.byId[id]) {
        revealTask(id);
        return;
      }
      void store
        .load()
        .then(reveal)
        .catch((e) => console.error("failed to reveal task", e));
    });
    const unlistenUpdate = listen<UpdateView>(UPDATE_EVENT, (view) => {
      useUpdate.getState().setView(view);
      announce(view);
    });
    return () => {
      unlistenTask();
      unlistenReveal();
      unlistenUpdate();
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
