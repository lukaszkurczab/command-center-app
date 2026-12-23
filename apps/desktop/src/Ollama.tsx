import type { LocalModelStatus } from "@command-center/contracts";
import { useEffect, useState } from "react";
import { call, onRuntimeNotification } from "./api.ts";
import { ErrorLine, Section, useAction } from "./ui.tsx";

export function useLocalModel() {
  const [status, setStatus] = useState<LocalModelStatus | null>(null);
  useEffect(() => {
    const subscription = onRuntimeNotification({ "ollama.statusChanged": setStatus });
    void subscription.then(async () => setStatus(await call("ollama.status", {})));
    return () => void subscription.then((unsubscribe) => unsubscribe());
  }, []);
  return [status, setStatus] as const;
}

export function describeLocalModel(status: LocalModelStatus | null): { tone: "good" | "wait" | "bad"; text: string } {
  if (!status || status.status === "unknown") return { tone: "wait", text: "Sprawdzam Ollamę…" };
  if (status.reason === "unreachable") return { tone: "bad", text: "Ollama nie działa. Uruchom ją, a czekające zadania ruszą same." };
  if (status.reason === "model_missing") return { tone: "bad", text: `W Ollamie nie ma modelu ${status.model}. Aplikacja sama niczego nie pobiera.` };
  if (status.reason === "untested_version") {
    return { tone: "wait", text: `Gotowe, ale Ollama ${status.version} nie była sprawdzona z tą aplikacją (sprawdzona: ${status.testedVersion}).` };
  }
  return { tone: "good", text: `Gotowe: ${status.model}, Ollama ${status.version}` };
}

export function LocalModelLine() {
  const [status, setStatus] = useLocalModel();
  const { busy, error, run } = useAction();
  const { tone, text } = describeLocalModel(status);
  return (
    <div>
      <div className="row">
        <span className="status" role="status" data-tone={tone}>{text}</span>
        <button type="button" disabled={busy} onClick={() => void run(async () => setStatus(await call("ollama.check", {})))}>Sprawdź</button>
      </div>
      {status?.reason === "model_missing" && <p className="hint">Pobierz go w Terminalu: <code>ollama pull {status.model}</code>. Inny model wybierzesz w Ustawieniach.</p>}
      <ErrorLine text={error} />
    </div>
  );
}

export function LocalModelSetting() {
  const [status] = useLocalModel();
  const [saved, setSaved] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  useEffect(() => void run(async () => setSaved((await call("settings.get", {})).ollamaModel)), []);
  const installed = status?.models ?? [];
  const options = saved && !installed.includes(saved) ? [saved, ...installed] : installed;
  return (
    <Section title="Model lokalny" hint="Modele zainstalowane w Ollamie. Zadania pomocnicze sprawdziliśmy tylko na qwen3.5:9b.">
      <form>
        <select
          aria-label="Model lokalny" disabled={busy || saved === null} value={saved ?? ""}
          onChange={(event) => void run(async () => setSaved((await call("settings.update", { ollamaModel: event.target.value })).ollamaModel))}
        >
          {options.map((name) => <option key={name} value={name}>{installed.includes(name) ? name : `${name} (niezainstalowany)`}</option>)}
        </select>
      </form>
      <ErrorLine text={error} />
    </Section>
  );
}
