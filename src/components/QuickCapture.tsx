import * as RadixDialog from "@radix-ui/react-dialog";
import { CornerDownLeft, Inbox, Sparkles, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { formatDue } from "../lib/dates";
import { parseQuickText } from "../lib/nl";
import { PRIORITY_LABEL, type Priority } from "../lib/types";
import { revealTask } from "../store/navigation";
import { useTask } from "../store/selectors";
import { useTasks } from "../store/tasks";
import { useUi } from "../store/ui";
import { AnimatedCount } from "./AnimatedCount";
import { PriorityFlag } from "./StatusIcon";
import { toast } from "./Toaster";
import { Dialog, DialogContent } from "./ui/dialog";
import { Kbd } from "./ui/kbd";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";

const NONE = "__none__";

export function QuickCapture() {
  const open = useUi((s) => s.captureOpen);
  const setOpen = (v: boolean) => useUi.setState({ captureOpen: v });
  const hotkey = useUi((s) => s.hotkey);
  const selectedId = useUi((s) => s.selectedId);
  const selected = useTask(selectedId);
  const selectedParent = useTask(selected?.parentId);
  const create = useTasks((s) => s.create);

  const [text, setText] = useState("");
  const [parentChoice, setParentChoice] = useState<string>(NONE);
  const [added, setAdded] = useState(0);
  const [busy, setBusy] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-evaluate only when the dialog opens
  useEffect(() => {
    if (!open) return;
    setText("");
    setAdded(0);
    setParentChoice(selected && selected.status !== "done" ? selected.id : NONE);
  }, [open]);

  const parsed = useMemo(() => parseQuickText(text), [text]);
  const parentId = parentChoice === NONE ? null : parentChoice;
  const canAdd = parsed.title.trim().length > 0 && !busy;

  const submit = async () => {
    if (!canAdd) return;
    setBusy(true);
    try {
      const t = await create({
        parentId,
        title: parsed.title.trim(),
        dueDate: parsed.dueDate,
        priority: (parsed.priority ?? 0) as Priority,
      });
      setAdded((n) => n + 1);
      setText("");
      toast("Added", {
        description: t.title,
        action: { label: "View", onClick: () => revealTask(t.id, { view: "list" }) },
      });
    } catch (e) {
      toast.error("Couldn't add task", { description: String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        hideClose
        aria-describedby={undefined}
        className="top-[22vh] max-w-xl translate-y-0 overflow-hidden p-0"
      >
        <RadixDialog.Title className="sr-only">Quick capture</RadixDialog.Title>
        <div className="flex items-center gap-2.5 border-b border-line px-4 py-3">
          <span className="flex size-7 items-center justify-center rounded-md bg-ink text-bg">
            <Sparkles className="size-3.5" />
          </span>
          <input
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void submit();
              }
            }}
            placeholder="What needs doing?  e.g. Call the bank tomorrow !high"
            className="h-8 flex-1 bg-transparent text-[14px] outline-none placeholder:text-muted"
            spellCheck={false}
          />
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="focus-ring flex size-6 items-center justify-center rounded text-muted hover:bg-hover hover:text-ink"
            aria-label="Close"
          >
            <X className="size-4" />
          </button>
        </div>
        <div className="flex min-h-[44px] flex-wrap items-center gap-2 px-4 py-2.5 text-[12px] text-ink-2">
          {parsed.title.trim() ? (
            <>
              {parsed.dueDate ? (
                <span
                  key={parsed.dueDate}
                  className="inline-flex items-center gap-1.5 rounded-md bg-muted-bg px-2 py-1 animate-chip-in"
                >
                  <span className="size-1.5 rounded-full" style={{ background: "var(--info)" }} />
                  Due {formatDue(parsed.dueDate)}
                </span>
              ) : null}
              {parsed.priority ? (
                <span
                  key={parsed.priority}
                  className="inline-flex items-center gap-1.5 rounded-md bg-muted-bg px-2 py-1 animate-chip-in"
                >
                  <PriorityFlag priority={parsed.priority} />
                  {PRIORITY_LABEL[parsed.priority]}
                </span>
              ) : null}
              <span className="inline-flex items-center gap-1.5 rounded-md bg-muted-bg px-2 py-1 animate-chip-in">
                <Inbox className="size-3" />
                <Select value={parentChoice} onValueChange={setParentChoice}>
                  <SelectTrigger
                    size="sm"
                    className="h-auto w-auto gap-1 border-0 bg-transparent px-0 py-0 text-[12px] text-ink-2 focus-visible:ring-0"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>Top level</SelectItem>
                    {selected ? (
                      <SelectItem value={selected.id}>Under: {selected.title.slice(0, 40)}</SelectItem>
                    ) : null}
                    {selectedParent ? (
                      <SelectItem value={selectedParent.id}>
                        Under: {selectedParent.title.slice(0, 40)}
                      </SelectItem>
                    ) : null}
                  </SelectContent>
                </Select>
              </span>
            </>
          ) : (
            <span className="text-muted">
              Tips: “tomorrow”, “fri”, “in 2 weeks”, “aug 15” for dates · “!high !medium !low” for priority
            </span>
          )}
        </div>
        <div className="flex items-center gap-3 border-t border-line px-4 py-2 text-[11px] text-muted">
          <span className="flex items-center gap-1">
            <Kbd>
              <CornerDownLeft className="size-3" />
            </Kbd>
            add & keep capturing
          </span>
          <span className="flex items-center gap-1">
            <Kbd>Esc</Kbd> close
          </span>
          <span className="ml-auto">
            {added ? (
              <>
                <AnimatedCount value={added} className="tnum font-medium text-ink-2" /> added this session
              </>
            ) : (
              `Press ${hotkey} anywhere`
            )}
          </span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
