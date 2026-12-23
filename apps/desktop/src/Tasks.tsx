import type { Agenda } from "@command-center/contracts";
import { useState } from "react";
import { call } from "./api.ts";
import { errorText } from "./texts.ts";
import { ErrorLine } from "./ui.tsx";

export type Task = Agenda["sections"][number]["tasks"][number];
export const taskOrder = (text: string) => `Zadanie z mojej listy: ${text.replaceAll("*", "")}\n\nWykonaj to zadanie. Jeśli to nie jest praca w repozytorium albo wymaga mojej decyzji, niczego nie zmieniaj i zapytaj.`;

/** Open tasks with something to do with each: tick it, change it, hand it to Claude, put it in the calendar. */
export function Tasks({ tasks, limit, onChanged, onDelegate, onBlock }: { tasks: Task[]; limit: number; onChanged: () => void; onDelegate: (prompt: string) => void; onBlock: (title: string) => void }) {
  const [all, setAll] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const update = (task: Task, change: { done?: boolean; text?: string }) => {
    setError(null);
    void call("tasks.update", { path: task.path, line: task.line, before: task.raw, ...change }).then(onChanged, (e) => { setError(errorText(e)); onChanged(); });
  };
  const key = (t: Task) => `${t.path}:${t.line}`;
  return (
    <>
      <ErrorLine text={error} />
      <ul className="tasks">
        {(all ? tasks : tasks.slice(0, limit)).map((t) => (
          <li key={key(t)}>
            <input type="checkbox" aria-label={`Zrobione: ${t.text}`} checked={/^\s*- \[[xX]\]/.test(t.raw)} onChange={(e) => update(t, { done: e.target.checked })} />
            {editing === key(t) ? (
              <form onSubmit={(e) => { e.preventDefault(); setEditing(null); if (text.trim()) update(t, { text: text.trim() }); }}>
                <input autoFocus aria-label="Treść zadania" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setEditing(null)} />
              </form>
            ) : (
              <div>{t.due && <strong>{new Date(`${t.due}T12:00:00`).toLocaleDateString("pl-PL", { day: "numeric", month: "short" })} </strong>}{t.text.replaceAll("*", "")}</div>
            )}
            <span className="buttons">
              <button type="button" onClick={() => onDelegate(taskOrder(t.text))}>Zleć Claude</button>
              <button type="button" onClick={() => onBlock(t.text.replaceAll("*", "").slice(0, 200))}>Zaplanuj</button>
              <button type="button" onClick={() => { setEditing(key(t)); setText(t.raw.replace(/^\s*- \[[ xX]\]\s+/, "")); }}>Edytuj</button>
              <button type="button" onClick={() => void call("notes.openObsidian", { path: t.path }).catch((e) => setError(errorText(e)))}>Notatka</button>
            </span>
          </li>
        ))}
      </ul>
      {tasks.length > limit && <button type="button" onClick={() => setAll(!all)}>{all ? "Pokaż mniej" : `Pokaż wszystkie (${tasks.length})`}</button>}
    </>
  );
}
