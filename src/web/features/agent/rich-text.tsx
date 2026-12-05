/** Minimal markdown for agent replies: paragraphs, headings, (nested) bullet and numbered lists, bold, italics, code. */
import { Fragment, type ReactNode } from "react";

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\s][^*]*\*)/g;
  let last = 0;
  let k = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith("**")) out.push(<strong key={k++} className="font-semibold text-foreground">{tok.slice(2, -2)}</strong>);
    else if (tok.startsWith("`")) out.push(<code key={k++} className="rounded bg-background/70 px-1 font-mono text-[12px]">{tok.slice(1, -1)}</code>);
    else out.push(<em key={k++}>{tok.slice(1, -1)}</em>);
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

type Block = { kind: "p"; text: string } | { kind: "h"; text: string } | { kind: "list"; ordered: boolean; items: Array<{ depth: number; text: string }> };

function parse(src: string): Block[] {
  const blocks: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ kind: "p", text: para.join(" ") });
    para = [];
  };
  for (const raw of src.split("\n")) {
    const line = raw.replace(/\s+$/, "");
    const item = /^(\s*)([-*•]|\d+[.)])\s+(.*)$/.exec(line);
    const head = /^#{1,4}\s+(.*)$/.exec(line);
    if (!line.trim()) {
      flush();
    } else if (head) {
      flush();
      blocks.push({ kind: "h", text: head[1]! });
    } else if (item) {
      flush();
      const ordered = /\d/.test(item[2]!);
      const prev = blocks.at(-1);
      const entry = { depth: Math.min(2, Math.floor(item[1]!.length / 2)), text: item[3]! };
      if (prev?.kind === "list" && (prev.ordered === ordered || entry.depth > 0)) prev.items.push(entry);
      else blocks.push({ kind: "list", ordered, items: [entry] });
    } else if (blocks.at(-1)?.kind === "list" && /^\s{2,}/.test(raw) && !para.length) {
      const l = blocks.at(-1) as Extract<Block, { kind: "list" }>;
      l.items.at(-1)!.text += ` ${line.trim()}`;
    } else {
      para.push(line.trim());
    }
  }
  flush();
  return blocks;
}

export function RichText({ text }: { text: string }) {
  return (
    <div className="space-y-2">
      {parse(text).map((b, i) =>
        b.kind === "h" ? (
          <p key={i} className="pt-1 font-semibold text-foreground">
            {inline(b.text.replace(/\*\*/g, ""))}
          </p>
        ) : b.kind === "p" ? (
          <p key={i}>{inline(b.text)}</p>
        ) : (
          <ul key={i} className="space-y-1">
            {b.items.map((it, j) => (
              <li key={j} className="flex gap-2" style={{ paddingLeft: it.depth * 14 }}>
                <span className="mt-[0.55em] size-1 shrink-0 rounded-full bg-muted-foreground/60" aria-hidden />
                <span className="min-w-0">
                  {b.ordered && it.depth === 0 ? <Fragment>{`${b.items.slice(0, j + 1).filter((x) => x.depth === 0).length}. `}</Fragment> : null}
                  {inline(it.text)}
                </span>
              </li>
            ))}
          </ul>
        ),
      )}
    </div>
  );
}
