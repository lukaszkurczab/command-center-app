import {
  contentRetentionDays, type HelperResult, type HelperTask, helperTasks, type JobDetail, type JobSource, type JobSummary,
  type Repository, type RoutingDecision, type ModelStats,
} from "@command-center/contracts";
import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useState } from "react";
import { call } from "./api.ts";
import { LocalModelLine } from "./Ollama.tsx";
import {
  complexityText, fileStatusText, formatAgo, formatCount, formatDuration, formatTime, jobFailureText, jobStatusText, kindText, outcomeText,
  providerText, ruleText, severityText, taskText,
} from "./texts.ts";
import { ConfirmButton, ErrorLine, Field, useAction, sendOnEnter } from "./ui.tsx";

const tones: Partial<Record<JobSummary["status"], "good" | "wait" | "bad">> = {
  running: "wait", awaiting_claude: "wait", completed: "good", failed: "bad",
};

export function LocalInspector({ stats, detail }: { stats: ModelStats | null; detail?: JobDetail | null }) {
  return (
    <aside className="pane inspector" aria-label="Model lokalny">
      <div className="pane-head"><strong>Model lokalny</strong></div>
      <div className="pane-body">
        <div>
          <h3>Model lokalny</h3>
          <LocalModelLine />
        </div>
        {detail && (
          <div>
            <h3>To zadanie</h3>
            <dl className="kv">
              <div><dt>Rodzaj</dt><dd>{taskText[detail.task].name}</dd></div>
              <div><dt>Wykonawca</dt><dd>{providerText[detail.routing.provider]}</dd></div>
              <div><dt>Wybór</dt><dd>{detail.routing.decidedBy === "user" ? "Twoja decyzja" : "router"}</dd></div>
              <div><dt>Wejście</dt><dd>{formatCount(detail.inputChars)} znaków</dd></div>
              {detail.usage && <div><dt>Tokeny lokalne</dt><dd>{formatCount(detail.usage.inputTokens + detail.usage.outputTokens)}</dd></div>}
              {detail.startedAt && detail.finishedAt && <div><dt>Czas</dt><dd>{formatDuration(detail.finishedAt - detail.startedAt)}</dd></div>}
              {detail.attempts > 1 && <div><dt>Próby</dt><dd>{detail.attempts}</dd></div>}
            </dl>
          </div>
        )}
        {stats && stats.calls > 0 && (
          <div>
            <h3>Model, 7 dni</h3>
            <dl className="kv">
              <div><dt>Wywołania</dt><dd>{formatCount(stats.calls)}{stats.failures > 0 && `, nieudane: ${formatCount(stats.failures)}`}</dd></div>
              <div><dt>Odpowiedź, średnio</dt><dd>{formatDuration(stats.answerMs)}</dd></div>
              <div><dt>Zimne starty</dt><dd>{formatCount(stats.coldStarts)}{stats.coldStarts > 0 && `, po ${formatDuration(stats.coldLoadMs)}`}</dd></div>
              <div><dt>Tokeny</dt><dd>{formatCount(stats.inputTokens + stats.outputTokens)}</dd></div>
            </dl>
          </div>
        )}
      </div>
    </aside>
  );
}

