import { AlertTriangle, RefreshCw } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { CommandPalette } from "./components/CommandPalette";
import { DeleteConfirm } from "./components/DeleteConfirm";
import { DetailPanel } from "./components/DetailPanel";
import { QuickCapture } from "./components/QuickCapture";
import { Sidebar } from "./components/Sidebar";
import { Toaster } from "./components/Toaster";
import { TopBar } from "./components/TopBar";
import { Button } from "./components/ui/button";
import { TooltipProvider } from "./components/ui/tooltip";
import { ListView } from "./views/ListView";

// Heavier surfaces are split out so the list view ships in the first chunk.
const KanbanView = lazy(() => import("./views/KanbanView").then((m) => ({ default: m.KanbanView })));
const TimelineView = lazy(() => import("./views/TimelineView").then((m) => ({ default: m.TimelineView })));
const SettingsDialog = lazy(() =>
  import("./components/SettingsDialog").then((m) => ({ default: m.SettingsDialog })),
);
const HelpDialog = lazy(() => import("./components/HelpDialog").then((m) => ({ default: m.HelpDialog })));

import { useAppInit } from "./hooks/useAppInit";
import type { ViewId } from "./lib/types";
import { matchShortcut } from "./lib/utils";
import { useTasks } from "./store/tasks";
import { useUi } from "./store/ui";

const setPalette = (v: boolean) => useUi.setState({ paletteOpen: v });
const setCapture = (v: boolean) => useUi.setState({ captureOpen: v });
const setHelp = (v: boolean) => useUi.setState({ helpOpen: v });
const setSettings = (v: boolean) => useUi.setState({ settingsOpen: v });

export function App() {
  const loaded = useTasks((s) => s.loaded);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadNonce, setLoadNonce] = useState(0);
  useAppInit(setLoadError);
  const view = useUi((s) => s.view);
  const setPrefs = useUi((s) => s.setPrefs);

  useEffect(() => {
    if (loadNonce === 0) return;
    setLoadError(null);
    useTasks
      .getState()
      .load()
      .catch((e) => setLoadError(String(e)));
  }, [loadNonce]);

  // Desktop app, not a web page: suppress WebView2's Back/Refresh/Print menu.
  // Text fields keep their native edit menu (cut/copy/paste).
  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, [contenteditable='true']")) return;
      e.preventDefault();
    };
    window.addEventListener("contextmenu", onContextMenu);
    return () => window.removeEventListener("contextmenu", onContextMenu);
  }, []);

  const onGlobalKey = useCallback(
    (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing =
        target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      if (matchShortcut(e, "k", { ctrl: true })) {
        e.preventDefault();
        setPalette(true);
        return;
      }
      if (useUi.getState().hotkey.toLowerCase() === "alt+q" && matchShortcut(e, "q", { alt: true })) {
        e.preventDefault();
        setCapture(true);
        return;
      }
      if (matchShortcut(e, "/", { ctrl: true })) {
        e.preventDefault();
        setHelp(true);
        return;
      }
      if (matchShortcut(e, ",", { ctrl: true })) {
        e.preventDefault();
        setSettings(true);
        return;
      }
      if (typing) return;
      if (matchShortcut(e, "n", { ctrl: true })) {
        e.preventDefault();
        setCapture(true);
      } else if (e.ctrlKey && !e.shiftKey && !e.altKey && ["1", "2", "3"].includes(e.key)) {
        e.preventDefault();
        setPrefs({ view: (["list", "board", "timeline"] as const)[Number(e.key) - 1] as ViewId });
      } else if (matchShortcut(e, "b", { ctrl: true })) {
        e.preventDefault();
        setPrefs({ sidebarCollapsed: !useUi.getState().sidebarCollapsed });
      }
    },
    [setPrefs],
  );

  useEffect(() => {
    window.addEventListener("keydown", onGlobalKey);
    return () => window.removeEventListener("keydown", onGlobalKey);
  }, [onGlobalKey]);

  return (
    <TooltipProvider delayDuration={300}>
      <div className="flex h-full w-full overflow-hidden bg-bg text-ink">
        <Sidebar onOpenSettings={() => setSettings(true)} />
        <main className="flex min-w-0 flex-1 flex-col">
          <TopBar onOpenSettings={() => setSettings(true)} />
          <div className="relative min-h-0 flex-1">
            {!loaded && !loadError ? <BootSkeleton /> : null}
            {loadError ? (
              <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
                <AlertTriangle className="size-8 text-warning" />
                <div className="text-sm font-medium">Couldn't load your tasks</div>
                <div className="max-w-sm text-xs text-ink-2">{loadError}</div>
                <Button variant="outline" size="sm" onClick={() => setLoadNonce((n) => n + 1)}>
                  <RefreshCw /> Retry
                </Button>
              </div>
            ) : null}
            {loaded ? (
              <div key={view} className="absolute inset-0 animate-fade-up">
                <Suspense fallback={null}>
                  {view === "list" ? <ListView /> : null}
                  {view === "board" ? <KanbanView /> : null}
                  {view === "timeline" ? <TimelineView /> : null}
                </Suspense>
              </div>
            ) : null}
          </div>
        </main>
        <DetailPanel />
      </div>

      <CommandPalette />
      <QuickCapture />
      <Suspense fallback={null}>
        <SettingsDialog />
        <HelpDialog />
      </Suspense>
      <DeleteConfirm />
      <Toaster />
    </TooltipProvider>
  );
}

function BootSkeleton() {
  const widths = [72, 48, 96, 60, 84, 52, 40];
  return (
    <div className="absolute inset-0 animate-pulse px-6 py-4">
      {widths.map((w, i) => (
        <div key={w} className="flex h-9 items-center gap-3" style={{ paddingLeft: (i % 3) * 24 }}>
          <div className="size-[18px] rounded-full bg-muted-bg" />
          <div className="h-3.5 rounded bg-muted-bg" style={{ width: `${w}px` }} />
        </div>
      ))}
    </div>
  );
}
