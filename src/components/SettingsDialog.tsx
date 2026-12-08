import {
  Bot,
  Check,
  ChevronDown,
  Download,
  Keyboard,
  KeyRound,
  Loader2,
  Palette,
  Plug,
  RefreshCw,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../lib/api";
import type { ApiKeyStatus, LlmConfig, Settings, Theme } from "../lib/types";
import { cn } from "../lib/utils";
import { useUi } from "../store/ui";
import { useUpdate } from "../store/update";
import { SegmentedControl } from "./SegmentedControl";
import { toast } from "./Toaster";
import { Button, IconButton } from "./ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader } from "./ui/dialog";
import { Field } from "./ui/field";
import { HotkeyInput } from "./ui/hotkey-input";
import { Input } from "./ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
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
    id: "ai",
    label: "AI provider",
    icon: Bot,
    hint: "Saved for upcoming AI features. Keys go to your OS keychain.",
  },
  {
    id: "updates",
    label: "Updates",
    icon: RefreshCw,
    hint: "Checks GitHub Releases; nothing installs without a click.",
  },
] as const;

type SettingsPage = (typeof PAGES)[number]["id"];

/** Loopback check that does not treat `https://evil.test/?localhost` as local. */
const LOCAL_URL =
  /^https?:\/\/(?:[^/@]+@)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?(?:[/?#]|$)/i;
const isLocalUrl = (url: string) => LOCAL_URL.test(url.trim());

export function SettingsDialog() {
  const open = useUi((s) => s.settingsOpen);
  const setOpen = (v: boolean) => useUi.setState({ settingsOpen: v });

  const [settings, setSettings] = useState<Settings | null>(null);
  const [page, setPage] = useState<SettingsPage>("appearance");
  // Last settings known to be on disk, so a theme click can persist only the
  // theme without committing half-edited LLM/hotkey fields.
  const savedRef = useRef<Settings | null>(null);
  const [presets, setPresets] = useState<LlmConfig[]>([]);
  const [keyStatus, setKeyStatus] = useState<ApiKeyStatus | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  // Only the newest `/models` answer may land; a preset switch can leave an
  // older request in flight.
  const probeSeq = useRef(0);
  const [saving, setSaving] = useState(false);
  const update = useUpdate((s) => s.view);
  const [updateBusy, setUpdateBusy] = useState<"check" | "install" | null>(null);

  // Probe `/models` with the config/key at hand. A blank model field takes the
  // first listed model, so a fresh local preset is usable without typing.
  const probeModels = useCallback(async (cfg: LlmConfig, keyOverride?: string) => {
    const id = ++probeSeq.current;
    setModelsLoading(true);
    setModelsError(null);
    try {
      const list = await api.listModels(cfg, keyOverride);
      if (id !== probeSeq.current) return;
      setModels(list);
      const first = list[0];
      if (first) {
        setSettings((s) => (s && !s.llm.model.trim() ? { ...s, llm: { ...s.llm, model: first } } : s));
      }
    } catch (e) {
      if (id === probeSeq.current) setModelsError(String(e));
    } finally {
      if (id === probeSeq.current) setModelsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setApiKey("");
    setTestResult(null);
    setModels([]);
    setModelsError(null);
    useUpdate.getState().load();
    Promise.all([api.getSettings(), api.llmPresets(), api.apiKeyStatus()])
      .then(([s, p, k]) => {
        if (cancelled) return;
        savedRef.current = s;
        setSettings(s);
        setPresets(p);
        setKeyStatus(k);
        // Saved key or a local server: the list can be ready before the user
        // asks for it. Failures stay quiet until the picker is opened.
        if (k.configured || isLocalUrl(s.llm.baseUrl)) void probeModels(s.llm);
      })
      .catch((e) => {
        if (!cancelled) toast.error("Couldn't load settings", { description: String(e) });
      });
    return () => {
      cancelled = true;
      probeSeq.current += 1;
    };
  }, [open, probeModels]);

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
  const isLocal = isLocalUrl(settings?.llm.baseUrl ?? "");
  const provider = settings?.llm.provider;
  const probeCurrent = (keyOverride?: string) => {
    if (settings) void probeModels(settings.llm, keyOverride);
  };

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
      setModels([]);
      setModelsError(null);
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

  const currentPage = PAGES.find((p) => p.id === page) ?? PAGES[0];

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-w-2xl">
        <DialogHeader
          title="Settings"
          description="Preferences are stored locally. API keys live in your OS keychain."
        />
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

            {page === "ai" ? (
              <>
                <div>
                  <span className="mb-1 block text-xs font-medium text-ink-2">Provider</span>
                  <div className="flex flex-wrap gap-1.5">
                    {presets.map((p) => {
                      const active =
                        settings?.llm.baseUrl === p.baseUrl && settings?.llm.provider === p.provider;
                      return (
                        <button
                          key={p.label}
                          type="button"
                          onClick={() => {
                            const next = { ...p, model: p.model || settings?.llm.model || "" };
                            patchLlm(next);
                            setModels([]);
                            setModelsError(null);
                            // A key typed for a hosted provider must not travel to a
                            // loopback server when switching to Ollama/LM Studio.
                            const typedKey = isLocalUrl(next.baseUrl)
                              ? undefined
                              : apiKey.trim() || undefined;
                            if (typedKey || isLocalUrl(next.baseUrl)) {
                              void probeModels(next, typedKey);
                            } else if (next.provider === settings?.llm.provider) {
                              if (keyStatus?.configured) void probeModels(next);
                            } else {
                              // Check the newly selected provider's keychain status
                              // instead of trusting the previous provider's `keyStatus`.
                              const seq = ++probeSeq.current;
                              void api
                                .apiKeyStatus(next.provider)
                                .then((k) => {
                                  if (seq === probeSeq.current && k.configured) void probeModels(next);
                                })
                                .catch(() => {});
                            }
                          }}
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
                </div>
                <div className="mt-3 space-y-3">
                  <Field
                    label="Model"
                    hint={
                      modelsError ? (
                        <span className="text-danger">{modelsError}</span>
                      ) : models.length ? (
                        `${models.length} models available — type one or browse the list.`
                      ) : (
                        "Type a model id, or browse the endpoint's list."
                      )
                    }
                  >
                    <ModelPicker
                      value={settings?.llm.model ?? ""}
                      models={models}
                      loading={modelsLoading}
                      error={modelsError}
                      onChange={(model) => patchLlm({ model })}
                      onProbe={() => probeCurrent(apiKey.trim() || undefined)}
                    />
                  </Field>
                  <Field label="Base URL" hint={isLocal ? "Local server — no API key needed." : undefined}>
                    <Input
                      value={settings?.llm.baseUrl ?? ""}
                      onChange={(e) => {
                        patchLlm({ baseUrl: e.target.value });
                        // The loaded ids belong to the old endpoint.
                        setModels([]);
                        setModelsError(null);
                      }}
                      placeholder="https://api.openai.com/v1"
                    />
                  </Field>
                  <Field
                    label="API key"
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
                          onBlur={() => {
                            if (apiKey.trim() && !modelsLoading) probeCurrent(apiKey.trim());
                          }}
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
                      "mt-2 flex items-start gap-2 rounded-md px-2.5 py-2 text-[12px] animate-fade-up",
                      testResult.ok ? "bg-success-soft text-success" : "bg-danger-soft text-danger",
                    )}
                  >
                    {testResult.ok ? <Check className="mt-0.5 size-3.5 shrink-0" /> : null}
                    <span>{testResult.msg}</span>
                  </div>
                ) : null}
              </>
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

/**
 * Model field with a searchable picker over the endpoint's `/models` answer.
 * Free text stays possible: some gateways list nothing, or list a different
 * id than a completion expects.
 */
function ModelPicker({
  value,
  models,
  loading,
  error,
  onChange,
  onProbe,
}: {
  value: string;
  models: string[];
  loading: boolean;
  error: string | null;
  onChange: (model: string) => void;
  onProbe: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? models.filter((m) => m.toLowerCase().includes(q)) : models;
  }, [models, query]);

  return (
    <div className="flex gap-2">
      <Input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="gpt-4o-mini"
        autoComplete="off"
        spellCheck={false}
      />
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) {
            setQuery("");
            if (!models.length && !loading) onProbe();
          }
        }}
      >
        <PopoverTrigger asChild>
          <Button variant="outline" className="shrink-0">
            {loading ? <Loader2 className="animate-spin" /> : <ChevronDown />}
            Browse
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-80 p-0">
          <div className="flex items-center gap-2 border-b border-line p-2">
            <Input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={models.length ? `Search ${models.length} models…` : "Search models…"}
              className="h-7"
              spellCheck={false}
            />
            <IconButton label="Refresh models" onClick={onProbe} disabled={loading}>
              <RefreshCw className={cn(loading && "animate-spin")} />
            </IconButton>
          </div>
          <div className="max-h-60 overflow-y-auto p-1">
            {loading && !models.length ? (
              <div className="flex items-center gap-2 px-2 py-3 text-[12px] text-ink-2">
                <Loader2 className="size-3.5 animate-spin text-accent" /> Asking the provider…
              </div>
            ) : null}
            {error && !loading ? (
              <div className="px-2 py-2 text-[11.5px] leading-relaxed text-danger">{error}</div>
            ) : null}
            {!loading && !error && filtered.length === 0 ? (
              <div className="px-2 py-3 text-[12px] text-muted">
                {models.length ? "No model matches." : "No models loaded."}
              </div>
            ) : null}
            {filtered.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => {
                  onChange(m);
                  setOpen(false);
                }}
                className={cn(
                  "focus-ring flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px]",
                  m === value ? "bg-accent-soft text-accent-ink" : "text-ink-2 hover:bg-hover hover:text-ink",
                )}
              >
                <Check className={cn("size-3.5 shrink-0", m === value ? "text-accent" : "invisible")} />
                <span className="truncate">{m}</span>
              </button>
            ))}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