export function NewLocalJob({ visible, onCreated }: { visible: boolean; onCreated: (id: string) => void }) {
  const [task, setTask] = useState<HelperTask>("summarize_context");
  const [text, setText] = useState("");
  const [file, setFile] = useState<string | null>(null);
  const [repositories, setRepositories] = useState<Repository[]>([]);
  const [repositoryId, setRepositoryId] = useState("");
  const [decision, setDecision] = useState<RoutingDecision | null>(null);
  const [toClaude, setToClaude] = useState(false);
  const { busy, error, run } = useAction();

  useEffect(() => {
    let current = true;
    void run(async () => {
      const next = await call("router.preview", { task });
      if (current) setDecision(next);
    });
    return () => { current = false; };
  }, [task]);
  useEffect(() => {
    if (visible) void run(async () => setRepositories(await call("repositories.list", {}))); // may have changed in the settings
  }, [visible]);

  const submit = async () => {
    const source: JobSource = file ? { kind: "file", path: file } : { kind: "text", text };
    const repository = task === "summarize_run" && repositories.some((r) => r.id === repositoryId) ? repositoryId : null;
    const created = await call("jobs.submit", { task, source, repositoryId: repository, ...(toClaude ? { provider: "claude_code" as const } : {}) });
    setText("");
    setFile(null);
    setToClaude(false);
    onCreated(created.id);
  };
  return (
    <div className="new-run">
      <form className="stack" onSubmit={(event) => { event.preventDefault(); void run(submit); }}>
        <Field label="Co zrobić" hint={taskText[task].hint}>
          <select value={task} onChange={(event) => setTask(event.target.value as HelperTask)}>
            {helperTasks.map((name) => <option key={name} value={name}>{taskText[name].name}</option>)}
          </select>
        </Field>
        {task === "summarize_run" && (
          <Field label="Repozytorium" hint="Pokażemy pliki, które są w nim teraz zmienione, a jeszcze niezatwierdzone.">
            <select value={repositoryId} onChange={(event) => setRepositoryId(event.target.value)}>
              <option value="">bez repozytorium</option>
              {repositories.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </Field>
        )}
        {file ? (
          <div className="row">
            <code>{file}</code>
            <button type="button" onClick={() => setFile(null)}>Usuń plik</button>
          </div>
        ) : (
          <textarea aria-label="Tekst" placeholder="Wklej tekst albo wybierz plik" spellCheck={false} value={text} onKeyDown={sendOnEnter} onChange={(event) => setText(event.target.value)} />
        )}
        {decision && (
          <Field
            label="Kto to zrobi"
            hint={toClaude
              ? "Twoja decyzja. Zadanie poczeka tu jako propozycja; pracę dla Claude zlecisz jako nowe zadanie."
              : `Wybór routera: ${ruleText[decision.rule]}.`}
          >
            <select value={toClaude ? "claude_code" : decision.provider} onChange={(event) => setToClaude(event.target.value === "claude_code")}>
              <option value={decision.provider}>{providerText[decision.provider]}</option>
              <option value="claude_code">{providerText.claude_code}</option>
            </select>
          </Field>
        )}
        <div className="buttons">
          <button type="submit" className="primary" disabled={busy || (!file && text.trim() === "")}>Dodaj zadanie</button>
          <button
            type="button" disabled={busy}
            onClick={() => void run(async () => { const path = await open({ title: "Wybierz plik tekstowy" }); if (path) setFile(path); })}
          >
            Wybierz plik…
          </button>
        </div>
        <p className="hint">Tekst i wynik usuwamy po {contentRetentionDays} dniach. Zostają tylko liczby i decyzje.</p>
      </form>
      <ErrorLine text={error} />
    </div>
  );
}

export function JobPane({ job, stats, now, onDeleted }: { job: JobSummary; stats: ModelStats | null; now: number; onDeleted: () => void }) {
  const [detail, setDetail] = useState<JobDetail | null>(null);
  const { busy, error, run } = useAction();
  const { id, status } = job;
  const open = status === "queued" || status === "running";
  const purged = job.contentPurgedAt !== null;
  const proposed = job.escalation?.status === "pending";
  useEffect(() => void run(async () => setDetail(await call("jobs.get", { id }))), [id, job.version]);

  const action = (label: string, method: "jobs.cancel" | "jobs.skip" | "jobs.retry" | "jobs.dismissEscalation") => (
    <button type="button" disabled={busy} onClick={() => void run(() => call(method, { id }))}>{label}</button>
  );
  const reroute = (label: string, provider: "ollama" | "claude_code") => (
    <button type="button" disabled={busy} onClick={() => void run(() => call("jobs.reroute", { id, provider }))}>{label}</button>
  );
  const shown = detail && detail.id === id ? detail : null;
  return (
    <>
      <section className="pane" aria-label="Wynik zadania">
        <div className="pane-head">
          <strong title={purged ? "Treść usunięta" : job.title}>{purged ? "Treść usunięta" : job.title}</strong>
          <span className="buttons">
            <span className="chip" data-tone={tones[status] === "wait" ? "local" : tones[status]}>{jobStatusText[status]}</span>
            {open && action("Anuluj", "jobs.cancel")}
            {open && job.task === "summarize_context" && action("Pomiń streszczenie", "jobs.skip")}
            {open && reroute("Zostaw dla Claude", "claude_code")}
            {status === "failed" && !purged && action("Ponów", "jobs.retry")}
            {status === "failed" && proposed && action("Nie przekazuj Claude", "jobs.dismissEscalation")}
            {status === "awaiting_claude" && reroute("Zrób to lokalnie", "ollama")}
            {status === "awaiting_claude" && action("Anuluj", "jobs.cancel")}
            {status !== "running" && (
              <ConfirmButton label="Usuń wątek" icon="trash" confirm="Usunąć bezpowrotnie?" disabled={busy}
                onConfirm={() => void run(async () => { await call("jobs.delete", { id }); onDeleted(); })} />
            )}
          </span>
        </div>
        <div className="pane-body">
          <div className="result">
            <p className="hint">{taskText[job.task].name}, {formatTime(job.queuedAt)} ({formatAgo(job.queuedAt, now)} temu).</p>
            {job.failureCode && <section><strong>Zadanie się nie udało</strong><p>{jobFailureText[job.failureCode]}{proposed && " Propozycja: zleć to Claude jako nowe zadanie."}</p></section>}
            {shown ? <Detail job={shown} /> : <p className="hint">Wczytuję wynik…</p>}
            <ErrorLine text={error} />
          </div>
        </div>
      </section>
      <LocalInspector stats={stats} detail={shown} />
    </>
  );
}

function Detail({ job }: { job: JobDetail }) {
  const { facts } = job;
  const purged = job.contentPurgedAt !== null;
  const empty = facts.problems.length === 0 && facts.exitCodes.length === 0;
  return (
    <>
      {job.result && <Result result={job.result} model={job.model} />}
      {purged ? (
        <p className="hint">Treść usunięto {formatTime(job.contentPurgedAt!)}, po {contentRetentionDays} dniach. Zostały liczby i decyzje.</p>
      ) : (
        <section>
          <h2>Znalezione przez program w całym tekście</h2>
          {empty && <p className="hint">Brak linii z błędami, ostrzeżeniami i kodami wyjścia.</p>}
          {!empty && (
            <table className="facts">
              <thead><tr><th className="c-sev">Rodzaj</th><th className="c-line">Linia</th><th>Treść</th><th className="c-count">Razem</th></tr></thead>
              <tbody>
                {facts.problems.map((p) => (
                  <tr key={p.line}>
                    <td><span className="chip" data-tone={p.severity === "warning" ? "wait" : "bad"}>{severityText[p.severity]}</span></td>
                    <td><code>{p.line}</code></td>
                    <td className="text"><code>{p.text}</code></td>
                    <td className="c-count">{p.count > 1 ? formatCount(p.count) : "1"}</td>
                  </tr>
                ))}
                {facts.exitCodes.map((e) => (
                  <tr key={`exit-${e.line}-${e.code}`}>
                    <td><span className="chip">kod wyjścia</span></td>
                    <td><code>{e.line}</code></td>
                    <td className="text"><code>{e.code}</code></td>
                    <td className="c-count">1</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {facts.omittedProblems > 0 && <p className="hint">Pominięto kolejne: {formatCount(facts.omittedProblems)}.</p>}
          {facts.omittedChangedFiles > 0 && <p className="hint">Zmienionych plików jest więcej o {formatCount(facts.omittedChangedFiles)}.</p>}
        </section>
      )}
      {job.inputShortened && (
        <p className="hint">Tekst był za długi dla modelu. Model widział początek, koniec i okolice błędów, a program sprawdził całość.</p>
      )}
      {job.failureMessage && <p className="hint">Szczegóły: <code>{job.failureMessage}</code></p>}
      {job.routingHistory.length > 1 && (
        <section>
          <h2>Decyzje</h2>
          <ul className="bullets">
            {job.routingHistory.map((d, i) => <li key={i} className="hint">{formatTime(d.createdAt)}: {providerText[d.provider]}, {ruleText[d.rule]}</li>)}
          </ul>
        </section>
      )}
    </>
  );
}

function Result({ result, model }: { result: HelperResult; model: string | null }) {
  const source = <p className="hint">Opis od modelu {model}. Może zawierać błędy.</p>;
  if (result.task === "summarize_context") {
    const { summary, key_facts, files } = result.output;
    return (
      <section>
        <h2>Streszczenie</h2>
        {source}
        <p className="summary">{summary}</p>
        <Items items={key_facts} />
        {files.length > 0 && <div className="pills">{files.map((f) => <span key={f} className="pill" title={f}>{f}</span>)}</div>}
      </section>
    );
  }
  if (result.task === "classify") {
    const { kind, complexity, needs_claude, reason } = result.output;
    return (
      <section>
        <h2>Ocena</h2>
        {source}
        <dl className="kv">
          <div><dt>Rodzaj</dt><dd>{kindText[kind]}</dd></div>
          <div><dt>Trudność</dt><dd>{complexityText[complexity]}</dd></div>
          <div><dt>Kto powinien</dt><dd>{needs_claude ? "raczej Claude" : "wystarczy model lokalny"}</dd></div>
        </dl>
        <p className="hint">{reason}</p>
      </section>
    );
  }
  return (
    <section>
      <h2>Przebieg: {outcomeText[result.output.outcome]}</h2>
      {source}
      <p className="hint">{result.changesVerified ? "Lista plików pochodzi z gita." : "Lista plików pochodzi od modelu, bo nie wybrano repozytorium."}</p>
      <table className="facts">
        <thead><tr><th>Plik</th><th className="c-sev">Zmiana</th><th>Opis</th></tr></thead>
        <tbody>
          {result.changes.map((c) => (
            <tr key={c.path}>
              <td className="text"><code>{c.path}</code></td>
              <td>{c.status ? <span className="chip">{fileStatusText[c.status]}</span> : null}</td>
              <td>{c.what ?? <span className="hint">bez opisu</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {result.output.open_issues.length > 0 && <h3 style={{ marginTop: 16 }}>Do zrobienia</h3>}
      <Items items={result.output.open_issues} />
    </section>
  );
}

const Items = ({ items }: { items: string[] }) => <ul className="bullets">{items.map((item, i) => <li key={i}>{item}</li>)}</ul>;
