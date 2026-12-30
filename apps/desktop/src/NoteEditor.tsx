import { tr } from "@command-center/contracts";
import type { NoteFile } from "@command-center/contracts";
import { useEffect, useState } from "react";
import { call } from "./api.ts";
import { ConfirmButton, ErrorLine, useAction } from "./ui.tsx";

/** Editing a note by hand. Nothing reaches the disk without "Zapisz". */
export function NoteEditor({ path, create, waiting, onSaved, onClose, onDeleted }: {
  /** An existing note, or with `create` the vault for a new one. */
  path: string;
  create?: boolean;
  /** Said in the empty field until the note is read. */
  waiting?: string;
  onSaved: (path: string) => void;
  onClose: () => void;
  onDeleted?: () => void;
}) {
  const [file, setFile] = useState<NoteFile | null>(null);
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const { busy, error, run } = useAction();
  useEffect(() => {
    if (!create) void run(async () => { const loaded = await call("notes.raw", { path }); setFile(loaded); setText(loaded.text); });
  }, [path, create]);

  const save = () => run(async () => {
    const target = create ? `${path}/${name.trim().replace(/\.md$/, "")}.md` : path;
    const saved = await call("notes.save", { path: target, text, hash: create ? null : file!.hash });
    setFile(saved);
    onSaved(target);
  });

  return (
    <div className="note-editor">
      {create && <input aria-label={tr("Nazwa notatki", "Note name")} placeholder={tr("Nazwa notatki (może zawierać folder, np. Plans/Nowy plan)", "Note name (can include a folder, e.g. Plans/New plan)")} value={name} onChange={(e) => setName(e.target.value)} />}
      <textarea aria-label={tr("Treść notatki", "Note text")} spellCheck={false} rows={16} placeholder={!create && file === null && !error ? waiting : undefined} value={text} onChange={(e) => setText(e.target.value)} />
      <ErrorLine text={error} />
      <div className="actions">
        <button type="button" className="primary" disabled={busy || (create ? name.trim() === "" : file === null || text === file.text)} onClick={() => void save()}>{tr("Zapisz", "Save")}</button>
        <button type="button" onClick={onClose}>{tr("Zamknij", "Close")}</button>
        {!create && onDeleted && <ConfirmButton label={tr("Usuń", "Remove")} confirm={tr("Przenieść do kosza?", "Move to trash?")} disabled={busy || file === null} onConfirm={() => void run(async () => { await call("notes.delete", { path, hash: file!.hash }); onDeleted(); })} />}
      </div>
    </div>
  );
}
