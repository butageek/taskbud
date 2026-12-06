import { create } from "zustand";
import { api } from "../lib/api";
import type { UpdateView } from "../lib/types";

interface UpdateStore {
  /** The last state the shell reported; `null` until the first answer. */
  view: UpdateView | null;
  /** Fetch the current state (boot, and whenever Settings opens). Best-effort. */
  load: () => Promise<void>;
  /** Apply a `taskbud:update` event. */
  setView: (view: UpdateView) => void;
}

export const useUpdate = create<UpdateStore>((set) => ({
  view: null,
  async load() {
    try {
      set({ view: await api.getUpdateState() });
    } catch {
      // The updater is best-effort; a backend hiccup leaves the last view in
      // place and the dialog still offers "Check for updates".
    }
  },
  setView(view) {
    set({ view });
  },
}));

/** True when the Settings button should carry a dot. */
export const updateNeedsAttention = (view: UpdateView | null): boolean =>
  view?.state === "available" || view?.state === "install_failed";
