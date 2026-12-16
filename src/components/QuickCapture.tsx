import * as RadixDialog from "@radix-ui/react-dialog";
import { useEffect, useRef } from "react";
import { quickCaptureInput } from "../lib/nl";
import { errorMessage } from "../lib/utils";
import { revealTask } from "../store/navigation";
import { useTasks } from "../store/tasks";
import { useUi } from "../store/ui";
import { CaptureForm } from "./CaptureForm";
import { toast } from "./Toaster";
import { Dialog, DialogContent } from "./ui/dialog";

export function QuickCapture() {
  const open = useUi((s) => s.captureOpen);
  const setOpen = (v: boolean) => useUi.setState({ captureOpen: v });
  const create = useTasks((s) => s.create);

  // Revealed once the dialog's close animation releases its focus trap; opening
  // the task row earlier would let the trap pull focus back into the input.
  const revealOnClose = useRef<string | null>(null);

  useEffect(() => {
    if (!open) return;
    revealOnClose.current = null;
  }, [open]);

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
        <CaptureForm
          onSubmit={async (parsed) => {
            const t = await create(quickCaptureInput(parsed));
            revealOnClose.current = t.id;
            setOpen(false);
            toast("Added", { description: t.title });
          }}
          onClose={() => setOpen(false)}
          onError={(e) => toast.error("Couldn't add task", { description: errorMessage(e) })}
        />
      </DialogContent>
    </Dialog>
  );
}
