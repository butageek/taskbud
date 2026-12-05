import { Check } from "lucide-react";
import { cn } from "../../lib/utils";

export function Checkbox({
  checked,
  onChange,
  label,
  className,
  indeterminate,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label?: string;
  className?: string;
  indeterminate?: boolean;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={indeterminate ? "mixed" : checked}
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!checked);
      }}
      className={cn(
        "focus-ring flex size-4 shrink-0 cursor-pointer items-center justify-center rounded border transition-colors",
        checked || indeterminate
          ? "border-accent bg-accent text-white"
          : "border-line-strong bg-bg hover:border-muted",
        className,
      )}
    >
      {checked ? (
        <Check className="size-3" strokeWidth={3} />
      ) : indeterminate ? (
        <span className="size-1.5 rounded-full bg-white" />
      ) : null}
    </button>
  );
}
