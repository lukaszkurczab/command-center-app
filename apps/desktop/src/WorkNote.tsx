import { useState } from "react";
import { ApiError, call } from "./api.ts";
import { errorText } from "./texts.ts";

export const noteEntry = (title: string, reply: string, day: string) => `## ${day} — ${title}\n\n${reply.replace(/^(Commit|Niesprawdzone):.*$/gm, "").trim()}\n`;

/** Proposes "what changed and why" for the project's decision log; written only on the click that shows it was read. */
export function WorkNote({ project, title, reply }: { project: string; title: string; reply: string }) {
  const [text, setText] = useState<string | null>(null);
  const [state, setState] = useState<string | null>(null);
  const path = `${project}/Decyzje i zmiany.md`;
  if (reply.trim() === "") return null;
  const save = async () => {
    try {
      const file = await call("notes.raw", { path }).catch((e) => { if (e instanceof ApiError && e.code === "NOT_FOUND") return null; throw e; });
      await call("notes.save", { path, hash: file?.hash ?? null, text: `${file ? file.text.replace(/\n*$/, "\n\n") : "# Decyzje i zmiany\n\n"}${text}` });
      setText(null);
      setState("Zapisane w sejfie.");
    } catch (e) {
      setState(errorText(e));
    }
  };
  return (
    <>
      <button type="button" title={`Dopisuje do ${path}`} onClick={() => { setState(null); setText(noteEntry(title, reply, new Date().toISOString().slice(0, 10))); }}>Notatka</button>
      {state && <small role="status">{state}</small>}
      {text !== null && (
        <div className="palette-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setText(null)}>
          <div className="palette quick-add" role="dialog" aria-label="Notatka po pracy">
            <p className="hint">{path}</p>
            <textarea aria-label="Treść notatki" rows={12} value={text} onChange={(e) => setText(e.target.value)} />
            <div className="buttons"><button type="button" onClick={() => setText(null)}>Anuluj</button><button type="button" className="primary" onClick={() => void save()}>Zapisz</button></div>
          </div>
        </div>
      )}
    </>
  );
}
