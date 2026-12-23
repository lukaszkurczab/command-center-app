import { useEffect, useState } from "react";
import { call } from "./api.ts";
import { ErrorLine, Section, useAction } from "./ui.tsx";

/** Free memory and the loaded model, with a way to take the memory back. */
export function Resources() {
  const [state, setState] = useState<{ freePercent: number | null; models: string[] } | null>(null);
  const { busy, error, run } = useAction();
  const load = async () => setState(await call("system.resources", {}));
  useEffect(() => void run(load), []);
  return (
    <Section title="Zasoby Maca" action={<button type="button" disabled={busy} onClick={() => void run(load)}>Odśwież</button>}>
      <dl className="kv">
        <div><dt>Wolna pamięć</dt><dd>{state?.freePercent === null || !state ? "—" : `${state.freePercent}%`}</dd></div>
        <div><dt>Model w pamięci</dt><dd>{state?.models.join(", ") || "żaden"}</dd></div>
      </dl>
      {state && state.models.length > 0 && <button type="button" disabled={busy} onClick={() => void run(async () => { await call("ollama.unload", {}); await load(); })}>Zwolnij model</button>}
      <ErrorLine text={error} />
    </Section>
  );
}
