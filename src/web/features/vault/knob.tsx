import { Slider } from "@/components/ui/slider";
import { cn } from "@/lib/utils";
import { formatKnob, type KnobDef } from "./knobs";

/** One mandate knob: label, value (struck-through original when staged), description, slider. */
export function Knob({ k, value, original, onChange, dense }: { k: KnobDef; value: number; original: number; onChange: (v: number) => void; dense?: boolean }) {
  const dirty = Math.abs(value - original) > 1e-9;
  return (
    <div className={cn("transition-colors", dense ? "py-3" : "px-6 py-4", dirty && !dense && "bg-amber-50/60 dark:bg-amber-500/5")}>
      <div className="flex items-baseline justify-between gap-3">
        <span className="flex items-center gap-1.5 text-sm font-medium text-foreground">
          {dirty && <span className="size-1.5 rounded-full bg-amber-500" />}
          {k.label}
        </span>
        <span className="font-mono text-sm tabular-nums">
          {formatKnob(value, k.fmt)}
          {dirty && <span className="ml-1.5 text-[11px] text-muted-foreground line-through">{formatKnob(original, k.fmt)}</span>}
        </span>
      </div>
      {!dense && <p className="mt-1 text-xs leading-snug text-muted-foreground">{k.desc}</p>}
      <Slider
        className="mt-2.5"
        min={Math.min(k.min, value)}
        max={Math.max(k.max, value)}
        step={k.step}
        value={[value]}
        onValueChange={(v) => onChange(Array.isArray(v) ? (v[0] ?? value) : (v as number))}
      />
    </div>
  );
}
