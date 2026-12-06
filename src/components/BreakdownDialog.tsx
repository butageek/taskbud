import { AlertCircle, ArrowRight, Loader2, Settings, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api } from "../lib/api";
import { parseMinutes } from "../lib/dates";
import type { AiBreakdown, Task } from "../lib/types";
import { cn } from "../lib/utils";
import { revealTask } from "../store/navigation";
import { useChildren, useTask } from "../store/selectors";
import { useTasks } from "../store/tasks";
import { useUi } from "../store/ui";
import { toast } from "./Toaster";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from "./ui/dialog";
import { Input, Textarea } from "./ui/input";

interface Item {
  title: string;
  notes: string;
  estimate: string;
  include: boolean;
}

export function BreakdownDialog() {
  const req = useUi((s) => s.breakdown);
  const close = () => useUi.getState().closeBreakdown();
  const target = useTask(req?.parentId);
  const targetChildren = useChildren(req?.parentId);
  const siblings = useChildren(target?.parentId);
  const create = useTasks((s) => s.create);
  const select = useUi((s) => s.select);

  const [text, setText] = useState("");
  const [title, setTitle] = useState("");
  const [items, setItems] = useState<Item[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    if (!req) return;
    setText(req.text ?? "");
    setTitle("");
    setItems([]);
    setError(null);
  }, [req]);

  const open = Boolean(req);

  const context = useMemo(() => {
    if (!target) return null;
    const lines = (targetChildren.length ? targetChildren : siblings).map((t) => `- ${t.title}`);
    return lines.length ? lines.join("\n") : null;
  }, [target, targetChildren, siblings]);

  const generate = async () => {
    const input = text.trim();
    if (!input) return;
    setLoading(true);
    setError(null);
    try {
      const r: AiBreakdown = await api.aiBreakdown(input, context);
      setTitle(target ? target.title : r.title);
      setItems(
        r.subtasks.map((s) => ({
          title: s.title,
          notes: s.notes ?? "",
          estimate: s.estimateMinutes ? String(s.estimateMinutes) : "",
          include: true,
        })),
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };

  const add = async () => {
    if (!title.trim() && !target) return;
    const chosen = items.filter((i) => i.include && i.title.trim());
    if (!chosen.length) return;
    setAdding(true);
    try {
      let parent: Task;
      if (target) {
        parent = target;
      } else {
        parent = await create({ parentId: null, title: title.trim() });
      }
      let last: string | null = targetChildren[targetChildren.length - 1]?.id ?? null;
      for (const it of chosen) {
        const minutes = parseMinutes(it.estimate);
        const created = await create({
          parentId: parent.id,
          title: it.title.trim(),
          notes: it.notes.trim() || undefined,
          estimateMinutes: minutes === undefined ? undefined : minutes,
          afterId: last,
        });
        last = created.id;
      }
      useUi.getState().setCollapsed([parent.id], false);
      toast(
        target
          ? `Added ${chosen.length} subtasks`
          : `Created "${parent.title}" with ${chosen.length} subtasks`,
        {
          action: { label: "View", onClick: () => revealTask(parent.id, { view: "list" }) },
        },
      );
      select(parent.id);
      close();
    } catch (e) {
      toast.error("Couldn't add tasks", { description: String(e) });
    } finally {
      setAdding(false);
    }
  };

  const needsSettings =
    error && /configured|API key|HTTP 401|HTTP 403|HTTP 404|localhost|127\.0\.0\.1/i.test(error);

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-w-xl">
        <DialogHeader
          title={target ? "Break down with AI" : "Break down with AI"}
          description={
            target
              ? `Subtasks will be added under “${target.title}”.`
              : "Describe a goal — AI drafts the main task and subtasks. You decide what to keep."
          }
        />
        <DialogBody className="space-y-3">
          <div className="flex gap-2">
            <Textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  void generate();
                }
              }}
              placeholder={
                target
                  ? "Add context or extra requirements… (e.g. focus on the first week)"
                  : "e.g. Launch the landing page for our beta"
              }
              className="autogrow min-h-[64px]"
              disabled={loading}
            />
            <Button
              variant="primary"
              onClick={() => void generate()}
              disabled={loading || !text.trim()}
              className="h-9 self-end"
            >
              {loading ? <Loader2 className="animate-spin" /> : <Sparkles />}
              {items.length ? "Regenerate" : "Generate"}
            </Button>
          </div>

          {error ? (
            <div className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger-soft p-3 text-[12.5px] text-danger">
              <AlertCircle className="mt-0.5 size-4 shrink-0" />
              <div className="flex-1">{error}</div>
              {needsSettings ? (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 shrink-0"
                  onClick={() => {
                    close();
                    useUi.setState({ settingsOpen: true });
                  }}
                >
                  <Settings /> Settings
                </Button>
              ) : null}
            </div>
          ) : null}

          {loading ? (
            <div className="flex items-center gap-2 py-6 text-[13px] text-ink-2">
              <Loader2 className="size-4 animate-spin text-accent" /> Thinking…
            </div>
          ) : null}

          {items.length ? (
            <div className="animate-fade-in">
              {!target ? (
                <label className="block">
                  <span className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-muted">
                    Main task
                  </span>
                  <Input
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    className="h-8 font-medium"
                  />
                </label>
              ) : null}
              <div className="mb-1 mt-3 flex items-center gap-1 text-[11px] font-medium uppercase tracking-wide text-muted">
                Subtasks
                <span className="ml-auto normal-case tracking-normal">
                  {items.filter((i) => i.include).length} of {items.length}
                </span>
              </div>
              <ul className="space-y-1">
                {items.map((it, i) => (
                  <li
                    key={i}
                    className={cn(
                      "group flex items-start gap-2.5 rounded-lg border border-line p-2",
                      !it.include && "opacity-50",
                    )}
                  >
                    <Checkbox
                      checked={it.include}
                      onChange={(v) =>
                        setItems((arr) => arr.map((x, k) => (k === i ? { ...x, include: v } : x)))
                      }
                      className="mt-1"
                      label="Include"
                    />
                    <div className="min-w-0 flex-1">
                      <input
                        value={it.title}
                        onChange={(e) =>
                          setItems((arr) =>
                            arr.map((x, k) => (k === i ? { ...x, title: e.target.value } : x)),
                          )
                        }
                        className="w-full bg-transparent text-[13px] font-medium text-ink outline-none"
                      />
                      <input
                        value={it.notes}
                        onChange={(e) =>
                          setItems((arr) =>
                            arr.map((x, k) => (k === i ? { ...x, notes: e.target.value } : x)),
                          )
                        }
                        placeholder="Add a note…"
                        className="w-full bg-transparent text-[12px] text-ink-2 outline-none placeholder:text-faint"
                      />
                    </div>
                    <input
                      value={it.estimate}
                      onChange={(e) =>
                        setItems((arr) =>
                          arr.map((x, k) => (k === i ? { ...x, estimate: e.target.value } : x)),
                        )
                      }
                      placeholder="1h"
                      className="tnum w-12 rounded bg-transparent text-right text-[11.5px] text-ink-2 outline-none placeholder:text-faint"
                      title="Estimate (e.g. 30m, 1h)"
                    />
                    <button
                      type="button"
                      onClick={() => setItems((arr) => arr.filter((_, k) => k !== i))}
                      className="focus-ring mt-0.5 flex size-6 items-center justify-center rounded text-faint opacity-0 hover:bg-danger-soft hover:text-danger group-hover:opacity-100"
                      aria-label="Remove"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={() => void add()}
            disabled={!items.some((i) => i.include) || adding || (!target && !title.trim())}
          >
            {adding ? <Loader2 className="animate-spin" /> : <ArrowRight />}
            {target ? `Add ${items.filter((i) => i.include).length} subtasks` : "Create tasks"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
