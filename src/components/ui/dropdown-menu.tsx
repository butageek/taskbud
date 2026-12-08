import * as RadixMenu from "@radix-ui/react-dropdown-menu";
import { Check } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../../lib/utils";

export const DropdownMenu = RadixMenu.Root;
export const DropdownMenuTrigger = RadixMenu.Trigger;

export function DropdownContent({ className, children, ...props }: RadixMenu.DropdownMenuContentProps) {
  return (
    <RadixMenu.Portal>
      <RadixMenu.Content
        sideOffset={4}
        className={cn(
          "z-50 min-w-44 rounded-lg border border-line bg-bg p-1 text-[13px] text-ink shadow-pop data-[state=open]:animate-pop-in data-[state=closed]:animate-pop-out",
          className,
        )}
        {...props}
      >
        {children}
      </RadixMenu.Content>
    </RadixMenu.Portal>
  );
}

export function DropdownItem({
  className,
  children,
  shortcut,
  danger,
  ...props
}: RadixMenu.DropdownMenuItemProps & { shortcut?: ReactNode; danger?: boolean }) {
  return (
    <RadixMenu.Item
      className={cn(
        "flex cursor-pointer select-none items-center gap-2 rounded-md px-2 py-1.5 outline-none data-[highlighted]:bg-hover data-[disabled]:pointer-events-none data-[disabled]:opacity-40 [&_svg]:size-4 [&_svg]:text-muted",
        danger && "text-danger data-[highlighted]:bg-danger-soft",
        className,
      )}
      {...props}
    >
      {children}
      {shortcut ? <span className="ml-auto pl-4 text-[11px] text-muted">{shortcut}</span> : null}
    </RadixMenu.Item>
  );
}

export function DropdownCheckboxItem({
  children,
  className,
  ...props
}: RadixMenu.DropdownMenuCheckboxItemProps) {
  return (
    <RadixMenu.CheckboxItem
      className={cn(
        "relative flex cursor-pointer select-none items-center gap-2 rounded-md py-1.5 pl-7 pr-2 text-ink outline-none data-[highlighted]:bg-hover",
        className,
      )}
      {...props}
    >
      <RadixMenu.ItemIndicator className="absolute left-2 flex size-4 items-center justify-center text-accent">
        <Check className="size-3.5" />
      </RadixMenu.ItemIndicator>
      {children}
    </RadixMenu.CheckboxItem>
  );
}

export function DropdownLabel({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <RadixMenu.Label
      className={cn("px-2 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-muted", className)}
    >
      {children}
    </RadixMenu.Label>
  );
}

export function DropdownSeparator({ className }: { className?: string }) {
  return <RadixMenu.Separator className={cn("my-1 h-px bg-line", className)} />;
}

export function DropdownSub({ children, ...props }: RadixMenu.DropdownMenuSubProps) {
  return <RadixMenu.Sub {...props}>{children}</RadixMenu.Sub>;
}
export const DropdownSubTrigger = RadixMenu.SubTrigger;
export const DropdownSubContent = RadixMenu.SubContent;
