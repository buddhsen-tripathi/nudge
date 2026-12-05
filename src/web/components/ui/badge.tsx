import { cva, type VariantProps } from "class-variance-authority";
import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils";

const badgeVariants = cva("inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap", {
  variants: {
    variant: {
      default: "border-border text-muted-foreground",
      muted: "border-transparent bg-muted text-muted-foreground",
      soon: "border-transparent bg-primary/10 text-primary",
      /** Mono code chip: rationale codes, breach codes, enum values. */
      code: "border-border bg-muted/40 font-mono text-[10.5px] tracking-normal text-foreground",
    },
  },
  defaultVariants: { variant: "default" },
});

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}
