import {
  claudeModels, defaultStages, emptyWorkflow, reportOf, resolveStages, type Review, reviewMark, type WorkflowConfig, type ClaudeModel, type JobSummary, type Repository, type RunDetail, type RunDiff, type RunMessage,
  type RunSummary, type Integration, type PushResult, type RunPlan } from "@command-center/contracts";
import { WorkNote } from "./WorkNote.tsx";
import { ApprovalCards, ApprovalCount, approvalCounts, type Pending } from "./Approvals.tsx";
import type { LineComment } from "./comments.ts";
import { Comments, GivenContext, Preview } from "./RunExtras.tsx";
import { Fragment, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { Project } from "@command-center/contracts";
import { repositoryOf, type Draft } from "./Projects.tsx";
import { noteTopic, testsMark } from "./run-notes.ts";
import { taken, taskPrompt } from "./task-prompt.ts";
import { call } from "./api.ts";
import { type ClaudeStatusHandle, Meter } from "./ClaudeStatus.tsx";
import type { Live } from "./data.ts";
import { RichText } from "./Diagram.tsx";
import { DiffView } from "./DiffView.tsx";
import { Docks, follow as followPointer } from "./Docks.tsx";
import { Conversation, MicButton, SpeakButton } from "./speech.tsx";
import { runDuration, useNow } from "./metrics.ts";
import {
  formatAgo, formatClock, formatCount, formatDuration, formatTime, modelText, pluginLabel, runFailureText,
  runLabel, seriesLabel, runTone, taskText, projectLabel,
} from "./texts.ts";
import { JobPane, NewLocalJob } from "./Jobs.tsx";
import { type Block, type Step, toBlocks } from "./steps.ts";
import { Icon } from "./Icons.tsx";
import { ConfirmButton, ErrorLine, IconButton, useAction, sendOnEnter } from "./ui.tsx";

const longContextChars = 6_000;
const diagramHint = "If a diagram would make the answer clearer, include it as a fenced ```mermaid block (or an inline <svg>); the app draws it locally.";
const active = new Set<RunSummary["status"]>(["starting", "running", "awaiting_approval"]);
const dotTone = (run: RunSummary) => (run.status === "queued" || run.status === "cancelled" ? undefined : (runTone(run) ?? "info"));

/** One line of the list: a Claude run, or a task the owner gave to the local model alone. */
interface WorkItem {
  id: string;
  kind: "run" | "job";
  title: string;
  meta: string;
  at: number;
  group: "active" | "queued" | "done";
  tone: "good" | "wait" | "bad" | "local" | "info" | undefined;
  live: boolean;
  run?: RunSummary;
  job?: JobSummary;
}

const jobTone = (job: JobSummary): WorkItem["tone"] =>
  job.status === "failed" ? "bad" : job.status === "completed" ? "good" : job.status === "running" ? "local" : job.status === "awaiting_claude" ? "wait" : undefined;

/** Runs and the owner's local tasks in one list. Jobs that only help a run (its judgement and summary) are shown inside that run. */
function workItems(live: Live, now: number): WorkItem[] {
  const runs: WorkItem[] = (live.runs ?? []).map((run) => ({
    id: run.id, kind: "run", title: run.title, at: run.queuedAt, run, live: active.has(run.status), tone: dotTone(run),
    group: active.has(run.status) ? "active" : run.status === "queued" ? "queued" : "done",
    meta: `${projectLabel(run.repositoryName)} · ${modelText[run.model].name} · ${formatAgo(run.queuedAt, now)}${run.plan?.delivery ? ` · ${run.plan.delivery === "pushed" ? "wypchnięte" : "scalone"}` : ""}`,
  }));
  const jobs: WorkItem[] = (live.jobs ?? []).filter((job) => job.runId === null).map((job) => ({
    id: job.id, kind: "job", title: job.contentPurgedAt ? "Treść usunięta" : job.title, at: job.queuedAt, job, live: job.status === "running", tone: jobTone(job),
    group: job.status === "running" ? "active" : job.status === "queued" || job.status === "awaiting_claude" ? "queued" : "done",
    meta: `Qwen · ${taskText[job.task].name} · ${formatAgo(job.queuedAt, now)}`,
  }));
  return [...runs, ...jobs].sort((a, b) => b.at - a.at);
}

/** Projects by their newest task; inside one, what still runs or waits comes first. Qwen's own tasks belong to none. */
function byProject(items: WorkItem[]): { name: string; items: WorkItem[] }[] {
  const groups = new Map<string, { name: string; items: WorkItem[] }>();
  for (const item of items) {
    const name = projectLabel(item.run?.repositoryName || "Bez projektu");
    // An older run of one repository is named like its folder, a project run like its vault; both read the same.
    const key = name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
    const found = groups.get(key) ?? { name, items: [] };
    found.items.push(item);
    groups.set(key, found);
  }
  const rank = { active: 0, queued: 1, done: 2 };
  return [...groups.values()].map((g) => ({ ...g, items: g.items.sort((a, b) => rank[a.group] - rank[b.group]) }));
}

/**
 * The one work screen. On the left every task: Claude runs and tasks that only Qwen does.
 * Open ones are tabs; a tab is a task id, or "new" for the form where the owner picks who does the work.
 */
export function Workbench({ visible, pending, live, claude, tabs, selected, onOpen, onClose, onMove, draft, onDraftUsed, onNext }: {
  visible: boolean;
  pending: Pending;
  live: Live;
  claude: ClaudeStatusHandle;
  tabs: string[];
  selected: string | null;
  onOpen: (id: string) => void;
  onClose: (id: string) => void;
  onMove: (id: string, over: string) => void;
  draft: Draft | null;
  onDraftUsed: () => void;
  onNext: (draft: Draft) => void;
}) {
  const now = useNow();
  const items = useMemo(() => workItems(live, now), [live.runs, live.jobs, now]);
  const autoOpened = useRef(false);
  // The first time the tasks are known, open the one that is busy, so the screen does not start empty.
  useEffect(() => {
    if (autoOpened.current || live.runs === null || live.jobs === null) return;
    autoOpened.current = true;
    if (tabs.length === 0) onOpen((items.find((i) => i.group === "active") ?? items[0])?.id ?? "new");
  }, [live.runs, live.jobs]);
  const item = items.find((i) => i.id === selected) ?? null;
  const counts = approvalCounts(pending.approvals);
  return (
    <div className="work">
      <WorkList counts={counts} items={items} loaded={live.runs !== null && live.jobs !== null} selected={selected} onSelect={onOpen} />
      <div className="work-main">
        <TabStrip counts={counts} tabs={tabs} selected={selected} items={items} onSelect={onOpen} onClose={onClose} onMove={onMove} onNew={() => onOpen("new")} />
        <div className="work-body">
          {selected === "new" ? (
            <NewWork visible={visible} draft={draft} onDraftUsed={onDraftUsed} onCreated={(id) => { onClose("new"); onOpen(id); }} />
          ) : item?.kind === "run" && item.run ? (
            <RunPane key={item.id} pending={pending} run={item.run} tick={live.ticks[item.id] ?? 0} claude={claude} onNext={onNext} onOpen={onOpen} onDeleted={() => onClose(item.id)} />
          ) : item?.kind === "job" && item.job ? (
            <JobPane key={item.id} job={item.job} stats={live.modelStats} now={now} onDeleted={() => onClose(item.id)} />
          ) : (
            <div className="empty-state">
              <strong>{selected === null ? "Nie ma otwartych zadań" : "Tego zadania już nie ma"}</strong>
              <span>Wybierz zadanie z listy po lewej albo utwórz nowe.</span>
              <button type="button" className="primary" onClick={() => onOpen("new")}><Icon name="plus" />Nowe zadanie</button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** The form for new work, with the one choice that matters: Claude or Qwen alone. */
function NewWork({ visible, onCreated, draft, onDraftUsed }: { visible: boolean; onCreated: (id: string) => void; draft: Draft | null; onDraftUsed: () => void }) {
  const [mode, setMode] = useState<"claude" | "local">("claude");
  useEffect(() => void (draft && setMode("claude")), [draft]);
  return (
    <section className="pane compose-pane" aria-label="Nowe zadanie">
      <div className="pane-body">
        <div className="compose">
          <h1>Co jest do zrobienia?</h1>
          <div className="switch" role="radiogroup" aria-label="Kto wykona zadanie">
            <button type="button" role="radio" aria-checked={mode === "claude"} onClick={() => setMode("claude")}>Claude</button>
            <button type="button" role="radio" aria-checked={mode === "local"} onClick={() => setMode("local")}>Tylko Qwen</button>
          </div>
          <p className="hint">{mode === "claude"
            ? "Claude pracuje na kopii ostatniego commitu i nie dotyka Twoich plików."
            : "Krótkie zadanie na tekście, na tym Macu i bez zużycia limitu Claude."}</p>
          {mode === "claude" ? <NewRun visible={visible} onCreated={onCreated} draft={draft} onDraftUsed={onDraftUsed} /> : <NewLocalJob visible={visible} onCreated={onCreated} />}
        </div>
      </div>
    </section>
  );
}

function TabStrip({ counts, tabs, selected, items, onSelect, onClose, onMove, onNew }: {
  counts: Map<string, number>;
  tabs: string[];
  selected: string | null;
  items: WorkItem[];
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onMove: (id: string, over: string) => void;
  onNew: () => void;
}) {
  const [dragged, setDragged] = useState<string | null>(null);
  // Pointer events, as for the panels: the tab changes place as soon as the pointer is over a neighbour.
  const grab = (id: string) => (down: { button: number; clientX: number; preventDefault: () => void }) => {
    if (down.button !== 0) return;
    down.preventDefault(); // no text selection while dragging
    let moved = false;
    followPointer(
      (event) => {
        if (!moved && Math.abs(event.clientX - down.clientX) <= 6) return;
        if (!moved) { moved = true; setDragged(id); onSelect(id); }
        const over = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-tab]")?.dataset["tab"];
        if (over) onMove(id, over);
      },
      () => setDragged(null),
    );
  };
  return (
    <div className="tabbar" role="tablist" aria-label="Otwarte zadania">
      {tabs.map((id) => {
        const item = items.find((i) => i.id === id);
        const title = id === "new" ? "Nowe zadanie" : (item?.title ?? "Zadanie");
        return (
          <div key={id} data-tab={id} data-dragged={dragged === id ? "" : undefined} className="tab-item" data-selected={selected === id ? "" : undefined} onAuxClick={(event) => { if (event.button === 1) { event.preventDefault(); onClose(id); } }}>
            <button type="button" role="tab" aria-selected={selected === id} className="tab-main" title={title} onClick={() => onSelect(id)} onPointerDown={grab(id)}
              onKeyDown={(event) => {
                const by = event.shiftKey ? ({ ArrowLeft: -1, ArrowRight: 1 } as Record<string, number>)[event.key] : undefined;
                const over = by === undefined ? undefined : tabs[tabs.indexOf(id) + by];
                if (over === undefined) return;
                event.preventDefault();
                onMove(id, over);
              }}>
              {item && <span className="dot" data-tone={item.tone} data-live={item.live ? "" : undefined} />}
              <span className="tab-title">{title}</span>
              <ApprovalCount count={counts.get(id)} />
            </button>
            <button type="button" className="tab-close" aria-label={`Zamknij kartę: ${title}`} onClick={() => onClose(id)}>
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d="M2 2l6 6M8 2L2 8" /></svg>
            </button>
          </div>
        );
      })}
      <button type="button" className="tab-add" aria-label="Nowe zadanie" title="Nowe zadanie" onClick={onNew}><Icon name="plus" /></button>
    </div>
  );
}

const groupSize = 5;

function WorkList({ counts, items, loaded, selected, onSelect }: { counts: Map<string, number>; items: WorkItem[]; loaded: boolean; selected: string | null; onSelect: (id: string) => void }) {
  const [query, setQuery] = useState("");
  const [by, setBy] = useState(() => localStorage.getItem("tasksBy") ?? "status");
  const group = (value: string) => {
    localStorage.setItem("tasksBy", value);
    setBy(value);
  };
  // A collapsed group stays collapsed after a restart; "show all" lasts as long as the window.
  const [closed, setClosed] = useState<string[]>(() => JSON.parse(localStorage.getItem("tasksClosed") ?? "[]") as string[]);
  const [full, setFull] = useState<string[]>([]);
  const toggle = (list: string[], key: string) => (list.includes(key) ? list.filter((k) => k !== key) : [...list, key]);
  const fold = (key: string) => {
    const next = toggle(closed, key);
    localStorage.setItem("tasksClosed", JSON.stringify(next));
    setClosed(next);
  };
  const searching = query.trim() !== "";
  const groups = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const shown = items.filter((i) => needle === "" || `${i.title} ${i.meta}`.toLowerCase().includes(needle));
    if (by === "project") return byProject(shown);
    return [
      { name: "Aktywne", items: shown.filter((i) => i.group === "active") },
      { name: "W kolejce", items: shown.filter((i) => i.group === "queued") },
      { name: "Zakończone", items: shown.filter((i) => i.group === "done") },
    ].filter((g) => g.items.length > 0);
  }, [items, query, by]);
  return (
    <nav className="pane" aria-label="Zadania">
      <div className="pane-head"><strong>Zadania</strong><IconButton icon="plus" label="Nowe zadanie" className="primary" onClick={() => onSelect("new")} /></div>
      <div className="runs-filter">
        <input type="text" aria-label="Filtruj zadania" placeholder="Filtruj zadania" spellCheck={false} value={query} onChange={(event) => setQuery(event.target.value)} />
        <div className="switch" role="radiogroup" aria-label="Grupowanie zadań">
          <button type="button" role="radio" aria-checked={by === "status"} onClick={() => group("status")}>Wg stanu</button>
          <button type="button" role="radio" aria-checked={by === "project"} onClick={() => group("project")}>Wg projektu</button>
        </div>
      </div>
      <div className="pane-body" style={{ padding: 0 }}>
        {loaded && items.length === 0 && <p className="empty" style={{ padding: "0 14px" }}>Nie ma jeszcze żadnego zadania.</p>}
        {groups.map((group) => {
          const key = `${by}:${group.name}`;
          // A search shows every match. Otherwise the first few, plus what is open or waits for an answer.
          const open = searching || !closed.includes(key);
          const all = searching || full.includes(key);
          const shown = !open ? [] : all ? group.items : group.items.filter((i, n) => n < groupSize || i.id === selected || counts.has(i.id));
          const waiting = group.items.reduce((sum, i) => sum + (counts.get(i.id) ?? 0), 0);
          return (
            <div key={group.name}>
              <button type="button" className="run-group" aria-expanded={open} disabled={searching} onClick={() => fold(key)}>
                <span className="chevron" aria-hidden="true" />
                <span>{group.name} · {group.items.length}</span>
                {!open && <ApprovalCount count={waiting} />}
              </button>
              {shown.map((i) => (
                <button key={i.id} type="button" className="run-item" data-audit={i.kind === "job" ? "job" : "run"} aria-current={selected === i.id ? "true" : undefined} onClick={() => onSelect(i.id)}>
                  <span className="dot" data-tone={i.tone} data-live={i.live ? "" : undefined} />
                  <span>
                    <div className="name" title={i.title}>{i.title}</div>
                    <div className="meta" title={i.meta}>{i.kind === "job" ? <><span className="local">Qwen</span>{i.meta.slice(4)}</> : i.meta}</div>
                  </span>
                  <ApprovalCount count={counts.get(i.id)} />
                </button>
              ))}
              {open && !searching && group.items.length > groupSize && (all || shown.length < group.items.length) && (
                <button type="button" className="run-more" onClick={() => setFull(toggle(full, key))}>{all ? "Pokaż mniej" : `Pokaż jeszcze ${group.items.length - shown.length}`}</button>
              )}
            </div>
          );
        })}
      </div>
    </nav>
  );
}

function LimitMeters({ claude }: { claude: ClaudeStatusHandle }) {
  const status = claude.status;
  if (!status) return null;
  return (
    <div className="limits">
      {status.official ? (["fiveHour", "sevenDay"] as const).map((key) => {
        const window = status.official![key];
        return (
          <div key={key}>
            <span>{key === "fiveHour" ? "Okno 5-godzinne" : "Tydzień"}</span>
            {window ? <><Meter percent={window.percent} /><strong>{formatCount(window.percent)}%</strong><small>{window.resetsAt ? `reset ${formatTime(window.resetsAt)}` : "bez czasu resetu"}</small></> : <small>brak danych</small>}
          </div>
        );
      }) : <p className="hint">Claude Code nie podał jeszcze procentu limitu.</p>}
      <p className="hint wide">Limity są wspólne dla Claude w terminalu, na claude.ai i tutaj.</p>
    </div>
  );
}

function NewRun({ visible, onCreated, draft, onDraftUsed }: { visible: boolean; onCreated: (id: string) => void; draft: Draft | null; onDraftUsed: () => void }) {
  const [repositories, setRepositories] = useState<Repository[]>([]);
  const [summaries, setSummaries] = useState<JobSummary[]>([]);
  // Null until read, so that no folder is preselected before the projects are known.
  const [projects, setProjects] = useState<Project[] | null>(null);
  // "project:<name>" (all its repositories and its vault), or the id of a connected folder that belongs to no project.
  const [target, setTarget] = useState("");
  const withCode = (projects ?? []).filter((p) => p.repos.length > 0);
  const others = repositories.filter((r) => r.disconnectedAt === null && r.name !== "Bez projektu" && !withCode.some((p) => p.repos.some((repo) => repo.path === r.localPath)));
  const project = withCode.find((p) => `project:${p.name}` === target);
  // Until the owner picks one, the model follows the workflow of the chosen project.
  const [ownModel, setModel] = useState<ClaudeModel | null>(null);
  const [workflow, setWorkflow] = useState<WorkflowConfig>(emptyWorkflow);
  const { model: modelStage } = resolveStages(workflow, project?.name ?? null).stages;
  const model = ownModel ?? (modelStage.enabled ? modelStage : defaultStages.model).default;
  const [prompt, setPrompt] = useState("");
  // Keyed by project and task, so a choice made for one project never goes to another.
  const [picked, setPicked] = useState<string[]>([]);
  const tasks = project?.plan ? [...project.plan.active, ...project.plan.next] : [];
  const chosen = tasks.filter((t) => picked.includes(`${project!.name}/${t.id}`));
  const [diagram, setDiagram] = useState(false);
  const [careful, setCareful] = useState(false);
  const [autoMerge, setAutoMerge] = useState(false);
  // Tasks of the plan to do one after another; the next one builds on the merged result of the one before.
  const [count, setCount] = useState(1);
  const canChain = project?.plan != null && autoMerge && !careful;
  const chained = canChain && count > 1;
  const [condensed, setCondensed] = useState<string | null>(null);
  const { busy, error, run } = useAction();

  useEffect(() => {
    if (!visible) return;
    void call("workflow.get", {}).then((w) => setWorkflow(w.config), () => {});
    void call("settings.get", {}).then((s) => setAutoMerge(s.autoMerge), () => {});
    void run(async () => {
      const [list, jobs] = await Promise.all([call("repositories.list", {}), call("jobs.list", {})]);
      setRepositories(list);
      setSummaries(jobs.filter((j) => j.task === "summarize_context" && j.status === "completed" && j.contentPurgedAt === null));
    });
    // Apart from the rest: reading every vault and repository takes a moment and nothing else waits for it.
    void call("projects.list", {}).then(setProjects, () => setProjects([]));
  }, [visible]);

  // A task sent here from a project: its text at once, its repository as soon as the list is known.
  const wanted = useRef<string[]>([]);
  useEffect(() => {
    if (!draft) return;
    setPrompt(draft.prompt);
    setCareful(draft.careful === true);
    wanted.current = draft.paths;
    onDraftUsed();
  }, [draft]);
  useEffect(() => {
    const match = withCode.find((p) => p.repos.some((r) => wanted.current.includes(r.path)));
    if (match) {
      setTarget(`project:${match.name}`);
      wanted.current = [];
    } else if (target === "" && projects !== null) {
      setTarget(withCode[0] ? `project:${withCode[0].name}` : (others[0]?.id ?? "none"));
    }
  }, [repositories, projects, draft]);

  /** The summary is shown in the text box, so the owner reads and edits it before it goes to Claude (PRD §4). */
  const insertSummary = async (id: string) => {
    const job = await call("jobs.get", { id });
    if (job.result?.task !== "summarize_context") return;
    const { summary, key_facts, files } = job.result.output;
    const problems = job.facts.problems.slice(0, 15).map((p) => `- ${p.text}${p.count > 1 ? ` (x${p.count})` : ""}`);
    const block = [
      "Context (summarized locally by a small model; it may be wrong, check against the files):",
      summary, ...key_facts.map((f) => `- ${f}`),
      ...(files.length > 0 ? [`Files: ${files.join(", ")}`] : []),
      ...(problems.length > 0 ? ["Errors found by the program in the full text:", ...problems] : []),
    ].join("\n");
    setPrompt((current) => `${block}\n\n${current}`.trim());
  };

  /** A long text is summarized by the local model first, so Claude reads the summary and not the whole text (PRD M1). */
  const condense = async () => {
    const job = await call("jobs.submit", { task: "summarize_context", source: { kind: "text", text: prompt }, repositoryId: null });
    for (const deadline = Date.now() + 240_000; Date.now() < deadline; ) {
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      const done = await call("jobs.get", { id: job.id });
      if (done.status === "completed" && done.result?.task === "summarize_context") {
        const { summary, key_facts, files } = done.result.output;
        const problems = done.facts.problems.slice(0, 15).map((p) => `- ${p.text}${p.count > 1 ? ` (x${p.count})` : ""}`);
        setCondensed([
          "Context (summarized locally by a small model; it may be wrong, check against the files):", summary, ...key_facts.map((f) => `- ${f}`),
          ...(files.length > 0 ? [`Files: ${files.join(", ")}`] : []),
          ...(problems.length > 0 ? ["Errors found by the program in the full text:", ...problems] : []),
        ].join("\n"));
        return;
      }
      if (done.status === "failed" || done.status === "cancelled" || done.status === "skipped" || done.status === "awaiting_claude") {
        throw new Error("Qwen nie streścił tego tekstu. Możesz wysłać go w całości.");
      }
    }
    throw new Error("Qwen nie odpowiedział na czas. Możesz wysłać tekst w całości.");
  };

  const submit = async () => {
    const typed = prompt.trim() || (chained && chosen.length === 0 ? "Następne zadanie z planu" : "");
    const request = [typed, ...chosen.map((t) => taskPrompt(project!, t))].filter(Boolean).join("\n\n");
    const text = `${request}${diagram ? `\n\n${diagramHint}` : ""}`;
    const repositoryId = project ? await repositoryOf(project) : target === "none" ? (await call("repositories.scratch", {})).id : target;
    const created = await call("runs.submit", { ...(careful ? { careful: true } : {}), repositoryId, ...(project ? { project: project.name } : {}), prompt: text, model, ...(chained ? { series: { left: count - 1, done: 0 } } : {}) });
    setPrompt("");
    setCount(1);
    setPicked([]);
    onCreated(created.id);
  };
  return (
    <div className="new-run">
      <form className="composer" onSubmit={(event) => { event.preventDefault(); void run(submit); }}>
        <textarea aria-label="Polecenie dla Claude" placeholder="Opisz, co Claude ma zrobić" spellCheck={false} value={prompt} onKeyDown={sendOnEnter} onChange={(event) => { setPrompt(event.target.value); setCondensed(null); }} />
        {tasks.length > 0 && (
          <details className="plan-picks">
            <summary>Zadania z planu{chosen.length > 0 && `: ${chosen.map((t) => t.id).join(", ")}`}</summary>
            <div>
              {tasks.map((t) => {
                const key = `${project!.name}/${t.id}`;
                return (
                  <label key={key}>
                    <input type="checkbox" checked={picked.includes(key)} onChange={(event) => { setPicked((list) => (event.target.checked ? [...list, key] : list.filter((k) => k !== key))); }} />
                    <span><strong>{t.id}</strong> {t.title}<small>{t.stage}</small></span>
                  </label>
                );
              })}
            </div>
          </details>
        )}
        <div className="composer-bar">
          <select aria-label="Projekt" value={target} onChange={(event) => setTarget(event.target.value)}>
            {withCode.map((p) => <option key={p.name} value={`project:${p.name}`}>{projectLabel(p.name)}</option>)}
            {others.map((r) => <option key={r.id} value={r.id}>{projectLabel(r.name)}</option>)}
            <option value="none">Bez projektu</option>
          </select>
          <select aria-label="Model" value={model} title={modelText[model].hint} onChange={(event) => setModel(event.target.value as ClaudeModel)}>
            {claudeModels.map((m) => <option key={m} value={m}>{modelText[m].name}</option>)}
          </select>
          {canChain && (
            <select aria-label="Ile zadań z planu" value={count} title="Po każdym gotowym, sprawdzonym i scalonym zadaniu samo zaczyna się następne z planu. Staje, gdy potrzebna jest Twoja decyzja albo coś się nie uda." onChange={(event) => setCount(Number(event.target.value))}>
              <option value={1}>Jedno zadanie</option>
              {[2, 3, 5, 10].map((n) => <option key={n} value={n}>Zadania z planu: {n}</option>)}
            </select>
          )}
          {summaries.length > 0 && (
            <select aria-label="Wstaw streszczenie z zadania lokalnego" value="" onChange={(event) => event.target.value && void run(() => insertSummary(event.target.value))}>
              <option value="">Wstaw streszczenie…</option>
              {summaries.map((j) => <option key={j.id} value={j.id}>{j.title.slice(0, 60)}</option>)}
            </select>
          )}
          <MicButton onText={(text) => setPrompt((current) => (current.trim() ? `${current.trim()} ${text}` : text))} />
          <label className="check"><input type="checkbox" checked={diagram} onChange={(event) => setDiagram(event.target.checked)} /> Diagram</label>
          <label className="check" title="Po udanej pracy zmiany trafiają od razu do Twojej gałęzi (bez wypychania). Dotyczy wszystkich prac.">
            <input type="checkbox" checked={autoMerge} onChange={(event) => void run(async () => setAutoMerge((await call("settings.update", { autoMerge: event.target.checked })).autoMerge))} /> Scal po zakończeniu
          </label>
          <IconButton type="submit" icon="send" label={busy ? "Wysyłam…" : "Zleć Claude"} className="primary send" disabled={busy || (prompt.trim() === "" && chosen.length === 0 && !chained) || target === ""} />
        </div>
      </form>
      {prompt.length > longContextChars && condensed === null && (
        <div className="callout">
          <span>Długi tekst ({formatCount(prompt.length)} znaków). Qwen może go streścić lokalnie, zanim trafi do Claude.</span>
          <IconButton icon="summarize" label={busy ? "Qwen streszcza…" : "Streść lokalnie"} disabled={busy} onClick={() => void run(condense)} />
        </div>
      )}
      {condensed !== null && (
        <div className="callout" data-tone="local">
          <div>
            <strong>Streszczenie od modelu Qwen</strong>
            <pre><code>{condensed}</code></pre>
            <span className="hint">Zastąpi cały tekst powyżej. Możesz je jeszcze poprawić w polu.</span>
          </div>
          <div className="buttons">
            <button type="button" className="primary" onClick={() => { setPrompt(condensed); setCondensed(null); }}>Użyj streszczenia</button>
            <button type="button" onClick={() => setCondensed(null)}>Zostaw oryginał</button>
          </div>
        </div>
      )}
      <ErrorLine text={error} />
    </div>
  );
}

const stepText = { pending: "przed nami", in_progress: "w toku", done: "zrobione" } as const;

/** Where the task stands: drafted by the local model, then kept true by Claude. */
function TaskPlan({ plan }: { plan: RunPlan }) {
  const done = plan.steps.filter((s) => s.status === "done").length;
  return (
    <div className="task-plan">
      {plan.summary && <p>{plan.summary}</p>}
      {plan.steps.length > 0 && (
        <>
          <small>Postęp: {done} z {plan.steps.length}{plan.plugins.length > 0 && `, pluginy: ${plan.plugins.map(pluginLabel).join(", ")}`}</small>
          <ol>{plan.steps.map((s, i) => <li key={i} data-status={s.status} aria-label={`${s.title}: ${stepText[s.status]}`}>{s.title}</li>)}</ol>
        </>
      )}
    </div>
  );
}

function RunPane({ pending, run: summary, tick, claude, onNext, onOpen, onDeleted }: { pending: Pending; run: RunSummary; tick: number; claude: ClaudeStatusHandle; onNext: (draft: Draft) => void; onOpen: (id: string) => void; onDeleted: () => void }) {
  const [noNext, setNoNext] = useState(false);
  /** The first ready task of the project's plan that no run here has taken yet; the plan may not be updated. */
  const next = async () => {
    const project = (await call("projects.list", {})).find((p) => p.name === summary.repositoryName);
    const runs = await call("runs.list", {});
    const task = project?.plan?.next.find((t) => !taken(runs, t.id) && !summary.title.includes(t.id));
    if (project && task) onNext({ prompt: taskPrompt(project, task), paths: project.repos.map((r) => r.path) });
    else setNoNext(true);
  };
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [follow, setFollow] = useState("");
  /** The message Haiku took for a new topic; it waits here until the owner says where it goes. */
  const [moved, setMoved] = useState<string | null>(null);
  const [talking, setTalking] = useState(false);
  const [diff, setDiff] = useState<RunDiff | null>(null);
  const [integration, setIntegration] = useState<Integration | null>(null);
  const [picked, setPicked] = useState<Omit<LineComment, "comment"> | null>(null);
  const [comments, setComments] = useState<LineComment[]>([]);
  const [pushed, setPushed] = useState<PushResult | null>(null);
  const { busy, error, run } = useAction();
  const scroller = useRef<HTMLDivElement>(null);
  const { id, status } = summary;
  const send = async (prompt: string, topic?: "same" | "new") => {
    const { run: sent } = await call("runs.send", { id, prompt, ...(topic ? { topic } : {}) });
    setMoved(sent ? null : prompt);
    if (sent && topic === "new") onOpen(sent.id);
    return sent !== null;
  };
  const sendFollow = (topic?: "same" | "new") => void run(async () => { if (await send(follow, topic)) setFollow(""); });
  useEffect(() => void run(async () => setDetail(await call("runs.get", { id }))), [id, tick, summary.version]);
  // A finished run shows its changes without a click. A running one does not: reading them touches the worktree's index.
  const settled = status === "completed" || status === "failed" || status === "interrupted" || status === "cancelled";
  useEffect(() => {
    if (settled && detail?.worktreePath) void run(async () => setDiff(await call("runs.diff", { id })));
  }, [id, settled, detail?.worktreePath, summary.version, tick]);
  const messageCount = detail?.messages.length ?? 0;
  const unchecked = detail ? reportOf(detail.messages).unchecked : null;
  useEffect(() => {
    const element = scroller.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [messageCount]);

  const canContinue = status === "completed" || status === "failed" || status === "interrupted" || status === "cancelled";
  const noted = (topic: "tests" | "git") => (detail?.id === id ? detail.messages.filter((m) => m.kind === "system" && noteTopic(m.text) === topic) : []);
  const notes = { tests: noted("tests"), git: noted("git") };
  const testing = testsMark(notes.tests.map((m) => m.text)) === " · trwają";
  const failedTests = testsMark(notes.tests.map((m) => m.text)) === " · błąd";
  const merge = (skipChecks?: boolean) => void run(async () => {
    setPushed(null);
    const result = await call("runs.integrate", { id, skipChecks });
    setIntegration(result.checking ? null : result);
    setDiff(await call("runs.diff", { id }));
  });
  const push = (includeOthers?: boolean) => void run(async () => {
    setPushed(await call("runs.push", { id, includeOthers }));
    setDiff(await call("runs.diff", { id }));
  });
  const changeActions = (
    <>
      {detail?.worktreePath && !settled && !diff && <button type="button" disabled={busy} onClick={() => void run(async () => setDiff(await call("runs.diff", { id })))}><Icon name="refresh" />Wczytaj zmiany</button>}
      {settled && diff && diff.files.length > 0 && (
        <button type="button" className="primary" disabled={busy || testing} title="Najpierw uruchamia testy z repozytorium; scala, gdy przejdą." onClick={() => merge()}><Icon name="merge" />Zatwierdź i scal</button>
      )}
      {settled && diff && diff.files.length > 0 && failedTests && (
        <button type="button" disabled={busy} onClick={() => merge(true)}><Icon name="merge" />Scal mimo to</button>
      )}
      {settled && diff && diff.files.length > 0 && !diff.delivered && (
        <ConfirmButton label="Odrzuć zmiany" confirm={`Usunąć kopię bezpowrotnie (plików: ${diff.files.length})?`} disabled={busy || testing}
          onConfirm={() => void run(async () => { await call("runs.discard", { id }); setDiff(null); setComments([]); })} />
      )}
      {diff?.delivered === "merged" && (
        <button type="button" disabled={busy} onClick={() => push()}><Icon name="upload" />Wypchnij</button>
      )}
      {diff?.delivered === "merged" && pushed?.others && (
        <button type="button" disabled={busy} onClick={() => push(true)}><Icon name="upload" />Wypchnij wszystko</button>
      )}
    </>
  );
  // What a delete would take with it beyond the conversation; a copy that was not read yet may hold anything.
  const unmerged = !summary.worktreePath ? "" : !diff ? " i kopię plików" : diff.files.length > 0 ? ` i niescalone zmiany (plików: ${diff.files.length})` : "";
  const changesTitle = !diff ? "Zmiany" : diff.files.length > 0 ? `Zmiany · ${diff.files.length}` : !diff.vault?.files.length && !diff.delivered ? "Bez zmian w plikach" : "Zmiany";
  const act = (label: string, method: "runs.interrupt" | "runs.cancel") => (
    <IconButton icon={method === "runs.interrupt" ? "pause" : "close"} label={label} disabled={busy} onClick={() => void run(() => call(method, { id }))} />
  );
  return (
    <>
      <Docks label="Przebieg pracy" panels={[
        { id: "changes", title: changesTitle, content: (
          <>
            {!diff?.files.length && <div className="buttons dock-actions">{changeActions}</div>}
            {status === "completed" && summary.plan?.review && <ReviewStatus review={summary.plan.review} />}
            {diff && diff.files.length > 0 && unchecked && unchecked !== "nic" && <p className="status" data-tone="wait">Claude nie sprawdził: {unchecked}</p>}
            {integration && (
              <p className="status" data-tone={integration.merged ? "good" : "wait"} role="status">
                {integration.commit === null ? integration.reason : integration.merged
                  ? `Zatwierdzone (${integration.commit.slice(0, 8)}) i scalone do ${integration.target}.${integration.reason ? ` ${integration.reason}` : ""}`
                  : `Zatwierdzone (${integration.commit.slice(0, 8)}), ale nie scalone. ${integration.reason}`}
              </p>
            )}
            {!integration && !pushed && diff?.delivered && <p className="status" data-tone="good" role="status">{diff.delivered === "pushed" ? "Scalone i wypchnięte." : "Scalone do Twojej gałęzi, jeszcze niewypchnięte."}</p>}
            {!integration && !pushed && !diff?.delivered && (testing || notes.git.length > 0) && (
              <p className="status" data-tone="wait" role="status">{testing ? "Testy trwają. Po „Zatwierdź i scal” scalę sam, gdy przejdą." : notes.git.at(-1)!.text}</p>
            )}
            {pushed && <p className="status" data-tone={pushed.pushed ? "good" : "bad"} role="status">{pushed.pushed ? `Wypchnięto ${pushed.branch} do ${pushed.remote}.` : `Nie udało się wypchnąć: ${pushed.reason}`}</p>}
            {pushed?.others && <ul className="hint">{pushed.others.map((line) => <li key={line}>{line}</li>)}</ul>}
            {diff?.vaultCommitted && <p className="status" data-tone="good" role="status">Zmiany w sejfie są zacommitowane.</p>}
            {!detail?.worktreePath && <p className="hint">Kopia plików powstaje, gdy Claude zacznie pracę. Wtedy zmiany będzie można tu obejrzeć.</p>}
            <Comments picked={picked} comments={comments} busy={busy} onChange={setComments} onPicked={() => setPicked(null)}
              onSend={(prompt) => void run(async () => { await send(prompt, "same"); setComments([]); })} />
            {diff && (diff.files.length > 0 || (!diff.vault?.files.length && !diff.delivered)) && <DiffView diff={diff} lead={changeActions} {...(canContinue ? { onComment: setPicked } : {})} />}
            {diff?.vault && diff.vault.files.length > 0 && (
              <>
                <div className="vault-head">
                  <h3 title="Wszystko, co zmieniło się w sejfie w czasie tej pracy. „Zatwierdź i scal” tego nie dotyczy.">W sejfie (zapisane na dysku): {diff.vault.files.length}</h3>
                  <span className="hint">także zmiany Twoje i innych wątków</span>
                </div>
                <DiffView diff={diff.vault} lead={settled && <button type="button" disabled={busy} onClick={() => void run(async () => { await call("runs.commitVault", { id }); setDiff(await call("runs.diff", { id })); })}><Icon name="check" />Zacommituj zmiany w sejfie</button>} />
              </>
            )}
          </>
        ) },
        { id: "tests", title: `Testy${testsMark(notes.tests.map((m) => m.text))}`, content: (
          <>
            {settled && diff && diff.files.length > 0 && <div className="buttons dock-actions"><IconButton icon="play" label="Uruchom testy" disabled={busy} title="Uruchamia skrypt check albo test z repozytorium, w kopii tej pracy." onClick={() => void run(() => call("runs.check", { id }))} /></div>}
            <Notes items={notes.tests} empty="Testy tej pracy jeszcze nie były uruchamiane z aplikacji." />
          </>
        ) },
        { id: "preview", title: "Podgląd", content: <Preview id={id} tick={tick} /> },
        { id: "git", title: "Git", content: <Notes items={notes.git} empty="Nic jeszcze nie zatwierdzono ani nie wypchnięto." /> },
        { id: "details", title: "Szczegóły", content: (
          <div className="details">
          <div>
            <h3>Praca</h3>
            <dl className="kv">
              <div><dt>Stan</dt><dd>{runLabel(summary)}</dd></div>
              <div><dt>Repozytorium</dt><dd>{projectLabel(summary.repositoryName)}</dd></div>
              <div><dt>Model</dt><dd>{modelText[summary.model].name}</dd></div>
              <div><dt>Tury</dt><dd>{summary.turns}</dd></div>
              <div><dt>Testy</dt><dd>{summary.plan?.verification === "passed" ? "przeszło" : summary.plan?.verification === "failed" ? "nie przeszło" : "nieuruchomione"}</dd></div>
              <div><dt>Zlecono</dt><dd>{formatTime(summary.queuedAt)}</dd></div>
              <div><dt>Start</dt><dd>{summary.startedAt ? formatClock(summary.startedAt) : "—"}</dd></div>
              <div><dt>Czas</dt><dd><Elapsed run={summary} /></dd></div>
            </dl>
          </div>
          <div>
            <h3>Zużycie (raport Claude Code)</h3>
            <dl className="kv">
              <div><dt>Wejście</dt><dd>{formatCount(summary.tokens.input)}</dd></div>
              <div><dt>Wyjście</dt><dd>{formatCount(summary.tokens.output)}</dd></div>
            </dl>
          </div>
          {detail?.worktreePath && (
            <div>
              <h3>Kopia plików</h3>
              <p className="hint">Gałąź <code>{detail.branch}</code>. Scalasz ją sam, gdy zmiany Ci odpowiadają.</p>
              <p><code>{detail.worktreePath}</code></p>
            </div>
          )}
          <GivenContext id={id} />
          <div>
            <h3>Limit Claude</h3>
            <LimitMeters claude={claude} />
          </div>
          </div>
        ) },
      ]}>
        <div className="pane-section">
          <div className="pane-head">
            <strong title={summary.title}>{summary.title}</strong>
            <span className="buttons">
              {summary.plan?.series && <span className="chip">{seriesLabel(summary.plan.series)}</span>}
              <span className="chip" data-tone={runTone(summary)}>{runLabel(summary)}</span>
              {summary.plan?.series && (
                <button type="button" disabled={busy} title="To zadanie idzie do końca, następne z planu się nie zacznie." onClick={() => void run(() => call("runs.endSeries", { id }))}>Zakończ serię</button>
              )}
              {status === "completed" && detail?.id === id && <WorkNote project={summary.repositoryName} title={summary.title} reply={detail.messages.findLast((m) => m.kind === "assistant")?.text ?? ""} />}
              {settled && (
                <ConfirmButton label="Usuń wątek" icon="trash" confirm={`Usunąć bezpowrotnie rozmowę${unmerged}?`} disabled={busy || testing}
                  onConfirm={() => void run(async () => { await call("runs.delete", { id }); onDeleted(); })} />
              )}
              {active.has(status) && act("Przerwij", "runs.interrupt")}
              {(status === "queued" || status === "interrupted") && act("Anuluj", "runs.cancel")}
              {active.has(status) && (
                <ConfirmButton label="Anuluj" icon="close" confirm="Zatrzymać na stałe?" disabled={busy} onConfirm={() => void run(() => call("runs.cancel", { id }))} />
              )}
            </span>
          </div>
          <div className="pane-body" ref={scroller}>
            {detail && detail.id === id ? (
              <>
                {detail.messagesOmitted > 0 && <p className="hint">Starszych wiadomości ({formatCount(detail.messagesOmitted)}) nie pokazuję.</p>}
                <Transcript messages={detail.messages.filter((m) => m.kind !== "system" || !noteTopic(m.text))} running={active.has(status)} afterFirst={summary.plan && (summary.plan.summary !== "" || summary.plan.steps.length > 0) && <TaskPlan plan={summary.plan} />} />
              </>
            ) : <p className="hint">Wczytuję przebieg…</p>}
            {(diff?.files.length ?? 0) === 0 && unchecked && unchecked !== "nic" && <p className="status" data-tone="wait">Claude nie sprawdził: {unchecked}</p>}
            {summary.failureCode && <p>{runFailureText[summary.failureCode]}{summary.failureMessage && <> <code>{summary.failureMessage}</code></>}</p>}
            {summary.waitingFor === "usage_limit" && <p className="hint">Czeka na reset limitu.</p>}
            <ErrorLine text={error} />
          </div>
          <ApprovalCards runId={id} pending={pending} />
          {status === "interrupted" && summary.plan?.ask && <AskForm run={summary} ask={summary.plan.ask} />}
          {status === "completed" && (noNext
            ? <p className="hint">Ten projekt nie ma w planie następnego zadania gotowego do startu.</p>
            : summary.plan?.ask && <IconButton icon="next" label="Następne zadanie z planu" className="next-task" disabled={busy} onClick={() => void run(next)} />)}
          {canContinue && !summary.plan?.ask && (
            <div className="pane-foot">
              {moved !== null && moved === follow && (
                <div className="callout" data-tone="wait" role="status">
                  <p>To wygląda na nowy temat. Nowa sesja zacznie bez dotychczasowej rozmowy, więc zużyje mniej limitu.</p>
                  <div className="buttons">
                    <button type="button" className="primary" disabled={busy} onClick={() => sendFollow("new")}>Zacznij nową sesję</button>
                    <button type="button" disabled={busy} onClick={() => sendFollow("same")}>Wyślij tutaj</button>
                  </div>
                </div>
              )}
              <form className="composer follow" onSubmit={(event) => { event.preventDefault(); if (follow.trim() !== "") sendFollow(); }}>
                <textarea
                  aria-label="Dalsze polecenie" rows={1} spellCheck={false} readOnly={busy}
                  placeholder={status === "interrupted" || status === "cancelled" ? "Kontynuuj albo napisz, co zmienić" : "Dalsze polecenie w tej samej sesji"}
                  value={follow} onChange={(event) => setFollow(event.target.value)}
                  onKeyDown={sendOnEnter}
                />
                <div className="composer-bar">
                  {status === "completed" && !noNext && <IconButton icon="next" label="Następne zadanie z planu" disabled={busy} onClick={() => void run(next)} />}
                  <IconButton icon={talking ? "stop" : "talk"} label={talking ? "Zakończ rozmowę" : "Rozmowa"} aria-pressed={talking} title="Rozmowa: czyta odpowiedź, słucha do pauzy i sam wysyła. Każda wypowiedź zużywa limit Claude." onClick={() => setTalking(!talking)} />
                  {talking && detail?.id === id && detail.version === summary.version ? (
                    <Conversation
                      reply={detail.messages.findLast((m) => m.kind === "assistant")?.text ?? ""}
                      onText={(text) => void run(() => send(text, "same"))}
                      onEnd={() => setTalking(false)}
                    />
                  ) : !talking && <MicButton onText={(text) => setFollow((current) => (current.trim() ? `${current.trim()} ${text}` : text))} />}
                  {(status === "interrupted" || status === "cancelled") && (
                    <IconButton icon="play" label="Kontynuuj" disabled={busy} onClick={() => void run(() => call("runs.resume", { id, prompt: "Continue where you stopped, without repeating finished work." }))} />
                  )}
                  <IconButton type="submit" icon="send" label="Wyślij" className="primary send" disabled={busy || follow.trim() === ""} />
                </div>
              </form>
            </div>
          )}
        </div>
      </Docks>
    </>
  );
}

/** What the app itself did to the run, newest first; the output of a command keeps its lines. */
function Notes({ items, empty }: { items: RunMessage[]; empty: string }) {
  if (items.length === 0) return <p className="hint">{empty}</p>;
  return (
    <ul className="plain notes">
      {items.toReversed().map((m) => {
        const [first, ...rest] = m.text.split("\n");
        return <li key={m.position}><time className="hint">{formatClock(m.createdAt)}</time><span>{first}</span>{rest.length > 0 && <pre>{rest.join("\n")}</pre>}</li>;
      })}
    </ul>
  );
}

/** Ticks by the second on its own, so the rest of the screen is not redrawn. */
function Elapsed({ run }: { run: RunSummary }) {
  const duration = runDuration(run, useNow(1_000));
  return duration === null ? "—" : formatDuration(duration);
}

/** Before the first turn: which task of the plan the order means. No work starts until the answer. */
function AskForm({ run: summary, ask }: { run: RunSummary; ask: NonNullable<RunPlan["ask"]> }) {
  const [answer, setAnswer] = useState("");
  const [task, setTask] = useState("");
  const { busy, error, run } = useAction();
  const model = modelText[summary.model].name;
  const proposed = (ask.tasks ?? []).slice(0, ask.guess?.proposed ?? 0);
  const others = (ask.tasks ?? []).slice(proposed.length);
  const ready = (ask.tasks ?? []).length === 0 || task !== "" || answer.trim() !== "";
  const start = (picked = task) => void run(() => call("runs.answer", { id: summary.id, answer, model: summary.model, ...(picked ? { task: picked } : {}) }));
  const asWritten = () => void run(() => call("runs.answer", { id: summary.id, answer: "", model: summary.model, asWritten: true }));
  return (
    <div className="pane-foot">
      <div className="callout" data-tone="wait">
        <div className="ask">
          <strong>Pytanie przed startem</strong>
          <p>{ask.question ?? `Praca wystartuje na modelu ${model}.`}</p>
          {proposed.length > 0 && (
            <>
              <ul className="proposals" aria-label="Proponowane zadania">
                {proposed.map((t) => (
                  <li key={t.id}><button type="button" disabled={busy} onClick={() => start(t.id)}><strong>{t.id}</strong><span>{t.title}</span>{t.status && <small>{t.status}</small>}</button></li>
                ))}
              </ul>
              <p className="hint">Kliknięcie zadania od razu zaczyna pracę na modelu {model}.</p>
            </>
          )}
          {others.length > 0 && (
            <select aria-label="Zadanie z planu" value={task} disabled={busy} onChange={(event) => setTask(event.target.value)}>
              <option value="">{proposed.length > 0 ? "Inne zadanie z planu" : "Wybierz zadanie"}</option>
              {others.map((t) => <option key={t.id} value={t.id}>{t.id}: {t.title}{t.status ? ` (${t.status})` : ""}</option>)}
            </select>
          )}
          {ask.question && (
            <input aria-label="Dopisek do polecenia" placeholder={ask.tasks?.length ? "Albo napisz, co zrobić" : undefined} value={answer}
              onKeyDown={(event) => event.key === "Enter" && !busy && ready && start()} onChange={(event) => setAnswer(event.target.value)} />
          )}
          <ErrorLine text={error} />
        </div>
        <div className="buttons">
          <button type="button" className="primary" disabled={busy || !ready} onClick={() => start()}>Uruchom: {model}</button>
          {ask.question && <button type="button" disabled={busy} onClick={asWritten}>Wykonaj tak, jak napisałem</button>}
        </div>
      </div>
    </div>
  );
}

const stepWord = (n: number) => (n === 1 ? "krok" : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? "kroki" : "kroków");
const marks: Record<Step["status"], string> = { ok: "✓", error: "✕", denied: "⊘", pending: "·" };

/** What was said reads as text; what was done is folded away, one quiet line per group. */
/** Oldest at the top; `afterFirst` sits under what was asked. */
function Transcript({ messages, running, afterFirst }: { messages: RunMessage[]; running: boolean; afterFirst?: ReactNode }) {
  const blocks = toBlocks(messages);
  return (
    <ol className="transcript">
      {blocks.map((block, i) => (
        <Fragment key={block.key}>
          <TranscriptBlock block={block} live={running && i === blocks.length - 1} />
          {i === 0 && afterFirst && <li>{afterFirst}</li>}
        </Fragment>
      ))}
    </ol>
  );
}

/** What the independent check found, next to the button that merges (ADR-084). */
function ReviewStatus({ review }: { review: Review }) {
  const text = {
    running: "Osobna kontrola sprawdza, czy praca spełnia całe polecenie.", passed: "Osobna kontrola nie znalazła braków.",
    gaps: "Są braki, więc praca nie jest gotowa:", error: "Kontrola się nie odbyła. Nie wiadomo, czy praca jest kompletna.",
  }[review.state];
  return (
    <>
      <p className="status" data-tone={{ running: "wait", passed: "good", gaps: "bad", error: "wait" }[review.state]} role="status">{text}</p>
      {review.gaps.length > 0 && <ul className="hint">{review.gaps.map((gap) => <li key={gap}>{gap}</li>)}</ul>}
      {review.owner.length > 0 && <><p className="status" data-tone="wait">Tylko Ty możesz to sprawdzić:</p><ul className="hint">{review.owner.map((item) => <li key={item}>{item}</li>)}</ul></>}
    </>
  );
}

function TranscriptBlock({ block, live }: { block: Block; live: boolean }) {
  if (block.kind === "say") {
    const { message } = block;
    if (message.kind === "user" && message.text.startsWith(reviewMark)) return <li className="say note"><p className="prose">{message.text.slice(reviewMark.length).trim()}</p></li>;
    if (message.kind === "user") return <li className="say mine"><p className="prose">{message.text}</p></li>;
    if (message.kind === "system") return <li className="say note">{message.text}</li>;
    return <li className="say"><RichText text={message.text} /><SpeakButton text={message.text} /></li>;
  }
  const { steps } = block;
  const last = steps.at(-1)!;
  const failed = steps.filter((s) => s.status === "error" || s.status === "denied").length;
  return (
    <li>
      <details className="steps" data-live={live ? "" : undefined}>
        <summary>
          <span className="steps-count">{steps.length} {stepWord(steps.length)}</span>
          <span className="steps-last" title={last.title}>{last.title}</span>
          {failed > 0 && <span className="steps-failed">{failed} z błędem</span>}
        </summary>
        <ul className="plain">{steps.map((s) => <StepRow key={s.key} step={s} />)}</ul>
      </details>
    </li>
  );
}

function StepRow({ step }: { step: Step }) {
  return (
    <li>
      <details className="step" data-status={step.status}>
        <summary><span className="mark" aria-hidden="true">{marks[step.status]}</span><span className="what" title={step.title}>{step.title}</span></summary>
        {step.detail && <pre><code>{step.detail}</code></pre>}
        {step.output && <pre className="output"><code>{step.output}</code></pre>}
      </details>
    </li>
  );
}
