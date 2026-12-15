import { Download, Keyboard, Loader2, Palette, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import type { Settings, Theme } from "../lib/types";
import { cn } from "../lib/utils";
import { useUi } from "../store/ui";
import { useUpdate } from "../store/update";
import { SegmentedControl } from "./SegmentedControl";
import { toast } from "./Toaster";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader } from "./ui/dialog";
import { Field } from "./ui/field";
import { HotkeyInput } from "./ui/hotkey-input";
import { Switch } from "./ui/switch";

const THEMES: { id: Theme; label: string }[] = [
  { id: "system", label: "System" },
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
];

const PAGES = [
  {
    id: "appearance",
    label: "Appearance",
    icon: Palette,
    hint: "Theme and window behaviour.",
  },
  {
    id: "capture",
    label: "Quick capture",
    icon: Keyboard,
    hint: "The shortcut that opens capture from anywhere.",
  },
  {
    id: "updates",
    label: "Updates",
    icon: RefreshCw,
    hint: "Checks GitHub Releases; nothing installs without a click.",
  },
] as const;

type SettingsPage = (typeof PAGES)[number]["id"];

export function SettingsDialog() {
  const open = useUi((s) => s.settingsOpen);
  const setOpen = (v: boolean) => useUi.setState({ settingsOpen: v });

  const [settings, setSettings] = useState<Settings | null>(null);
  const [page, setPage] = useState<SettingsPage>("appearance");
  // Last settings known to be on disk, so a theme click can persist only the
  // theme without committing half-edited hotkey fields.
  const savedRef = useRef<Settings | null>(null);
  const [saving, setSaving] = useState(false);
  const update = useUpdate((s) => s.view);
  const [updateBusy, setUpdateBusy] = useState<"check" | "install" | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    useUpdate.getState().load();
    api
      .getSettings()
      .then((s) => {
        if (cancelled) return;
        savedRef.current = s;
        setSettings(s);
      })
      .catch((e) => {
        if (!cancelled) toast.error("Couldn't load settings", { description: String(e) });
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const patch = (p: Partial<Settings>) => setSettings((s) => (s ? { ...s, ...p } : s));

  // Appearance changes apply immediately: waiting for Save reads as "the theme
  // setting does nothing", and the boot script needs the value in localStorage
  // before the window is revealed. Other sections still wait for Save.
  const chooseTheme = (theme: Theme) => {
    if (!settings || settings.theme === theme) return;
    const base = savedRef.current ?? settings;
    patch({ theme });
    useUi.getState().setPrefs({ theme });
    void api
      .saveSettings({ ...base, theme })
      .then((saved) => {
        savedRef.current = saved;
      })
      .catch((e) => {
        patch({ theme: base.theme });
        useUi.getState().setPrefs({ theme: base.theme });
        toast.error("Couldn't save the theme", { description: String(e) });
      });
  };

  const checkUpdates = async () => {
    setUpdateBusy("check");
    try {
      await api.checkForUpdates();
    } catch (e) {
      toast.error("Couldn't check for updates", { description: String(e) });
    } finally {
      setUpdateBusy(null);
    }
  };

  const installUpdate = async () => {
    setUpdateBusy("install");
    try {
      // The installer stops Taskbud at its replace step; the event stream
      // reports "installing" in the meantime.
      await api.installUpdate();
    } catch (e) {
      toast.error("Couldn't start the update", { description: String(e) });
    } finally {
      setUpdateBusy(null);
    }
  };

  const save = async () => {
    if (!settings) return;
    setSaving(true);
    try {
      const saved = await api.saveSettings(settings);
      savedRef.current = saved;
      setSettings(saved);
      useUi.getState().setPrefs({ theme: saved.theme });
      useUi.getState().setHotkey(saved.hotkey);
      toast("Settings saved");
      setOpen(false);
    } catch (e) {
      toast.error("Couldn't save settings", { description: String(e) });
    } finally {
      setSaving(false);
    }
  };

  const currentPage = PAGES.find((p) => p.id === page) ?? PAGES[0];

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-w-2xl">
        <DialogHeader title="Settings" description="Preferences are stored locally." />
        <div className="flex h-[400px] max-h-[58vh] border-t border-line">
          <nav aria-label="Settings sections" className="w-40 shrink-0 space-y-0.5 border-r border-line p-2">
            {PAGES.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setPage(id)}
                aria-current={page === id ? "page" : undefined}
                className={cn(
                  "focus-ring flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-[12.5px] font-medium transition-[color,background-color,transform] duration-150 active:scale-[0.98]",
                  page === id ? "bg-active text-ink" : "text-ink-2 hover:bg-hover hover:text-ink",
                )}
              >
                <Icon className="size-4 shrink-0" />
                {label}
              </button>
            ))}
          </nav>

          <div key={page} className="min-w-0 flex-1 overflow-y-auto p-4 animate-fade-up">
            <div className="mb-4">
              <h3 className="text-[13px] font-semibold text-ink">{currentPage.label}</h3>
              <p className="mt-0.5 text-[11.5px] text-muted">{currentPage.hint}</p>
            </div>

            {page === "appearance" ? (
              <div className="flex items-center gap-2">
                <SegmentedControl
                  value={settings?.theme ?? "system"}
                  options={THEMES}
                  onChange={chooseTheme}
                  ariaLabel="Theme"
                  buttonClassName="h-7 px-3 text-[12.5px]"
                />
                <div className="ml-auto flex items-center gap-2 text-[12.5px] text-ink-2">
                  <span>Close to tray</span>
                  <Switch
                    checked={settings?.closeToTray ?? true}
                    onChange={(v) => patch({ closeToTray: v })}
                    label="Close to tray"
                  />
                </div>
              </div>
            ) : null}

            {page === "capture" ? (
              <Field
                label="Global hotkey"
                hint="Click and press the keys. Works even when Taskbud is in the background."
              >
                <HotkeyInput value={settings?.hotkey ?? ""} onChange={(hotkey) => patch({ hotkey })} />
              </Field>
            ) : null}

            {page === "updates" ? (
              // One row: version, status and the actions share the height of a
              // button. Long status messages truncate instead of wrapping.
              <div className="flex items-center gap-2 rounded-lg border border-line py-1.5 pl-3 pr-2">
                <div className="flex min-w-0 flex-1 items-baseline gap-2">
                  <span className="shrink-0 text-[12.5px] font-medium text-ink">
                    Taskbud v{update?.current ?? "…"}
                  </span>
                  <span
                    className={cn(
                      "min-w-0 truncate text-[11.5px]",
                      update?.state === "install_failed" ? "text-danger" : "text-muted",
                    )}
                    title={update?.status ?? undefined}
                  >
                    {update?.status ?? "Check GitHub for a newer release."}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {update?.install ? (
                    <Button
                      variant="primary"
                      size="sm"
                      className="h-7"
                      onClick={() => void installUpdate()}
                      disabled={!update.install.enabled || updateBusy !== null}
                    >
                      {update.state === "installing" ? <Loader2 className="animate-spin" /> : <Download />}
                      {update.install.label}
                    </Button>
                  ) : null}
                  {/* While an update is offered, installing is the action that
                      matters; a second check would only crowd the status line. */}
                  {update?.install ? null : (
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7"
                      onClick={() => void checkUpdates()}
                      disabled={
                        update?.state === "checking" || update?.state === "installing" || updateBusy !== null
                      }
                    >
                      {update?.state === "checking" ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                      {update?.state === "checking" ? "Checking…" : "Check for updates"}
                    </Button>
                  )}
                </div>
              </div>
            ) : null}
          </div>
        </div>
        <DialogFooter className="border-t border-line">
          <Button variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void save()} disabled={!settings || saving}>
            {saving ? <Loader2 className="animate-spin" /> : null}
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
