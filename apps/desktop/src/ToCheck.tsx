import { tr } from "@command-center/contracts";
import type { Project, RunSummary } from "@command-center/contracts";
import { useState } from "react";
import { acceptance } from "./acceptance.ts";
import { call } from "./api.ts";
import { toCheck } from "./attention.ts";
import { projectLabel } from "./texts.ts";
import { ErrorLine, Section, useAction } from "./ui.tsx";

const seenKey = "acceptanceSeen";
const readSeen = (): string[] => { try { return JSON.parse(localStorage.getItem(seenKey) ?? "[]") as string[]; } catch { return []; } };

/** Everything the owner has to check by hand: the version just installed, and the points only they can check, by project. */
export function ToCheckList({ runs, projects, installed, onOpenRun }: { runs: RunSummary[]; projects: Project[]; installed: boolean; onOpenRun: (id: string) => void }) {
  const [seen, setSeen] = useState(readSeen);
  const { busy, error, run } = useAction();
  const fresh = installed ? acceptance.filter((a) => !seen.includes(a.id)) : [];
  const groups = toCheck(runs, projects);
  if (fresh.length === 0 && groups.length === 0) return null;
  const see = (id: string) => {
    const next = [...readSeen(), id];
    localStorage.setItem(seenKey, JSON.stringify(next));
    setSeen(next);
  };
  return (
    <Section title={tr("Do sprawdzenia przez Ciebie", "For you to check")}>
      <ErrorLine text={error} />
      {fresh.length > 0 && (
        <details>
          <summary>{tr("Nowa wersja Command Center: ", "New version of Command Center: ")}{fresh.length}</summary>
          <ul className="tasks checks">
            {fresh.map((a) => <li key={a.id}><input type="checkbox" aria-label={tr(`Sprawdzone: ${a.text}`, `Checked: ${a.text}`)} checked={false} onChange={() => see(a.id)} /><div>{a.text}</div></li>)}
          </ul>
        </details>
      )}
      {groups.map((g) => (
        <details key={g.project}>
          <summary>{projectLabel(g.project)}: {g.vault.length + g.runs.reduce((sum, r) => sum + r.items.length, 0)}</summary>
          <ul className="tasks checks">
            {g.runs.flatMap((r) => r.items.map((item) => (
              <li key={`${r.id} ${item}`}>
                <input type="checkbox" aria-label={tr(`Sprawdzone: ${item}`, `Checked: ${item}`)} checked={false} disabled={busy} onChange={() => void run(() => call("runs.ownerChecked", { id: r.id, item }))} />
                <div>{item}</div>
                <span className="buttons"><button type="button" title={r.title} onClick={() => onOpenRun(r.id)}>{tr("Otwórz pracę", "Open task")}</button></span>
              </li>
            )))}
            {g.vault.map((item) => <li key={item}><div>{item} <small>{tr("(z sejfu, wynik wpisz tam)", "(from the vault, write the result there)")}</small></div></li>)}
          </ul>
        </details>
      ))}
    </Section>
  );
}
