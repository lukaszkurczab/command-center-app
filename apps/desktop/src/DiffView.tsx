import { tr } from "@command-center/contracts";
import type { RunDiff } from "@command-center/contracts";
import { type ReactNode, useCallback, useMemo, useState } from "react";
import { type Line, parsePatch, sideBySide } from "./diff-view.ts";
import { fileStatusText } from "./texts.ts";
import { IconButton } from "./ui.tsx";

const maxLines = 4_000;
const modeKey = "diff.split";
/** Below this, two columns of code wrap every few words. */
const splitFrom = 760;

/** The line number, as a button when lines can be commented. A removed line has only its old number. */
function Num({ line, side, pick }: { line: Line | null; side: "old" | "new"; pick?: ((line: Line, old: boolean) => void) | undefined }) {
  const number = line?.[side];
  return <td className="num">{line && number && pick ? <button type="button" className="num-pick" aria-label={tr(`Skomentuj wiersz ${number}`, `Comment on line ${number}`)} onClick={() => pick(line, side === "old")}>{number}</button> : number}</td>;
}

function Cell({ line, side, pick }: { line: Line | null; side: "old" | "new"; pick?: ((line: Line, old: boolean) => void) | undefined }) {
  return (
    <>
      <Num line={line} side={side} pick={pick} />
      <td className={line ? line.kind : "none"}>{line?.text}</td>
    </>
  );
}

/** How much changed, also as a bar: green added, red removed, filled as far as the file's share of the largest change. */
function Churn({ add, del, most }: { add: number; del: number; most: number }) {
  // A change of one line among thousands still shows.
  const part = (n: number) => ({ width: `${n > 0 ? Math.max(6, (100 * n) / most) : 0}%` });
  return (
    <span className="churn">
      <span className="add">+{add}</span> <span className="del">−{del}</span>
      <span className="churn-bar" aria-hidden="true"><i style={part(add)} /><i style={part(del)} /></span>
    </span>
  );
}

/** The whole change in one bar, its two colours by their share. */
export function ChurnTotal({ files }: { files: RunDiff["files"] }) {
  const sum = (key: "additions" | "deletions") => files.reduce((n, f) => n + f[key], 0);
  return <Churn add={sum("additions")} del={sum("deletions")} most={Math.max(1, sum("additions") + sum("deletions"))} />;
}

/** `lead` sits at the left of the view buttons; only shown when there are files. */
/** Changed files, each folded or open, with the lines in one column or old and new side by side. */
export function DiffView({ diff, lead, onComment }: { diff: Pick<RunDiff, "files" | "patch" | "truncated">; lead?: ReactNode; onComment?: (at: { path: string; line: number; old: boolean; text: string }) => void }) {
  const patches = useMemo(() => new Map(parsePatch(diff.patch).map((p) => [p.path, p.hunks])), [diff.patch]);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [chosen, setSplit] = useState(() => localStorage.getItem(modeKey) === "1");
  const [wide, setWide] = useState(false);
  const measure = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWide(entry!.contentRect.width >= splitFrom));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const split = chosen && wide;
  if (diff.files.length === 0) return <p className="hint">{tr("Brak zmian.", "No changes.")}</p>;
  const toggle = (path: string) => setClosed((set) => new Set(set.has(path) ? [...set].filter((p) => p !== path) : [...set, path]));
  const mode = (on: boolean) => {
    localStorage.setItem(modeKey, on ? "1" : "0");
    setSplit(on);
  };
  let shown = 0;
  const most = Math.max(1, ...diff.files.map((f) => f.additions + f.deletions));
  return (
    <div className="diff" ref={measure}>
      <div className="buttons diff-tools">
        {lead && <span className="diff-lead">{lead}</span>}
        {diff.files.length > 1 && <ChurnTotal files={diff.files} />}
        {wide && <IconButton icon="rows" label={tr("W jednej kolumnie", "In one column")} aria-pressed={!split} onClick={() => mode(false)} />}
        {wide && <IconButton icon="columns" label={tr("Obok siebie", "Side by side")} aria-pressed={split} onClick={() => mode(true)} />}
        <IconButton
          icon={closed.size === diff.files.length ? "unfold" : "fold"} label={closed.size === diff.files.length ? tr("Rozwiń wszystkie", "Expand all") : tr("Zwiń wszystkie", "Collapse all")}
          onClick={() => setClosed(closed.size === diff.files.length ? new Set() : new Set(diff.files.map((f) => f.path)))}
        />
      </div>
      {diff.files.map((file) => {
        const open = !closed.has(file.path);
        const pick = onComment && ((line: Line, old: boolean) => onComment({ path: file.path, line: (old ? line.old : line.new)!, old, text: line.text }));
        const hunks = patches.get(file.path) ?? [];
        const visible = open ? hunks.filter((h) => (shown += h.lines.length) <= maxLines) : [];
        return (
          <section key={file.path} className="diff-file">
            <button type="button" className="diff-name" aria-expanded={open} onClick={() => toggle(file.path)}>
              <span aria-hidden="true">{open ? "▾" : "▸"}</span>
              <code title={file.path}>{file.path}</code>
              <span className="hint">{fileStatusText[file.status]}</span>
              <Churn add={file.additions} del={file.deletions} most={most} />
            </button>
            {open && (
              visible.length === 0 ? <p className="hint">{hunks.length > 0 ? tr("Za długie, obejrzysz w repozytorium.", "Too long, view it in the repository.") : tr("Bez podglądu treści (plik binarny, sama zmiana nazwy albo ucięte zmiany).", "No content preview (binary file, rename only or truncated changes).")}</p> : (
                <table aria-label={tr(`Zmiany w ${file.path}`, `Changes in ${file.path}`)} className={split ? "split" : "unified"}>
                  <colgroup>{split ? <><col className="num" /><col /><col className="num" /><col /></> : <><col className="num" /><col className="num" /><col /></>}</colgroup>
                  {visible.map((hunk) => (
                    <tbody key={hunk.header}>
                      <tr className="hunk"><td colSpan={split ? 4 : 3}>{hunk.header}</td></tr>
                      {split
                        ? sideBySide(hunk.lines).map(([before, after], i) => <tr key={i}><Cell line={before} side="old" pick={pick} /><Cell line={after} side="new" pick={pick} /></tr>)
                        : hunk.lines.map((line, i) => <tr key={i}><Num line={line} side="old" pick={line.new ? undefined : pick} /><Num line={line} side="new" pick={pick} /><td className={line.kind}>{line.text}</td></tr>)}
                    </tbody>
                  ))}
                </table>
              )
            )}
          </section>
        );
      })}
      {diff.truncated && <p className="hint">{tr("Pokazuję początek zmian. Resztę obejrzysz w repozytorium.", "Showing the beginning of the changes. View the rest in the repository.")}</p>}
    </div>
  );
}
