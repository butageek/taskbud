import * as RadixSelect from "@radix-ui/react-select";
import { Check, ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../../lib/utils";

export const Select = RadixSelect.Root;
export const SelectValue = RadixSelect.Value;

export function SelectTrigger({
  className,
  children,
  size = "md",
  ...props
}: RadixSelect.SelectTriggerProps & { size?: "sm" | "md" }) {
  return (
    <RadixSelect.Trigger
      className={cn(
        "focus-ring group flex w-full cursor-pointer select-none items-center justify-between gap-2 rounded-md border border-line bg-input px-2.5 text-ink transition-colors duration-150 hover:border-line-strong data-[placeholder]:text-muted data-[state=open]:border-line-strong",
        size === "sm" ? "h-7 text-xs" : "h-8 text-[13px]",
        className,
      )}
      {...props}
    >
      {children}
      <RadixSelect.Icon asChild>
        <ChevronDown className="size-3.5 text-muted transition-transform duration-150 group-data-[state=open]:rotate-180" />
      </RadixSelect.Icon>
    </RadixSelect.Trigger>
  );
}

export function SelectContent({ className, children, ...props }: RadixSelect.SelectContentProps) {
  return (
    <RadixSelect.Portal>
      <RadixSelect.Content
        position="popper"
        sideOffset={4}
        className={cn(
          "z-50 max-h-72 min-w-[var(--radix-select-trigger-width)] overflow-hidden rounded-lg border border-line bg-bg text-ink shadow-pop data-[state=open]:animate-pop-in data-[state=closed]:animate-pop-out",
          className,
        )}
        {...props}
      >
        <RadixSelect.Viewport className="p-1">{children}</RadixSelect.Viewport>
      </RadixSelect.Content>
    </RadixSelect.Portal>
  );
}

export function SelectItem({ className, children, ...props }: RadixSelect.SelectItemProps) {
  return (
    <RadixSelect.Item
      className={cn(
        "relative flex cursor-pointer select-none items-center rounded-md py-1.5 pl-7 pr-2 text-[13px] outline-none data-[highlighted]:bg-hover data-[disabled]:opacity-50",
        className,
      )}
      {...props}
    >
      <RadixSelect.ItemIndicator className="absolute left-2 flex size-4 items-center justify-center text-accent">
        <Check className="size-3.5" />
      </RadixSelect.ItemIndicator>
      <RadixSelect.ItemText>{children}</RadixSelect.ItemText>
    </RadixSelect.Item>
  );
}

/** A menu-style select with rich item content (icons/colours). */
export function SelectCustomItem({
  className,
  children,
  ...props
}: RadixSelect.SelectItemProps & { children: ReactNode }) {
  return (
    <RadixSelect.Item
      className={cn(
        "relative flex cursor-pointer select-none items-center gap-2 rounded-md py-1.5 pl-7 pr-2 text-[13px] outline-none data-[highlighted]:bg-hover",
        className,
      )}
      {...props}
    >
      <RadixSelect.ItemIndicator className="absolute left-2 flex size-4 items-center justify-center text-accent">
        <Check className="size-3.5" />
      </RadixSelect.ItemIndicator>
      <RadixSelect.ItemText asChild>
        <span className="inline-flex items-center gap-2">{children}</span>
      </RadixSelect.ItemText>
    </RadixSelect.Item>
  );
}
