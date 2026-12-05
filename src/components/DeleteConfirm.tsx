import { Trash2 } from "lucide-react";
import { count } from "../lib/utils";
import { useDescendants, useTask } from "../store/selectors";
import { useTasks } from "../store/tasks";
import { useUi } from "../store/ui";
import { toast } from "./Toaster";
import { Button } from "./ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from "./ui/dialog";

export function DeleteConfirm() {
  const id = useUi((s) => s.deleteRequest);
  const task = useTask(id);
  const descendants = useDescendants(id);
  const remove = useTasks((s) => s.remove);
  const select = useUi((s) => s.select);
  const close = () => useUi.setState({ deleteRequest: null });

  return (
    <Dialog open={Boolean(id && task)} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-w-sm">
        <DialogHeader title="Delete task?" description="This can't be undone." />
        <DialogBody className="text-[13px] text-ink-2">
          <span className="font-medium text-ink">{task?.title}</span> and{" "}
          {count(descendants.length, "subtask")} will be removed.
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button
            variant="danger"
            onClick={() => {
              if (!task) return;
              const title = task.title;
              void remove(task.id).then((ids) => {
                toast("Deleted", { description: `${title} (${count(ids.length, "task")})` });
              });
              if (
                useUi.getState().selectedId &&
                descendants.some((d) => d.id === useUi.getState().selectedId)
              )
                select(null);
              if (useUi.getState().selectedId === task.id) select(null);
              close();
            }}
          >
            <Trash2 /> Delete {descendants.length > 0 ? `${descendants.length + 1} tasks` : "task"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
