export type Segment = { kind: "text"; text: string } | { kind: "diagram"; format: "mermaid" | "svg"; source: string };

const fenced = /```(mermaid|svg)[^\n]*\n([\s\S]*?)```/g;
const bareSvg = /<svg[\s>][\s\S]*?<\/svg>/g;

/**
 * Finds the diagrams Claude returned as text: a fenced `mermaid` or `svg` block, or a bare `<svg>` element.
 * The source is kept as it is (ADR-025); rendering and sanitizing happen elsewhere.
 */
export function splitDiagrams(text: string): Segment[] {
  const found: { start: number; end: number; segment: Segment }[] = [];
  for (const match of text.matchAll(fenced)) {
    found.push({ start: match.index, end: match.index + match[0].length, segment: { kind: "diagram", format: match[1] as "mermaid" | "svg", source: match[2]!.trim() } });
  }
  for (const match of text.matchAll(bareSvg)) {
    const start = match.index;
    if (found.some((f) => start >= f.start && start < f.end)) continue;
    found.push({ start, end: start + match[0].length, segment: { kind: "diagram", format: "svg", source: match[0] } });
  }
  found.sort((a, b) => a.start - b.start);
  const segments: Segment[] = [];
  let at = 0;
  for (const { start, end, segment } of found) {
    if (start > at) segments.push({ kind: "text", text: text.slice(at, start) });
    segments.push(segment);
    at = end;
  }
  if (at < text.length) segments.push({ kind: "text", text: text.slice(at) });
  return segments.filter((s) => s.kind === "diagram" || s.text.trim() !== "");
}
