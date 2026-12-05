import { Check, Copy } from "@phosphor-icons/react";
import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Mono code block on bg-muted, optional title bar and copy button. */
export function CodeBlock({ code, title, className, render }: { code: string; title?: string; className?: string; render?: (line: string) => ReactNode }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className={cn("overflow-hidden rounded-lg border border-border bg-muted/50", className)}>
      {title !== undefined && (
        <div className="flex items-center gap-2 border-b border-border px-4 py-2">
          <span className="font-mono text-[11px] text-muted-foreground">{title}</span>
          <button
            type="button"
            className="ml-auto text-muted-foreground transition-colors hover:text-foreground"
            aria-label="Copy"
            onClick={() =>
              void navigator.clipboard?.writeText(code).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1200);
              })
            }
          >
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
          </button>
        </div>
      )}
      <pre className="overflow-x-auto px-4 py-3 font-mono text-xs leading-relaxed text-foreground">
        {render ? code.split("\n").map((line, i) => <span key={i} className="block">{render(line)}</span>) : code}
      </pre>
    </div>
  );
}

/** JSON with keys/strings/numbers distinguished by weight and shade only (no colour). */
export function JsonBlock({ value, title, className, highlight }: { value: unknown; title?: string; className?: string; highlight?: RegExp }) {
  return (
    <CodeBlock
      code={JSON.stringify(value, null, 2)}
      title={title}
      className={className}
      render={(line) => (highlight?.test(line) ? <span className="font-semibold text-red-600 dark:text-red-400">{line}</span> : jsonLine(line))}
    />
  );
}

function jsonLine(line: string): ReactNode {
  const m = line.match(/^(\s*)("(?:[^"\\]|\\.)*")(\s*:\s*)(.*)$/);
  if (!m) return <span className="text-muted-foreground">{line}</span>;
  return (
    <>
      {m[1]}
      <span className="text-muted-foreground">{m[2]}</span>
      <span className="text-muted-foreground">{m[3]}</span>
      <span className="text-foreground">{m[4]}</span>
    </>
  );
}
