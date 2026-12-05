import { Check, Copy } from "@phosphor-icons/react";
import { useState } from "react";
import { Tip } from "@/components/ui/tooltip";
import { shortHash } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Short hash / id in mono that copies the full value on click. */
export function Hash({ value, head = 6, tail = 4, className, label }: { value: string | null | undefined; head?: number; tail?: number; className?: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  if (!value) return <span className={cn("font-mono text-xs text-muted-foreground", className)}>—</span>;
  return (
    <Tip content={<span className="font-mono text-[11px] break-all">{label ? `${label}: ` : ""}{value}</span>}>
      <button
        type="button"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          void navigator.clipboard?.writeText(value).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          });
        }}
        className={cn("group/hash inline-flex items-center gap-1 font-mono text-xs text-muted-foreground transition-colors hover:text-foreground", className)}
      >
        {shortHash(value, head, tail)}
        {copied ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3 opacity-0 transition-opacity group-hover/hash:opacity-60" />}
      </button>
    </Tip>
  );
}
