import * as RadixDialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type * as React from "react";
import { cn } from "../../lib/utils";
import { IconButton } from "./button";

export const Dialog = RadixDialog.Root;
export const DialogTrigger = RadixDialog.Trigger;
export const DialogClose = RadixDialog.Close;

export function DialogContent({
  className,
  children,
  hideClose,
  ...props
}: RadixDialog.DialogContentProps & { hideClose?: boolean }) {
  return (
    <RadixDialog.Portal>
      <RadixDialog.Overlay className="fixed inset-0 z-40 bg-black/30 data-[state=open]:animate-overlay-in data-[state=closed]:animate-overlay-out dark:bg-black/50" />
      <RadixDialog.Content
        className={cn(
          "fixed left-1/2 top-[12vh] z-50 w-[92vw] max-w-lg -translate-x-1/2 rounded-xl border border-line bg-bg p-0 shadow-dialog outline-none data-[state=open]:animate-pop-in data-[state=closed]:animate-pop-out",
          className,
        )}
        {...props}
      >
        {children}
        {!hideClose && (
          <RadixDialog.Close asChild>
            <IconButton label="Close (Esc)" className="absolute right-3 top-3">
              <X />
            </IconButton>
          </RadixDialog.Close>
        )}
      </RadixDialog.Content>
    </RadixDialog.Portal>
  );
}

export function DialogHeader({
  title,
  description,
  className,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("px-5 pb-3 pt-5", className)}>
      <RadixDialog.Title className="text-[15px] font-semibold text-ink">{title}</RadixDialog.Title>
      {description ? (
        <RadixDialog.Description className="mt-1 text-xs text-ink-2">{description}</RadixDialog.Description>
      ) : null}
    </div>
  );
}

export function DialogBody({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("px-5", className)} {...props} />;
}

export function DialogFooter({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("flex items-center justify-end gap-2 px-5 py-4", className)} {...props} />;
}
