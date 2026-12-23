import type { NoteFile } from "@command-center/contracts";
import { useEffect, useRef, useState } from "react";
import { call } from "./api.ts";
import { ConfirmButton, ErrorLine, useAction } from "./ui.tsx";

const limit = 6_000;

/**
 * Editing a note by hand, with the local model as an optional helper. Its answer is only a proposal:
 * nothing reaches the disk without "Zapisz".
 */
export function NoteEditor({ path, create, onSaved, onClose, onDeleted }: {
  /** An existing note, or with `create` the vault for a new one. */
  path: string;
  create?: boolean;
  onSaved: (path: string) => void;
  onClose: () => void;
  onDeleted?: () => void;
}) {
  const [file, setFile] = useState<NoteFile | null>(null);
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [instruction, setInstruction] = useState("");
  const [proposal, setProposal] = useState<{ start: number; end: number; old: string; text: string } | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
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
  const ask = () => run(async () => {
    const box = area.current!;
    const selected = box.selectionStart !== box.selectionEnd;
    const [start, end] = selected ? [box.selectionStart, box.selectionEnd] : [0, text.length];
    const old = text.slice(start, end);
    if (old.length > limit) throw new Error("Zaznacz fragment: cała notatka jest za długa dla modelu Qwen.");
    const answer = await call("notes.assist", { instruction, text: old });
    setProposal({ start, end, old, text: answer.text });
  });

  return (
    <div className="note-editor">
      {create && <input aria-label="Nazwa notatki" placeholder="Nazwa notatki (może zawierać folder, np. Plans/Nowy plan)" value={name} onChange={(e) => setName(e.target.value)} />}
      <textarea ref={area} aria-label="Treść notatki" spellCheck={false} rows={16} value={text} readOnly={proposal !== null} onChange={(e) => setText(e.target.value)} />
      {proposal ? (
        <div className="proposal">
          <strong>Propozycja modelu Qwen</strong>
          <small>Wierszy było {proposal.old.split("\n").length}, jest {proposal.text.split("\n").length}. Sprawdź, czy nic nie zginęło.</small>
          <pre>{proposal.text}</pre>
          <div className="actions">
            <button type="button" className="primary" onClick={() => { setText(text.slice(0, proposal.start) + proposal.text + text.slice(proposal.end)); setProposal(null); }}>Wstaw</button>
            <button type="button" onClick={() => setProposal(null)}>Odrzuć</button>
          </div>
        </div>
      ) : (
        <div className="assist">
          <input aria-label="Polecenie dla modelu Qwen" placeholder="Poproś model Qwen o zmianę zaznaczonego fragmentu albo całości" value={instruction} onChange={(e) => setInstruction(e.target.value)} />
          <button type="button" disabled={busy || instruction.trim() === ""} onClick={() => void ask()}>{busy ? "Pracuję…" : "Popraw z Qwen"}</button>
        </div>
      )}
      <ErrorLine text={error} />
      <div className="actions">
        <button type="button" className="primary" disabled={busy || proposal !== null || (create ? name.trim() === "" : file === null || text === file.text)} onClick={() => void save()}>Zapisz</button>
        <button type="button" onClick={onClose}>Zamknij</button>
        {!create && onDeleted && <ConfirmButton label="Usuń" confirm="Przenieść do kosza?" disabled={busy || file === null} onConfirm={() => void run(async () => { await call("notes.delete", { path, hash: file!.hash }); onDeleted(); })} />}
      </div>
    </div>
  );
}
