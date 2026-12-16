import * as RadixDialog from "@radix-ui/react-dialog";
import { CornerDownLeft, Inbox, Sparkles, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatDue } from "../lib/dates";
import { parseQuickText, quickCaptureInput } from "../lib/nl";
import { PRIORITY_LABEL } from "../lib/types";
import { revealTask } from "../store/navigation";
import { useTasks } from "../store/tasks";
import { useUi } from "../store/ui";
import { PriorityFlag } from "./StatusIcon";
import { toast } from "./Toaster";
import { Dialog, DialogContent } from "./ui/dialog";
import { Kbd } from "./ui/kbd";
export function QuickCapture() {
  const open = useUi((s) => s.captureOpen);
  const setOpen = (v: boolean) => useUi.setState({ captureOpen: v });
  const hotkey = useUi((s) => s.hotkey);
  const create = useTasks((s) => s.create);

  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  // Revealed once the dialog's close animation releases its focus trap; opening
  // the task row earlier would let the trap pull focus back into the input.
  const revealOnClose = useRef<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setText("");
    revealOnClose.current = null;
  }, [open]);

  const parsed = useMemo(() => parseQuickText(text), [text]);
  const canAdd = parsed.title.trim().length > 0 && !busy;

  const submit = async () => {
    if (!canAdd) return;
    setBusy(true);
    try {
      const t = await create(quickCaptureInput(parsed));
      revealOnClose.current = t.id;
      setOpen(false);
      toast("Added", { description: t.title });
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
        onCloseAutoFocus={(e) => {
          const id = revealOnClose.current;
          if (!id) return;
          revealOnClose.current = null;
          e.preventDefault();
          revealTask(id);
        }}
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
                Top level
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
            add & open task
          </span>
          <span className="flex items-center gap-1">
            <Kbd>Esc</Kbd> close
          </span>
          <span className="ml-auto">Press {hotkey} anywhere</span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
