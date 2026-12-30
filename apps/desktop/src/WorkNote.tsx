import { tr } from "@command-center/contracts";
import { useState } from "react";
import { ApiError, call } from "./api.ts";
import { errorText } from "./texts.ts";
import { ErrorLine } from "./ui.tsx";

export const noteEntry = (title: string, reply: string, day: string) => `## ${day} — ${title}\n\n${reply.replace(/^(Commit|Niesprawdzone):.*$/gm, "").trim()}\n`;

/** Proposes "what changed and why" for the project's decision log; written only on the click that shows it was read. */
export function WorkNote({ project, title, reply, onClose }: { project: string; title: string; reply: string; onClose: () => void }) {
  const [text, setText] = useState(() => noteEntry(title, reply, new Date().toISOString().slice(0, 10)));
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const path = `${project}/Decyzje i zmiany.md`;
  const save = async () => {
    setError(null);
    try {
      const file = await call("notes.raw", { path }).catch((e) => { if (e instanceof ApiError && e.code === "NOT_FOUND") return null; throw e; });
      await call("notes.save", { path, hash: file?.hash ?? null, text: `${file ? file.text.replace(/\n*$/, "\n\n") : "# Decyzje i zmiany\n\n"}${text}` });
      setSaved(true);
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <div className="palette-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette quick-add" role="dialog" aria-label={tr("Notatka po pracy", "Note after the work")}>
        <p className="hint">{path}</p>
        {saved ? <p role="status">{tr("Zapisane w sejfie.", "Saved in the vault.")}</p> : <textarea autoFocus aria-label={tr("Treść notatki", "Note text")} rows={12} value={text} onChange={(e) => setText(e.target.value)} />}
        <ErrorLine text={error} />
        <div className="buttons">
          <button type="button" onClick={onClose}>{saved ? tr("Zamknij", "Close") : tr("Anuluj", "Cancel")}</button>
          {!saved && <button type="button" className="primary" onClick={() => void save()}>{tr("Zapisz", "Save")}</button>}
        </div>
      </div>
    </div>
  );
}
