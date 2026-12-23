import { type Flow, flowFormat, type FlowLane, flowLanes, type Project, type RunSummary } from "@command-center/contracts";

const prefix = "Przepływ: ";
export const flowRunTitle = (name: string) => prefix + name;
/** The file name of a flow: "Logowanie e-mailem" → "logowanie-e-mailem". */
export const flowId = (name: string) =>
  name.toLowerCase().replaceAll("ł", "l").normalize("NFD").replace(/\p{M}/gu, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/** The newest run that writes each flow of this project, by the flow's id. */
export function flowRuns(runs: readonly RunSummary[], project: Project): Map<string, RunSummary> {
  const found = new Map<string, RunSummary>();
  for (const run of [...runs].sort((a, b) => a.queuedAt - b.queuedAt)) {
    if (run.title.startsWith(prefix) && project.repos.some((r) => r.name === run.repositoryName)) found.set(flowId(run.title.slice(prefix.length)), run);
  }
  return found;
}

/** What Claude is asked for. The format comes from the schema that later checks the file, so the two cannot drift apart. */
export function flowPrompt(name: string, path: string, update: boolean): string {
  return [
    `Opisz przepływ „${name}” w tej aplikacji na podstawie kodu i zapisz go w pliku ${path}.`,
    update
      ? "Plik już istnieje. Przeczytaj go, sprawdź każdy krok z obecnym kodem i zapisz całość od nowa. Zachowaj id kroków, które zostały."
      : "Utwórz ten plik, razem z katalogiem, jeśli go nie ma.",
    "Czyta go właściciel produktu, który nie zagląda do kodu: ma zobaczyć, jak płyną dane i gdzie coś się może zepsuć.",
    [
      "- Prześledź całą drogę: od ekranu, przez kod aplikacji i serwer, do bazy i usług zewnętrznych, i z powrotem na ekran. Sprawdź wszystkie repozytoria projektu, których przepływ dotyka.",
      "- Uwzględnij też drogi nieudane, na przykład złe dane, brak sieci albo wygasłą sesję.",
      "- Najwyżej 12 kroków. Drobne funkcje połącz w jeden krok.",
      "- Kroki podaj w kolejności udanej drogi. Nazwa kroku to 2–5 słów. Pola data i when to podpisy linii na schemacie: po 2–4 słowa, szczegóły wpisz w what.",
      "- Pisz tylko to, co widać w kodzie. Każdą funkcję i ścieżkę pliku sprawdź. Teksty po polsku, prostym językiem.",
      `- Pole title to dokładnie „${name}”.`,
      "- Nie zmieniaj kodu ani innych notatek w sejfie. Nie uruchamiaj testów ani aplikacji. Nie przepisuj haseł, kluczy ani tokenów.",
    ].join("\n"),
    `Plik to czysty JSON zgodny z tym schematem:\n${flowFormat()}`,
    `Jeśli w kodzie nie ma przepływu „${name}”, nie zapisuj pliku i napisz, czego szukałeś.`,
  ].join("\n\n");
}

const tileWidth = 208;
const left = 112; // room for the names of the lanes
const label = 134;
const perOut = 56; // a text of three lines beside the tile
const above = 16;
/** Distance between lines that run side by side. */
const track = 10;
/** Height of a text that wraps after about `perLine` characters, in 16px lines. */
const textHeight = (text: string, perLine: number) => {
  let [lines, used] = [1, 0];
  for (const word of text.split(" ")) {
    if (used > 0 && used + 1 + word.length > perLine) [lines, used] = [lines + 1, 0];
    used += (used > 0 ? 1 : 0) + word.length;
    lines += Math.floor((used - 1) / perLine);
    used = ((used - 1) % perLine) + 1;
  }
  return lines * 16;
};

type Step = Flow["steps"][number];
type Link = Flow["links"][number];
export const linkText = (link: Link) => link.when ?? link.data;
export interface PlacedFlow {
  width: number; height: number; tileWidth: number;
  lanes: { lane: FlowLane; y: number; height: number }[];
  steps: {
    step: Step; x: number; y: number; height: number;
    /** What goes along the line down to the step below, and back up. */
    calls: { link: Link; down: boolean }[];
  }[];
  /** `text` is missing on lines down, whose texts are the `calls` of the upper step. */
  lines: { from: string; to: string; d: string; start: boolean; end: boolean; text?: { link: Link; x: number; y: number } }[];
}

/** A line through these points with rounded corners. */
function rounded(points: [number, number][]): string {
  const path = points.filter(([x, y], i) => i === 0 || x !== points[i - 1]![0] || y !== points[i - 1]![1]);
  return path.map(([x, y], i) => {
    if (i === 0) return `M${x} ${y}`;
    const next = path[i + 1];
    if (!next) return `L${x} ${y}`;
    const [px, py] = path[i - 1]!;
    const r = Math.min(10, Math.hypot(x - px, y - py) / 2, Math.hypot(next[0] - x, next[1] - y) / 2);
    const toward = ([tx, ty]: [number, number]) => `${x + Math.sign(tx - x) * r} ${y + Math.sign(ty - y) * r}`;
    return `L${toward([px, py])}Q${x} ${y} ${toward(next)}`;
  }).join("");
}

/** Lanes are rows and time runs to the right. A step called from a lane above stands under its caller, any other one a column further. */
export function placeFlow({ steps, links }: Flow): PlacedFlow {
  const lanes = flowLanes.filter((lane) => steps.some((s) => s.lane === lane));
  const cells = new Map<string, { row: number; col: number }>();
  const taken = new Set<string>(); // by a step, or by a line that passes
  const between = (col: number, a: number, b: number) => Array.from({ length: Math.max(0, Math.abs(a - b) - 1) }, (_, i) => `${Math.min(a, b) + 1 + i}/${col}`);
  for (const { id, lane } of steps) {
    const row = lanes.indexOf(lane);
    // A link from a later step goes back in time, so it does not move anything.
    const before = links.filter((l) => l.to === id && l.from !== id && cells.has(l.from)).map((l) => cells.get(l.from)!);
    const last = Math.max(-1, ...before.map((c) => c.col));
    const caller = Math.max(-1, ...before.filter((c) => c.col === last && c.row < row).map((c) => c.row));
    const under = caller >= 0 && before.every((c) => c.col < last || c.row < row) && [`${row}/${last}`, ...between(last, caller, row)].every((c) => !taken.has(c));
    let col = under ? last : last + 1;
    while (taken.has(`${row}/${col}`)) col += 1;
    if (under) for (const cell of between(col, caller, row)) taken.add(cell);
    taken.add(`${row}/${col}`);
    cells.set(id, { row, col });
  }

  const standing = new Set([...cells.values()].map((c) => `${c.row}/${c.col}`));
  const calls = new Map<string, { link: Link; down: boolean }[]>(steps.map((s) => [s.id, []]));
  const downs = new Map<string, { from: string; to: string; start: boolean; end: boolean }>();
  const beside: Link[] = [];
  for (const link of links) {
    const [from, to] = [cells.get(link.from)!, cells.get(link.to)!];
    if (from.col !== to.col || from.row === to.row || between(from.col, from.row, to.row).some((c) => standing.has(c))) { beside.push(link); continue; }
    const down = from.row < to.row;
    const [upper, lower] = down ? [link.from, link.to] : [link.to, link.from];
    const line = downs.get(upper) ?? { from: upper, to: lower, start: false, end: false };
    downs.set(upper, { ...line, start: line.start || !down, end: line.end || down });
    calls.get(upper)!.push({ link, down });
  }

  // Every line has its own track in the gaps between columns and under the rows, so lines cross but never lie on each other.
  // In a gap, lines that leave stand left of lines that arrive.
  const col = (id: string) => cells.get(id)!.col;
  const near = (l: Link) => col(l.to) === col(l.from) + 1;
  const under = (l: Link) => Math.min(cells.get(l.from)!.row, cells.get(l.to)!.row);
  const columns = Math.max(...[...cells.values()].map((c) => c.col)) + 1;
  const gaps = Array.from({ length: columns + 1 }, (_, g) => [
    ...beside.filter((l) => !near(l) && col(l.from) + 1 === g).map((link) => ({ link, end: "from" })),
    ...beside.filter((l) => near(l) && col(l.to) === g).map((link) => ({ link, end: "both" })),
    ...beside.filter((l) => !near(l) && col(l.to) === g).map((link) => ({ link, end: "to" })),
  ]);
  const gapWidth = gaps.map((tracks, g) => (g === 0 ? left : label) + tracks.length * track + 24);
  const xs = gaps.map((_, g) => gapWidth.slice(0, g + 1).reduce((sum, w) => sum + w, 0) + g * tileWidth);
  const trackX = (link: Link, end: "from" | "to") => {
    const g = end === "from" ? col(link.from) + 1 : col(link.to);
    return xs[g]! - gapWidth[g]! + (g === 0 ? left : label) + 8 + gaps[g]!.findIndex((t) => t.link === link && (t.end === end || t.end === "both")) * track;
  };

  const outs = (id: string) => beside.filter((l) => l.from === id);
  const ins = (id: string) => beside.filter((l) => l.to === id);
  const heights = new Map(steps.map(({ id }) => [id, Math.max(100, outs(id).length * perOut, ins(id).length * track + 40)]));
  const channels = lanes.map((_, row) => beside.filter((l) => !near(l) && under(l) === row));
  let y = 0;
  const rows = lanes.map((lane, row) => {
    const own = steps.filter((s) => cells.get(s.id)!.row === row).map(({ id }) => heights.get(id)! + calls.get(id)!.reduce((sum, c) => sum + textHeight(`↓ ${linkText(c.link)}`, 23) + 8, 0));
    const channel = y + above + Math.max(...own) + 16;
    const top = y;
    y = channel + channels[row]!.length * track + 8;
    return { lane, y: top, height: y - top, channel };
  });
  const at = (id: string) => ({ x: xs[col(id)]!, y: rows[cells.get(id)!.row]!.y + above, height: heights.get(id)! });

  const lines: PlacedFlow["lines"] = [...downs.values()].map((line) => {
    const [a, b] = [at(line.from), at(line.to)];
    return { ...line, d: `M${a.x + 22} ${a.y + a.height + 4}V${b.y - 4}` };
  });
  for (const link of beside) {
    const [a, b, leaving, arriving] = [at(link.from), at(link.to), outs(link.from), ins(link.to)];
    const x = a.x + tileWidth;
    const out = a.y + a.height / 2 + (leaving.indexOf(link) - (leaving.length - 1) / 2) * perOut;
    const enter = b.y + b.height / 2 + (arriving.indexOf(link) - (arriving.length - 1) / 2) * track;
    const turn = trackX(link, "from");
    const row = under(link);
    const channel = rows[row]!.channel + channels[row]!.indexOf(link) * track;
    const way: [number, number][] = near(link) ? [[turn, out], [turn, enter]] : [[turn, out], [turn, channel], [trackX(link, "to"), channel], [trackX(link, "to"), enter]];
    lines.push({ from: link.from, to: link.to, start: false, end: true, d: rounded([[x, out], ...way, [b.x - 4, enter]]), text: { link, x: x + label / 2, y: out } });
  }
  // The buttons and the legend lie over the bottom of the canvas.
  return {
    tileWidth, lines, height: y + 48, width: xs[columns]!,
    lanes: rows.map(({ lane, y, height }) => ({ lane, y, height })),
    steps: steps.map((step) => ({ step, ...at(step.id), calls: calls.get(step.id)! })),
  };
}
