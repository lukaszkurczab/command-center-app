import { tr } from "@command-center/contracts";
import type { RunContext, Screenshot, TaskResult } from "@command-center/contracts";
import { useEffect, useState } from "react";
import { call } from "./api.ts";
import { type LineComment, commentsPrompt } from "./comments.ts";
import { RichText } from "./Diagram.tsx";
import { Icon } from "./Icons.tsx";
import { errorText, formatClock, formatCount, formatSize, pluginLabel } from "./texts.ts";

/** Comments on lines of the diff, gathered and sent as one follow-up. */
export function Comments({ picked, comments, busy, onChange, onPicked, onSend }: {
  picked: Omit<LineComment, "comment"> | null;
  comments: LineComment[];
  busy: boolean;
  onChange: (comments: LineComment[]) => void;
  onPicked: () => void;
  onSend: (prompt: string) => void;
}) {
  const [text, setText] = useState("");
  useEffect(() => setText(""), [picked]);
  if (!picked && comments.length === 0) return null;
  return (
    <div className="comments">
      {picked && (
        <form onSubmit={(event) => { event.preventDefault(); if (text.trim() === "") return; onChange([...comments, { ...picked, comment: text }]); onPicked(); }}>
          <label>{picked.path}:{picked.line}<input autoFocus value={text} onChange={(event) => setText(event.target.value)} onKeyDown={(event) => event.key === "Escape" && onPicked()} placeholder={tr("Co zmienić w tym wierszu?", "What should change in this line?")} /></label>
          <button type="submit" disabled={text.trim() === ""}>{tr("Dodaj", "Add")}</button>
        </form>
      )}
      {comments.length > 0 && (
        <>
          <ul className="plain">
            {comments.map((c, i) => (
              <li key={`${c.path}:${c.line}:${i}`}><code>{c.path}:{c.line}</code> {c.comment} <button type="button" className="link" onClick={() => onChange(comments.filter((_, n) => n !== i))}>{tr("Usuń", "Remove")}</button></li>
            ))}
          </ul>
          <button type="button" className="primary" disabled={busy} onClick={() => onSend(commentsPrompt(comments))}>{tr("Wyślij do Claude (", "Send to Claude (")}{comments.length})</button>
        </>
      )}
    </div>
  );
}

/** What the agent looked at, newest first. */
export function Artifacts({ id, tick }: { id: string; tick: number }) {
  const [shots, setShots] = useState<Screenshot[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => void call("runs.screenshots", { id }).then(setShots, (e) => setError(errorText(e))), [id, tick]);
  if (error) return <p className="error">{error}</p>;
  if (!shots) return <p className="hint">{tr("Wczytuję…", "Loading…")}</p>;
  if (shots.length === 0) return <p className="hint">{tr("Agent nie oglądał w tej pracy przeglądarki ani symulatora.", "The agent did not look at a browser or simulator in this task.")}</p>;
  return (
    <div className="shots">
      {shots.map((s) => (
        <figure key={s.at}>
          <figcaption>{s.tool === "browser" ? tr("Przeglądarka", "Browser") : tr("Symulator", "Simulator")}, {formatClock(s.at)}</figcaption>
          <img alt={tr(`Zrzut z ${formatClock(s.at)}`, `Screenshot from ${formatClock(s.at)}`)} src={`data:image/png;base64,${s.png}`} />
          {s.text && <pre>{s.text.slice(0, 2_000)}</pre>}
        </figure>
      ))}
    </div>
  );
}

/** What the app gives Claude besides the conversation, to spot what is too much or contradicts itself. */
export function GivenContext({ id }: { id: string }) {
  const [context, setContext] = useState<RunContext | null>(null);
  return (
    <details onToggle={(event) => { if (event.currentTarget.open && !context) void call("runs.context", { id }).then(setContext, () => {}); }}>
      <summary>{tr("Co dostaje Claude od aplikacji", "What Claude gets from the app")}</summary>
      {context && (
        <>
          <p className="hint">{tr("Pliki instrukcji w kopii: ", "Instruction files in the copy: ")}{context.files.length === 0 ? tr("brak", "none") : context.files.map((f) => tr(`${f.path} (${formatCount(f.chars)} znaków)`, `${f.path} (${formatCount(f.chars)} characters)`)).join(", ")}.</p>
          <p className="hint">{tr("Pluginy i łączniki: ", "Plugins and connectors: ")}{context.plugins.map(pluginLabel).join(", ") || tr("brak", "none")}.</p>
          <pre>{context.guidance}</pre>
        </>
      )}
    </details>
  );
}

