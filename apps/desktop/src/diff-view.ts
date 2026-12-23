export interface Line { kind: "add" | "del" | "same"; text: string; old: number | null; new: number | null }
export interface Hunk { header: string; lines: Line[] }
export interface FilePatch { path: string; hunks: Hunk[] }

/** Git's unified diff, file by file. Header lines other than the hunks are dropped. */
export function parsePatch(patch: string): FilePatch[] {
  const files: FilePatch[] = [];
  let hunk: Hunk | null = null;
  let before = 0;
  let after = 0;
  for (const row of patch.split("\n")) {
    if (row.startsWith("diff --git ")) {
      files.push({ path: row.slice(row.lastIndexOf(" b/") + 3).replace(/"$/, ""), hunks: [] });
      hunk = null;
      continue;
    }
    const file = files.at(-1);
    if (!file) continue;
    const start = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(row);
    if (start) {
      [before, after] = [Number(start[1]), Number(start[2])];
      file.hunks.push((hunk = { header: row, lines: [] }));
    } else if (hunk && row.startsWith("+")) hunk.lines.push({ kind: "add", text: row.slice(1), old: null, new: after++ });
    else if (hunk && row.startsWith("-")) hunk.lines.push({ kind: "del", text: row.slice(1), old: before++, new: null });
    else if (hunk && row.startsWith(" ")) hunk.lines.push({ kind: "same", text: row.slice(1), old: before++, new: after++ });
  }
  return files;
}

/** Rows of the side by side view: a block of removed lines stands next to the block that replaced it. */
export function sideBySide(lines: readonly Line[]): [Line | null, Line | null][] {
  const rows: [Line | null, Line | null][] = [];
  let removed: Line[] = [];
  let added: Line[] = [];
  const flush = () => {
    for (let i = 0; i < Math.max(removed.length, added.length); i++) rows.push([removed[i] ?? null, added[i] ?? null]);
    removed = [];
    added = [];
  };
  for (const line of lines) {
    if (line.kind === "del") removed.push(line);
    else if (line.kind === "add") added.push(line);
    else {
      flush();
      rows.push([line, line]);
    }
  }
  flush();
  return rows;
}
