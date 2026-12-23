import { Attention } from "./Attention.tsx";
import { TodayPlan } from "./Calendar.tsx";
import type { LocalModelStatus, RunSummary } from "@command-center/contracts";
import { ClaudeStatusLine, type ClaudeStatusHandle, LimitPanel } from "./ClaudeStatus.tsx";
import type { Live } from "./data.ts";
import { runDuration, useNow } from "./metrics.ts";
import { describeLocalModel } from "./Ollama.tsx";
import { formatClock, formatCount, formatDuration, modelText, runLabel, runTone, projectLabel } from "./texts.ts";
import { ErrorLine, Section } from "./ui.tsx";

const dateFormat = new Intl.DateTimeFormat("pl-PL", { weekday: "long", day: "numeric", month: "long" });

/** The home screen: what is going on now, and for every block something to open or do. */
export function Dashboard({ visible, live, claude, local, onOpenRun, onOpenWork, onNewRun, onOpenPlan, onOpenProject }: {
  visible: boolean;
  live: Live;
  claude: ClaudeStatusHandle;
  local: LocalModelStatus | null;
  onOpenRun: (id: string) => void;
  onOpenWork: () => void;
  onNewRun: () => void;
  onOpenPlan: () => void;
  onOpenProject: (name: string) => void;
}) {
  const now = useNow();
  const { runs, jobs, modelStats } = live;
  const queued = runs?.filter((r) => r.status === "queued").length ?? 0;
  const current = runs?.find((r) => r.status === "awaiting_approval") ?? runs?.find((r) => r.status === "running" || r.status === "starting");
  const localState = describeLocalModel(local);
  const localOpen = jobs?.filter((j) => j.status === "queued" || j.status === "running").length ?? 0;
  const proposals = jobs?.filter((j) => j.escalation?.status === "pending").length ?? 0;

  return (
    <div className="home">
      <div className="home-head">
        <div>
          <h1>Dziś</h1>
          <p className="date">{dateFormat.format(now)}</p>
        </div>
      </div>
      <ErrorLine text={live.error} />
      {/* Only when something needs attention: the status bar already says that all is well. */}
      {claude.status && (claude.status.provider.status !== "connected" || claude.status.queue.pausedUntil !== null) && <ClaudeStatusLine status={claude.status} />}

      <Hero current={current} queued={queued} now={now} onOpenRun={onOpenRun} onNewRun={onNewRun} />

      <Attention visible={visible} runs={runs ?? []} claude={claude} now={now}
        onOpen={(target) => (target.kind === "run" ? onOpenRun(target.id) : target.kind === "project" ? onOpenProject(target.name) : onOpenPlan())} />

      <div className="home-main">
        <Section title="Prace Claude" action={<button type="button" onClick={onOpenWork}>Wszystkie</button>}>
          {runs?.length === 0 && <p className="empty">Jeszcze nic nie zlecono Claude. Zacznij od nowego zadania.</p>}
          {runs && runs.length > 0 && (
            <table className="tbl">
              <thead>
                <tr><th>Praca</th><th>Stan</th><th className="num">Czas</th></tr>
              </thead>
              <tbody>
                {runs.slice(0, 6).map((r) => <RunRow key={r.id} run={r} now={now} onOpen={onOpenRun} />)}
              </tbody>
            </table>
          )}
        </Section>
        <Section title="Plan dnia" action={<button type="button" onClick={onOpenPlan}>Otwórz Plan</button>}>
          <TodayPlan visible={visible} />
        </Section>
      </div>

      <div className="cards">
        <LimitPanel status={claude.status} refresh={() => void claude.refresh()} busy={claude.busy} error={claude.error} />
        <Section title="Model lokalny" action={<button type="button" onClick={onOpenWork}>Otwórz</button>}>
          <p className="status" role="status" data-tone={localState.tone}>{localState.text}</p>
          <dl className="kv">
            <div><dt>W toku lub w kolejce</dt><dd>{localOpen}</dd></div>
            <div><dt>Propozycje dla Claude</dt><dd>{proposals}</dd></div>
            <div><dt>Praca lokalna, 7 dni</dt><dd>{modelStats ? `${formatCount(modelStats.inputTokens + modelStats.outputTokens)} tokenów` : "—"}</dd></div>
          </dl>
        </Section>
      </div>
    </div>
  );
}

function RunRow({ run, now, onOpen }: { run: RunSummary; now: number; onOpen: (id: string) => void }) {
  const duration = runDuration(run, now);
  return (
    <tr>
      <td className="title">
        <div className="name"><button type="button" className="link" title={run.title} onClick={() => onOpen(run.id)}>{run.title}</button></div>
        <div className="sub" title={`${projectLabel(run.repositoryName)} · ${modelText[run.model].name}`}>
          {projectLabel(run.repositoryName)} · {modelText[run.model].name}{run.startedAt ? ` · ${formatClock(run.startedAt)}` : ""}
        </div>
      </td>
      <td><span className="chip" data-tone={runTone(run)}>{runLabel(run)}</span></td>
      <td className="num">{duration === null ? "—" : formatDuration(duration)}</td>
    </tr>
  );
}

/** The one thing to look at first: what Claude is doing now, or an invitation to start something. */
function Hero({ current, queued, now, onOpenRun, onNewRun }: { current: RunSummary | undefined; queued: number; now: number; onOpenRun: (id: string) => void; onNewRun: () => void }) {
  if (!current) {
    return (
      <section className="hero" data-tone="idle" aria-label="Teraz">
        <div>
          <div className="label">Teraz</div>
          <div className="headline">Claude nie pracuje</div>
          <div className="meta"><span>{queued > 0 ? `W kolejce czeka: ${queued}` : "Kolejka jest pusta"}</span></div>
        </div>
        <div className="actions"><button type="button" className="primary" onClick={onNewRun}>Zleć pracę</button></div>
      </section>
    );
  }
  const duration = runDuration(current, now);
  return (
    <section className="hero" data-tone={current.status === "awaiting_approval" ? "wait" : "live"} aria-label="Teraz">
      <div>
        <div className="label">Teraz</div>
        <div className="headline" title={current.title}>{current.title}</div>
        <div className="meta">
          <span className="chip" data-tone={runTone(current)}>{runLabel(current)}</span>
          <span>{projectLabel(current.repositoryName)}</span>
          <span>{modelText[current.model].name}</span>
          {duration !== null && <span>{formatDuration(duration)}</span>}
        </div>
      </div>
      <div className="actions">
        <button type="button" className="primary" onClick={() => onOpenRun(current.id)}>Otwórz pracę</button>
      </div>
    </section>
  );
}
