import { cva, type VariantProps } from "class-variance-authority";
import * as React from "react";
import { cn } from "../../lib/utils";

const buttonVariants = cva(
  "focus-ring inline-flex shrink-0 cursor-pointer select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-[13px] font-medium transition-[color,background-color,border-color,box-shadow,transform] duration-150 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "bg-ink text-bg hover:bg-ink-2",
        primary: "bg-accent text-white hover:bg-accent-hover",
        outline: "border border-line-strong bg-bg text-ink hover:bg-hover",
        subtle: "bg-muted-bg text-ink hover:bg-active",
        ghost: "text-ink-2 hover:bg-hover hover:text-ink",
        danger: "bg-danger text-white hover:opacity-90",
        dangerGhost: "text-danger hover:bg-danger-soft",
      },
      size: {
        sm: "h-7 px-2.5 text-xs [&_svg]:size-3.5",
        md: "h-8 px-3",
        lg: "h-9 px-4 text-sm",
        icon: "size-7 [&_svg]:size-4",
        iconSm: "size-6 [&_svg]:size-3.5",
        iconLg: "size-8 [&_svg]:size-4",
      },
    },
    defaultVariants: { variant: "default", size: "md" },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, type, ...props }, ref) => (
    <button
      ref={ref}
      type={type ?? "button"}
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  ),
);
Button.displayName = "Button";

/** Icon-only button with a tooltip-friendly aria-label. */
export function IconButton({ label, className, children, ...props }: ButtonProps & { label: string }) {
  return (
    <Button
      aria-label={label}
      title={label}
      size="iconSm"
      variant="ghost"
      className={cn("text-muted hover:text-ink", className)}
      {...props}
    >
      {children}
    </Button>
  );
}