/** What the task made for the owner to look at: each file once, its versions side by side. */
export function Results({ id, tick }: { id: string; tick: number }) {
  const [results, setResults] = useState<TaskResult[]>([]);
  useEffect(() => void call("runs.results", { id }).then(setResults, () => {}), [id, tick]);
  const files = Map.groupBy(results, (r) => r.name);
  if (files.size === 0) return null;
  return (
    <section className="results" aria-label={tr("Wyniki do obejrzenia", "Results to look at")}>
      {[...files].map(([name, versions]) => <ResultCard key={name} id={id} versions={versions} />)}
    </section>
  );
}

/** One file; `versions` are newest first, and the newest shows until the owner picks another. */
function ResultCard({ id, versions }: { id: string; versions: TaskResult[] }) {
  const [picked, setPicked] = useState<number | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const shown = versions.find((v) => v.at === picked) ?? versions[0]!;
  return (
    <figure className="result" data-kind={shown.kind}>
      <figcaption>
        <strong title={shown.name}>{shown.title || shown.name}</strong>
        {versions.length > 1 && (
          <span className="versions" role="group" aria-label={tr("Wersje", "Versions")}>
            {versions.map((v, i) => (
              <button key={v.at} type="button" aria-pressed={v === shown} title={formatClock(v.at)} onClick={() => { setPicked(v.at); setSaved(null); }}>v{versions.length - i}</button>
            ))}
          </span>
        )}
        <span className="hint">{formatSize(shown.size)}, {formatClock(shown.at)}</span>
        <button type="button" onClick={() => void call("runs.saveResult", { id, at: shown.at }).then((r) => setSaved(r.path), (e) => setSaved(errorText(e)))}>{tr("Zapisz w Pobranych", "Save to Downloads")}</button>
      </figcaption>
      <ResultBody key={shown.at} id={id} result={shown} />
      {saved && <p className="hint" role="status">{saved}</p>}
    </figure>
  );
}

/** Reads the file in pieces. A film or a sound waits for a click, so opening a task does not move 25 MB. */
function ResultBody({ id, result }: { id: string; result: TaskResult }) {
  const heavy = result.kind === "video" || result.kind === "audio";
  const [wanted, setWanted] = useState(!heavy);
  const [done, setDone] = useState(0);
  const [content, setContent] = useState<{ url: string; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!wanted) return;
    let live = true, url = "";
    void (async () => {
      const pieces: Uint8Array<ArrayBuffer>[] = [];
      let offset: number | null = 0;
      while (offset !== null && live) {
        const piece: { data: string; next: number | null } = await call("runs.result", { id, at: result.at, offset });
        pieces.push(Uint8Array.from(atob(piece.data), (c) => c.charCodeAt(0)));
        offset = piece.next;
        setDone(pieces.reduce((sum, p) => sum + p.length, 0));
      }
      if (!live) return;
      const blob = new Blob(pieces, { type: result.type });
      url = URL.createObjectURL(blob);
      setContent({ url, text: result.kind === "text" ? await blob.text() : "" });
    })().catch((e) => live && setError(errorText(e)));
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [wanted]);
  if (error) return <p className="error">{error}</p>;
  if (!wanted) return <button type="button" className="result-play" onClick={() => setWanted(true)}><Icon name="play" />{result.kind === "video" ? tr("Odtwórz film", "Play the film") : tr("Odtwórz dźwięk", "Play the sound")}</button>;
  if (!content) return <progress max={result.size} value={done} aria-label={tr("Wczytuję wynik", "Loading the result")} />;
  if (result.kind === "video") return <video controls autoPlay src={content.url} />;
  if (result.kind === "audio") return <audio controls autoPlay src={content.url} />;
  if (result.kind === "image") return <img alt={result.title || result.name} src={content.url} />;
  return (
    <div className="result-text">
      <RichText text={content.text} />
      <button type="button" onClick={() => void navigator.clipboard.writeText(content.text).then(() => setCopied(true), () => {})}><Icon name={copied ? "check" : "copy"} />{copied ? tr("Skopiowano", "Copied") : tr("Kopiuj tekst", "Copy the text")}</button>
    </div>
  );
}
