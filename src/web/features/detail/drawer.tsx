/** The side panel: a tender, party or index opens over the simulation instead of navigating away from it. */
import { X } from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect } from "react";
import type { SeasonResult, SeasonScenario, WorldDef } from "@shared/world-api";
import { StatusPill } from "@/components/ui/status-pill";
import { closeDetail, useDetail } from "@/lib/detail";
import { STATUS_BUCKET, STATUS_LABEL, statusAt } from "@/lib/season";
import { IndexDetail } from "./index-detail";
import { PartyDetail, ROLE_LABEL } from "./party-detail";
import { TenderDetail } from "./tender-detail";

export function DetailDrawer({ result, world, month, scenario }: { result: SeasonResult; world: WorldDef; month: number; scenario: SeasonScenario }) {
  const d = useDetail();
  useEffect(() => {
    if (!d) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && closeDetail();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [d]);

  let title = "";
  let meta: React.ReactNode = null;
  let body: React.ReactNode = null;
  if (d?.kind === "tender") {
    const t = result.tenders.find((x) => x.id === d.id);
    if (t) {
      const s = statusAt(t, month);
      title = t.title;
      meta = <StatusPill status={STATUS_LABEL[s]} bucket={STATUS_BUCKET[s]} />;
      body = <TenderDetail result={result} t={t} month={month} />;
    }
  } else if (d?.kind === "party") {
    const def = world.parties.find((p) => p.id === d.id);
    if (def) {
      title = def.name;
      meta = (
        <span className="text-xs text-muted-foreground">
          {ROLE_LABEL[def.role] ?? def.role} · {def.hq}
        </span>
      );
      body = <PartyDetail result={result} world={world} def={def} month={month} />;
    }
  } else if (d?.kind === "index") {
    const ix = result.indices.find((x) => x.id === d.id);
    if (ix) {
      title = ix.name;
      meta = <span className="text-xs text-muted-foreground">public index</span>;
      body = <IndexDetail result={result} id={ix.id} month={month} scenario={scenario} />;
    }
  }

  return (
    <AnimatePresence>
      {d && body && (
        <>
          <motion.div
            key="scrim"
            className="fixed inset-0 z-40 bg-background/40 backdrop-blur-[1px]"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={closeDetail}
          />
          <motion.aside
            key="panel"
            role="dialog"
            aria-label={title}
            className="fixed inset-y-0 right-0 z-50 flex w-[min(820px,96vw)] flex-col border-l border-border bg-background shadow-2xl"
            initial={{ x: 40, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: 40, opacity: 0 }}
            transition={{ duration: 0.18, ease: "easeOut" }}
          >
            <header className="flex items-center gap-3 border-b border-border px-5 py-3">
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-base font-semibold text-foreground">{title}</h2>
              </div>
              {meta}
              <button type="button" onClick={closeDetail} className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground" aria-label="Close">
                <X className="size-4" />
              </button>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{body}</div>
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
}
