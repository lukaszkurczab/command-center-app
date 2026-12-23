/** The part of Markdown that agents actually write, parsed into data. Nothing is ever turned into HTML, so nothing can run. */
export type Inline = { kind: "text" | "code" | "strong" | "em"; text: string };
export type MarkdownBlock =
  | { kind: "paragraph" | "quote"; lines: Inline[][] }
  | { kind: "heading"; level: number; text: Inline[] }
  | { kind: "list"; ordered: boolean; start: number; items: Inline[][] }
  | { kind: "code"; text: string }
  | { kind: "table"; head: Inline[][]; rows: Inline[][][] };

export function inline(text: string): Inline[] {
  const parts: Inline[] = [];
  // Links are shown as their words: the app has no browser to open them in.
  const plain = text.replace(/\[([^\]]+)\]\((?:[^()]|\([^()]*\))*\)/g, "$1");
  let rest = 0;
  for (const match of plain.matchAll(/`([^`]+)`|\*\*([^*]+)\*\*|(?<![\w*])\*(?!\s)([^*]+)(?<!\s)\*(?![\w*])/g)) {
    if (match.index > rest) parts.push({ kind: "text", text: plain.slice(rest, match.index) });
    if (match[1] !== undefined) parts.push({ kind: "code", text: match[1] });
    else if (match[2] !== undefined) parts.push({ kind: "strong", text: match[2] });
    else parts.push({ kind: "em", text: match[3]! });
    rest = match.index + match[0].length;
  }
  if (rest < plain.length) parts.push({ kind: "text", text: plain.slice(rest) });
  return parts;
}

const bullet = /^\s*[-*•]\s+(.*)$/;
const numbered = /^\s*(\d+)[.)]\s+(.*)$/;
const heading = /^(#{1,4})\s+(.*)$/;
const cells = (line: string) => line.trim().replace(/^\||\|$/g, "").split("|").map((cell) => inline(cell.trim()));

export function parseMarkdown(source: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  const lines = source.replace(/\r/g, "").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === "") continue;
    if (line.trimStart().startsWith("```")) {
      const body: string[] = [];
      while (++i < lines.length && !lines[i]!.trimStart().startsWith("```")) body.push(lines[i]!);
      blocks.push({ kind: "code", text: body.join("\n") });
      continue;
    }
    const title = heading.exec(line);
    if (title) {
      blocks.push({ kind: "heading", level: title[1]!.length, text: inline(title[2]!) });
      continue;
    }
    if (line.includes("|") && /^\s*\|?[\s:-]*-{3,}[\s|:-]*$/.test(lines[i + 1] ?? "")) {
      const table: Extract<MarkdownBlock, { kind: "table" }> = { kind: "table", head: cells(line), rows: [] };
      for (i += 2; i < lines.length && lines[i]!.includes("|"); i++) table.rows.push(cells(lines[i]!));
      i--;
      blocks.push(table);
      continue;
    }
    const first = numbered.exec(line);
    if (first || bullet.test(line)) {
      const ordered = Boolean(first);
      const list: Extract<MarkdownBlock, { kind: "list" }> = { kind: "list", ordered, start: first ? Number(first[1]) : 1, items: [] };
      for (; i < lines.length; i++) {
        const item = ordered ? numbered.exec(lines[i]!)?.[2] : bullet.exec(lines[i]!)?.[1];
        if (item !== undefined) list.items.push(inline(item));
        else if (/^\s{2,}\S/.test(lines[i]!)) list.items.at(-1)!.push({ kind: "text", text: ` ${lines[i]!.trim()}` }); // a wrapped item
        else break;
      }
      i--;
      blocks.push(list);
      continue;
    }
    const quote = line.startsWith(">");
    const body: Inline[][] = [];
    for (; i < lines.length; i++) {
      const next = lines[i]!;
      if (next.trim() === "" || next.startsWith(">") !== quote || (body.length > 0 && (bullet.test(next) || numbered.test(next) || heading.test(next) || next.trimStart().startsWith("```")))) break;
      body.push(inline(quote ? next.replace(/^>\s?/, "") : next));
    }
    i--;
    blocks.push({ kind: quote ? "quote" : "paragraph", lines: body });
  }
  return blocks;
}
