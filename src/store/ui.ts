import { create } from "zustand";
import type { FilterId, Theme, ViewId } from "../lib/types";

export interface UiPrefs {
  view: ViewId;
  filter: FilterId;
  showCompleted: boolean;
  collapsed: Record<string, boolean>;
  theme: Theme;
  sidebarCollapsed: boolean;
  showSubtasksOnBoard: boolean;
}

const PREF_KEY = "taskbud.ui";

const DEFAULT_PREFS: UiPrefs = {
  view: "list",
  filter: "all",
  showCompleted: true,
  collapsed: {},
  theme: "system",
  sidebarCollapsed: false,
  showSubtasksOnBoard: false,
};

/**
 * Saved preferences as this build understands them. Records written by
 * older builds may name a view that no longer exists (or fields that are
 * gone): anything but "board" falls back to the list, every other saved
 * preference carries over, and unknown fields are dropped. The storage key
 * is unchanged, so the record above is still the one read at startup.
 */
export function normalizePrefs(parsed: Partial<UiPrefs>): UiPrefs {
  return {
    view: parsed.view === "board" ? "board" : "list",
    filter: parsed.filter ?? DEFAULT_PREFS.filter,
    showCompleted: parsed.showCompleted ?? DEFAULT_PREFS.showCompleted,
    collapsed: parsed.collapsed ?? {},
    theme: parsed.theme ?? DEFAULT_PREFS.theme,
    sidebarCollapsed: parsed.sidebarCollapsed ?? DEFAULT_PREFS.sidebarCollapsed,
    showSubtasksOnBoard: parsed.showSubtasksOnBoard ?? DEFAULT_PREFS.showSubtasksOnBoard,
  };
}

function loadPrefs(): UiPrefs {
  try {
    const raw = localStorage.getItem(PREF_KEY);
    if (!raw) return DEFAULT_PREFS;
    return normalizePrefs(JSON.parse(raw) as Partial<UiPrefs>);
  } catch {
    return DEFAULT_PREFS;
  }
}

function savePrefs(p: UiPrefs) {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify(p));
  } catch {
    // ignore quota / privacy mode errors
  }
}

interface UiState extends UiPrefs {
  selectedId: string | null;
  detailOpen: boolean;
  paletteOpen: boolean;
  captureOpen: boolean;
  settingsOpen: boolean;
  helpOpen: boolean;
  /** Task pending a "delete with subtasks?" confirmation */
  deleteRequest: string | null;
  /** Ask the list view to scroll to (and expand) a task */
  reveal: { id: string; nonce: number } | null;
  hotkey: string;

  setPrefs: (patch: Partial<UiPrefs>) => void;
  select: (id: string | null) => void;
  closeDetail: () => void;
  toggleCollapsed: (id: string) => void;
  setCollapsed: (ids: string[], collapsed: boolean) => void;
  setHotkey: (h: string) => void;
  requestReveal: (id: string) => void;
}

export const useUi = create<UiState>((set, get) => {
  const prefs = loadPrefs();
  return {
    ...prefs,
    selectedId: null,
    detailOpen: false,
    paletteOpen: false,
    captureOpen: false,
    settingsOpen: false,
    helpOpen: false,
    deleteRequest: null,
    reveal: null,
    hotkey: "Alt+Q",

    setPrefs(patch) {
      set(patch);
      const s = get();
      savePrefs({
        view: s.view,
        filter: s.filter,
        showCompleted: s.showCompleted,
        collapsed: s.collapsed,
        theme: s.theme,
        sidebarCollapsed: s.sidebarCollapsed,
        showSubtasksOnBoard: s.showSubtasksOnBoard,
      });
    },

    select(id) {
      set({ selectedId: id, detailOpen: id !== null });
    },
    closeDetail() {
      set({ detailOpen: false, selectedId: null });
    },
    toggleCollapsed(id) {
      const collapsed = { ...get().collapsed };
      collapsed[id] = !collapsed[id];
      get().setPrefs({ collapsed });
    },
    setCollapsed(ids, value) {
      const collapsed = { ...get().collapsed };
      for (const id of ids) collapsed[id] = value;
      get().setPrefs({ collapsed });
    },
    setHotkey(h) {
      set({ hotkey: h });
    },
    requestReveal(id) {
      set((s) => ({ reveal: { id, nonce: (s.reveal?.nonce ?? 0) + 1 } }));
    },
  };
});

/** Apply a theme preference to <html> and follow the OS when `system`. */
export function applyTheme(theme: Theme): () => void {
  const root = document.documentElement;
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  const apply = () => {
    const dark = theme === "dark" || (theme === "system" && mq.matches);
    // DOM-only on purpose: Window.setTheme() also flips WebView2's
    // prefers-color-scheme, and "system" would then resolve to the last forced
    // theme instead of the OS one.
    root.classList.toggle("dark", dark);
  };
  apply();
  mq.addEventListener("change", apply);
  return () => mq.removeEventListener("change", apply);
}
