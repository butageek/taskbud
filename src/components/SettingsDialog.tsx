import { Check, Download, KeyRound, Loader2, Plug, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import type { ApiKeyStatus, LlmConfig, Settings, Theme } from "../lib/types";
import { cn } from "../lib/utils";
import { useUi } from "../store/ui";
import { useUpdate } from "../store/update";
import { toast } from "./Toaster";
import { Button } from "./ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from "./ui/dialog";
import { Field } from "./ui/field";
import { Input } from "./ui/input";
import { Switch } from "./ui/switch";

const THEMES: { id: Theme; label: string }[] = [
  { id: "system", label: "System" },
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
];

export function SettingsDialog() {
  const open = useUi((s) => s.settingsOpen);
  const setOpen = (v: boolean) => useUi.setState({ settingsOpen: v });

  const [settings, setSettings] = useState<Settings | null>(null);
  // Last settings known to be on disk, so a theme click can persist only the
  // theme without committing half-edited LLM/hotkey fields.
  const savedRef = useRef<Settings | null>(null);
  const [presets, setPresets] = useState<LlmConfig[]>([]);
  const [keyStatus, setKeyStatus] = useState<ApiKeyStatus | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const update = useUpdate((s) => s.view);
  const [updateBusy, setUpdateBusy] = useState<"check" | "install" | null>(null);

  useEffect(() => {
    if (!open) return;
    setApiKey("");
    setTestResult(null);
    useUpdate.getState().load();
    Promise.all([api.getSettings(), api.llmPresets(), api.apiKeyStatus()])
      .then(([s, p, k]) => {
        savedRef.current = s;
        setSettings(s);
        setPresets(p);
        setKeyStatus(k);
      })
      .catch((e) => toast.error("Couldn't load settings", { description: String(e) }));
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
  const patchLlm = (p: Partial<LlmConfig>) => setSettings((s) => (s ? { ...s, llm: { ...s.llm, ...p } } : s));
  const isLocal = settings?.llm.baseUrl
    ? /^https?:\/\/(?:[^/@]+@)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?(?:[/?#]|$)/i.test(
        settings.llm.baseUrl.trim(),
      )
    : false;
  const provider = settings?.llm.provider;

  useEffect(() => {
    if (!open || !provider) return;
    let cancelled = false;
    api
      .apiKeyStatus(provider)
      .then((k) => {
        if (!cancelled) setKeyStatus(k);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, provider]);

  const test = async () => {
    if (!settings) return;
    setTesting(true);
    setTestResult(null);
    try {
      const reply = await api.testLlm(settings.llm, apiKey.trim() || undefined);
      setTestResult({ ok: true, msg: `Connected. Model replied: “${reply.slice(0, 60)}”` });
    } catch (e) {
      setTestResult({ ok: false, msg: String(e) });
    } finally {
      setTesting(false);
    }
  };

  const clearKey = async () => {
    if (!settings) return;
    try {
      await api.clearApiKey(settings.llm.provider);
      setApiKey("");
      setKeyStatus(await api.apiKeyStatus(settings.llm.provider));
      toast("API key removed");
    } catch (e) {
      toast.error("Couldn't remove API key", { description: String(e) });
    }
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
      if (apiKey.trim()) await api.setApiKey(apiKey.trim(), saved.llm.provider);
      setSettings(saved);
      useUi.getState().setPrefs({ theme: saved.theme });
      useUi.getState().setHotkey(saved.hotkey);
      setKeyStatus(await api.apiKeyStatus(saved.llm.provider));
      toast("Settings saved");
      setOpen(false);
    } catch (e) {
      toast.error("Couldn't save settings", { description: String(e) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-w-lg">
        <DialogHeader
          title="Settings"
          description="Preferences are stored locally. API keys live in your OS keychain."
        />
        <DialogBody className="max-h-[64vh] space-y-6 overflow-y-auto pb-2">
          <section>
            <h3 className="mb-2 text-[11px] font-medium uppercase tracking-wide text-muted">Appearance</h3>
            <div className="flex items-center gap-2">
              <div className="flex rounded-lg bg-muted-bg p-0.5">
                {THEMES.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => chooseTheme(t.id)}
                    className={cn(
                      "focus-ring h-7 rounded-md px-3 text-[12.5px] font-medium",
                      settings?.theme === t.id ? "bg-raised text-ink shadow-sm" : "text-ink-2 hover:text-ink",
                    )}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
              <label className="ml-auto flex items-center gap-2 text-[12.5px] text-ink-2">
                Close to tray
                <Switch
                  checked={settings?.closeToTray ?? true}
                  onChange={(v) => patch({ closeToTray: v })}
                  label="Close to tray"
                />
              </label>
            </div>
          </section>

          <section>
            <h3 className="mb-2 text-[11px] font-medium uppercase tracking-wide text-muted">AI assistant</h3>
            <div className="mb-3 flex flex-wrap gap-1.5">
              {presets.map((p) => {
                const active = settings?.llm.baseUrl === p.baseUrl && settings?.llm.provider === p.provider;
                return (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => patchLlm({ ...p, model: p.model || settings?.llm.model || "" })}
                    className={cn(
                      "focus-ring h-7 rounded-full border px-2.5 text-[12px] font-medium",
                      active
                        ? "border-accent bg-accent-soft text-accent-ink"
                        : "border-line text-ink-2 hover:border-line-strong hover:text-ink",
                    )}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Provider">
                <select
                  value={settings?.llm.provider}
                  onChange={(e) => patchLlm({ provider: e.target.value })}
                  className="focus-ring h-8 w-full rounded-md border border-line bg-input px-2 text-[13px] text-ink"
                >
                  <option value="openai">OpenAI-compatible</option>
                  <option value="anthropic">Anthropic</option>
                </select>
              </Field>
              <Field label="Model">
                <Input
                  value={settings?.llm.model ?? ""}
                  onChange={(e) => patchLlm({ model: e.target.value })}
                  placeholder="gpt-4o-mini"
                />
              </Field>
              <Field
                label="Base URL"
                className="col-span-2"
                hint={isLocal ? "Local server — no API key needed." : undefined}
              >
                <Input
                  value={settings?.llm.baseUrl ?? ""}
                  onChange={(e) => patchLlm({ baseUrl: e.target.value })}
                  placeholder="https://api.openai.com/v1"
                />
              </Field>
              <Field
                label="API key"
                className="col-span-2"
                hint={
                  keyStatus?.configured
                    ? keyStatus.source === "env"
                      ? "Using the key from your environment variable."
                      : "Saved in your OS keychain. Type a new key to replace it."
                    : isLocal
                      ? "Not required for local servers."
                      : undefined
                }
              >
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <KeyRound className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted" />
                    <Input
                      type="password"
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={keyStatus?.configured ? "••••••••••••••••" : "sk-…"}
                      className="pl-7"
                    />
                  </div>
                  <Button
                    variant="outline"
                    onClick={() => void test()}
                    disabled={testing}
                    className="shrink-0"
                  >
                    {testing ? <Loader2 className="animate-spin" /> : <Plug />}
                    Test
                  </Button>
                  {keyStatus?.source === "keychain" ? (
                    <Button variant="dangerGhost" onClick={() => void clearKey()} className="shrink-0">
                      Clear
                    </Button>
                  ) : null}
                </div>
              </Field>
            </div>
            {testResult ? (
              <div
                className={cn(
                  "mt-2 flex items-start gap-2 rounded-md px-2.5 py-2 text-[12px]",
                  testResult.ok ? "bg-success-soft text-success" : "bg-danger-soft text-danger",
                )}
              >
                {testResult.ok ? <Check className="mt-0.5 size-3.5 shrink-0" /> : null}
                <span>{testResult.msg}</span>
              </div>
            ) : null}
          </section>

          <section>
            <h3 className="mb-2 text-[11px] font-medium uppercase tracking-wide text-muted">Updates</h3>
            {/* One row: version, status and the actions share the height of a
                button. Long status messages truncate instead of wrapping. */}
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
          </section>

          <section>
            <h3 className="mb-2 text-[11px] font-medium uppercase tracking-wide text-muted">Quick capture</h3>
            <Field
              label="Global hotkey"
              hint="Works even when Taskbud is in the background. Syntax: Ctrl+Shift+Space, Alt+Q, CmdOrControl+K…"
            >
              <Input
                value={settings?.hotkey ?? ""}
                onChange={(e) => patch({ hotkey: e.target.value })}
                className="font-mono"
              />
            </Field>
          </section>
        </DialogBody>
        <DialogFooter>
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
