import type { RunContext, Screenshot } from "@command-center/contracts";
import { useEffect, useState } from "react";
import { call } from "./api.ts";
import { LivePreview } from "./LivePreview.tsx";
import { type LineComment, commentsPrompt } from "./comments.ts";
import { errorText, formatClock, formatCount, pluginLabel } from "./texts.ts";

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
          <label>{picked.path}:{picked.line}<input autoFocus value={text} onChange={(event) => setText(event.target.value)} onKeyDown={(event) => event.key === "Escape" && onPicked()} placeholder="Co zmienić w tym wierszu?" /></label>
          <button type="submit" disabled={text.trim() === ""}>Dodaj</button>
        </form>
      )}
      {comments.length > 0 && (
        <>
          <ul className="plain">
            {comments.map((c, i) => (
              <li key={`${c.path}:${c.line}:${i}`}><code>{c.path}:{c.line}</code> {c.comment} <button type="button" className="link" onClick={() => onChange(comments.filter((_, n) => n !== i))}>Usuń</button></li>
            ))}
          </ul>
          <button type="button" className="primary" disabled={busy} onClick={() => onSend(commentsPrompt(comments))}>Wyślij do Claude ({comments.length})</button>
        </>
      )}
    </div>
  );
}

const views = [["ios", "Symulator"], ["browser", "Przeglądarka"], ["shots", "Zrzuty"]] as const;
type View = (typeof views)[number][0];

/** The simulator and the browser live, and the pictures the agent took. */
export function Preview({ id, tick }: { id: string; tick: number }) {
  const [view, setView] = useState<View>(() => views.find(([v]) => v === localStorage.getItem("preview"))?.[0] ?? "ios");
  return (
    <div className="preview">
      <div className="switch" role="radiogroup" aria-label="Co pokazać">
        {views.map(([v, label]) => (
          <button key={v} type="button" role="radio" aria-checked={view === v} onClick={() => { localStorage.setItem("preview", v); setView(v); }}>{label}</button>
        ))}
      </div>
      {view === "shots" ? <Shots id={id} tick={tick} /> : <LivePreview key={view} source={view} />}
    </div>
  );
}

/** What the agent looked at, newest first. */
function Shots({ id, tick }: { id: string; tick: number }) {
  const [shots, setShots] = useState<Screenshot[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => void call("runs.screenshots", { id }).then(setShots, (e) => setError(errorText(e))), [id, tick]);
  if (error) return <p className="error">{error}</p>;
  if (!shots) return <p className="hint">Wczytuję…</p>;
  if (shots.length === 0) return <p className="hint">Agent nie oglądał w tej pracy przeglądarki ani symulatora.</p>;
  return (
    <div className="shots">
      {shots.map((s) => (
        <figure key={s.at}>
          <figcaption>{s.tool === "browser" ? "Przeglądarka" : "Symulator"}, {formatClock(s.at)}</figcaption>
          <img alt={`Zrzut z ${formatClock(s.at)}`} src={`data:image/png;base64,${s.png}`} />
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
      <summary>Co dostaje Claude od aplikacji</summary>
      {context && (
        <>
          <p className="hint">Pliki instrukcji w kopii: {context.files.length === 0 ? "brak" : context.files.map((f) => `${f.path} (${formatCount(f.chars)} znaków)`).join(", ")}.</p>
          <p className="hint">Pluginy i łączniki: {context.plugins.map(pluginLabel).join(", ") || "brak"}.</p>
          <pre>{context.guidance}</pre>
        </>
      )}
    </details>
  );
}
