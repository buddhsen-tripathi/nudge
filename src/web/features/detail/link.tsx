import type { ReactNode } from "react";
import { openDetail, type Detail } from "@/lib/detail";
import { cn } from "@/lib/utils";

/** Opens a tender, party or index in the side panel (the simulation stays on screen). */
export function DetailLink({ to, children, className }: { to: NonNullable<Detail>; children: ReactNode; className?: string }) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        openDetail(to);
      }}
      className={cn("cursor-pointer text-left hover:underline", className)}
    >
      {children}
    </button>
  );
}
