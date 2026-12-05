import type { Icon } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

interface KpiCardProps {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  icon?: Icon;
  className?: string;
}

export function KpiCard({ label, value, hint, icon: IconCmp, className }: KpiCardProps) {
  return (
    <Card className={cn("p-6", className)}>
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium tracking-wider text-muted-foreground uppercase">{label}</span>
        {IconCmp && <IconCmp className="h-4 w-4 text-muted-foreground" />}
      </div>
      <div className="mt-3 font-mono text-[1.75rem] leading-none font-semibold tracking-tight text-foreground tabular-nums">{value}</div>
      {hint && <p className="mt-2 text-xs text-muted-foreground">{hint}</p>}
    </Card>
  );
}
