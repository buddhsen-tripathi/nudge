/** Dashboards the agent returns as a ```dashboard JSON block: KPI tiles, bar lists and tables. */

type Kpi = { kind: "kpi"; label: string; value: string | number; hint?: string };
type Bar = { kind: "bar"; title: string; unit?: string; data: Array<{ label: string; value: number }> };
type Tbl = { kind: "table"; title: string; columns: string[]; rows: Array<Array<string | number>> };
type Widget = Kpi | Bar | Tbl;

export interface DashboardSpec {
  title?: string;
  widgets: Widget[];
}

/** Split a reply into prose and an optional dashboard; `building` while the block is still streaming. */
export function extractDashboard(content: string): { text: string; spec: DashboardSpec | null; building: boolean } {
  const open = content.indexOf("```dashboard");
  if (open === -1) return { text: content, spec: null, building: false };
  const before = content.slice(0, open).trim();
  const rest = content.slice(open + "```dashboard".length);
  const close = rest.indexOf("```");
  if (close === -1) return { text: before, spec: null, building: true };
  const after = rest.slice(close + 3).trim();
  return { text: [before, after].filter(Boolean).join("\n\n"), spec: validate(rest.slice(0, close).trim()), building: false };
}

function validate(json: string): DashboardSpec | null {
  let obj: unknown;
  try {
    obj = JSON.parse(json);
  } catch {
    return null;
  }
  const raw = obj as { title?: unknown; widgets?: unknown } | null;
  if (!raw || !Array.isArray(raw.widgets)) return null;
  const widgets: Widget[] = [];
  for (const w of raw.widgets as Array<Record<string, unknown>>) {
    if (!w || typeof w !== "object") continue;
    if (w.kind === "kpi" && "label" in w && "value" in w) widgets.push(w as unknown as Kpi);
    else if (w.kind === "bar" && Array.isArray(w.data)) widgets.push({ ...(w as unknown as Bar), data: (w.data as Bar["data"]).filter((d) => Number.isFinite(Number(d?.value))) });
    else if (w.kind === "table" && Array.isArray(w.columns) && Array.isArray(w.rows)) widgets.push(w as unknown as Tbl);
  }
  return widgets.length ? { title: typeof raw.title === "string" ? raw.title : undefined, widgets } : null;
}

const fmt = (n: number, unit?: string) => {
  const v = Number(n);
  if (unit === "%") return `${v.toLocaleString("en-US", { maximumFractionDigits: 1 })}%`;
  if (unit === "$") return `$${v.toLocaleString("en-US", { maximumFractionDigits: Math.abs(v) >= 1000 ? 0 : 2 })}`;
  return v.toLocaleString("en-US", { maximumFractionDigits: 2 });
};

export function Dashboard({ spec }: { spec: DashboardSpec }) {
  const kpis = spec.widgets.filter((w): w is Kpi => w.kind === "kpi");
  const rest = spec.widgets.filter((w) => w.kind !== "kpi");
  return (
    <div className="mt-2 space-y-3 rounded-lg border border-border bg-background/60 p-3">
      {spec.title && <p className="text-sm font-medium text-foreground">{spec.title}</p>}
      {kpis.length > 0 && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {kpis.map((w, i) => (
            <div key={i} className="rounded-md bg-muted/50 p-2.5">
              <p className="truncate text-[10px] tracking-wider text-muted-foreground uppercase">{w.label}</p>
              <p className="mt-0.5 font-mono text-base font-semibold text-foreground tabular-nums">{w.value}</p>
              {w.hint && <p className="truncate text-[10px] text-muted-foreground/70">{w.hint}</p>}
            </div>
          ))}
        </div>
      )}
      {rest.map((w, i) =>
        w.kind === "bar" ? (
          <div key={i} className="space-y-1.5">
            <p className="text-xs font-medium text-muted-foreground">{w.title}</p>
            {(() => {
              const max = Math.max(...w.data.map((d) => Math.abs(Number(d.value))), 1e-9);
              return w.data.map((d, j) => (
                <div key={j} className="grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-2 text-xs">
                  <span className="truncate text-muted-foreground">{d.label}</span>
                  <span className="h-2 rounded-sm bg-muted">
                    <span className={Number(d.value) < 0 ? "block h-2 rounded-sm bg-red-500/70" : "block h-2 rounded-sm bg-primary/80"} style={{ width: `${(Math.abs(Number(d.value)) / max) * 100}%` }} />
                  </span>
                  <span className="font-mono text-foreground tabular-nums">{fmt(d.value, w.unit)}</span>
                </div>
              ));
            })()}
          </div>
        ) : w.kind === "table" ? (
          <div key={i} className="space-y-1.5">
            <p className="text-xs font-medium text-muted-foreground">{w.title}</p>
            <div className="overflow-x-auto rounded-md border border-border">
              <table className="w-full border-collapse text-xs">
                <thead className="bg-muted/50">
                  <tr>
                    {w.columns.map((c, j) => (
                      <th key={j} className="px-2 py-1.5 text-left font-medium text-muted-foreground">
                        {c}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {w.rows.map((r, ri) => (
                    <tr key={ri} className="border-t border-border">
                      {r.map((cell, ci) => (
                        <td key={ci} className="px-2 py-1.5 font-mono text-foreground">
                          {String(cell)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : null,
      )}
    </div>
  );
}
