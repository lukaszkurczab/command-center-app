import {
  claudeModels, defaultStages, emptyWorkflow, reportOf, resolveStages, type Review, reviewMark, taskReportMark, type WorkflowConfig, type ClaudeModel, type Repository, type RunDetail, type RunDiff, type RunMessage,
  type RunSummary, type Integration, type PushResult, type RunPlan, tr,
} from "@command-center/contracts";
import { WorkNote } from "./WorkNote.tsx";
import { ApprovalCards, ApprovalCount, approvalCounts, type Pending } from "./Approvals.tsx";
import type { LineComment } from "./comments.ts";
import { LivePreview } from "./LivePreview.tsx";
import { Artifacts, Comments, GivenContext, Results } from "./RunExtras.tsx";
import { Fragment, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import type { Project } from "@command-center/contracts";
import { repositoryOf, type Draft, type OpenMatter } from "./Projects.tsx";
import { gitTone, noteTopic, pointsOf, returnParts, testsMark } from "./run-notes.ts";
import { ownerParts, ownerPrompt, taken, taskPrompt, titleOf } from "./task-prompt.ts";
import { threadText } from "./thread-text.ts";
import { call } from "./api.ts";
import { type ClaudeStatusHandle, Meter } from "./ClaudeStatus.tsx";
import type { Live } from "./data.ts";
import { RichText } from "./Diagram.tsx";
import { ChurnTotal, DiffView } from "./DiffView.tsx";
import { Docks, follow as followPointer } from "./Docks.tsx";
import { Conversation, MicButton, SpeakButton } from "./speech.tsx";
import { runDuration, useNow } from "./metrics.ts";
import {
  formatAgo, formatClock, formatCount, formatDuration, formatTime, modelText, pluginLabel, runFailureText,
  awaitsOwner, awaitsStage, runLabel, runMood, seriesLabel, reviewTones, verdictOf, runTone, projectLabel,
} from "./texts.ts";
import { type Block, type Step, toBlocks } from "./steps.ts";
import { Icon, type IconName } from "./Icons.tsx";
import { PastedList, usePasted } from "./Pasted.tsx";
import { ConfirmButton, ErrorLine, IconButton, RunStages, Scene, useAction, sendOnEnter } from "./ui.tsx";

const diagramHint = "If a diagram would make the answer clearer, include it as a fenced ```mermaid block (or an inline <svg>); the app draws it locally.";
const active = new Set<RunSummary["status"]>(["starting", "running", "awaiting_approval"]);
const dotTone = (run: RunSummary) => (run.status === "queued" || run.status === "cancelled" ? undefined : (runTone(run) ?? "info"));

/** One line of the list. */
interface WorkItem {
  id: string;
  title: string;
  meta: string;
  at: number;
  group: "active" | "queued" | "done";
  tone: "good" | "wait" | "bad" | "info" | undefined;
  live: boolean;
  run: RunSummary;
}

function workItems(live: Live, now: number): WorkItem[] {
  return (live.runs ?? []).map((run): WorkItem => ({
    id: run.id, title: run.title, at: run.queuedAt, run, live: active.has(run.status), tone: dotTone(run),
    group: active.has(run.status) || awaitsOwner(run) ? "active" : run.status === "queued" ? "queued" : "done",
    meta: `${projectLabel(run.repositoryName)} · ${modelText[run.model].name} · ${formatAgo(run.queuedAt, now)}${run.plan?.delivery ? ` · ${run.plan.delivery === "pushed" ? tr("wypchnięte", "pushed") : run.plan.delivery === "pr" ? tr("PR otwarty", "PR open") : tr("scalone", "merged")}` : ""}`,
  })).sort((a, b) => b.at - a.at);
}

/** Projects by their newest task; inside one, what still runs or waits comes first. */
function byProject(items: WorkItem[]): { name: string; items: WorkItem[] }[] {
  const groups = new Map<string, { name: string; items: WorkItem[] }>();
  for (const item of items) {
    const name = projectLabel(item.run.repositoryName || tr("Bez projektu", "No project"));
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
 * The one work screen. On the left every task.
 * Open ones are tabs; a tab is a task id, "new" for the form, or a matter whose conversation has not started.
 */
export function Workbench({ visible, pending, live, claude, tabs, matters, selected, onOpen, onClose, onMove, draft, onDraftUsed, onNext }: {
  visible: boolean;
  pending: Pending;
  live: Live;
  claude: ClaudeStatusHandle;
  tabs: string[];
  matters: OpenMatter[];
  selected: string | null;
  onOpen: (id: string) => void;
  onClose: (id: string) => void;
  onMove: (id: string, over: string) => void;
  draft: Draft | null;
  onDraftUsed: () => void;
  onNext: (draft: Draft) => void;
}) {
  const now = useNow();
  const items = useMemo(() => workItems(live, now), [live.runs, now]);
  const autoOpened = useRef(false);
  // The first time the tasks are known, open the one that is busy, so the screen does not start empty.
  useEffect(() => {
    if (autoOpened.current || live.runs === null) return;
    autoOpened.current = true;
    if (tabs.length === 0) onOpen((items.find((i) => i.group === "active") ?? items[0])?.id ?? "new");
  }, [live.runs]);
  const item = items.find((i) => i.id === selected) ?? null;
  const counts = approvalCounts(pending.approvals);
  const matter = matters.find((m) => m.id === selected) ?? null;
  const mood = item ? runMood(item.run) : matter ? "wait" : "calm";
  return (
    <div className="work screen" data-mood={mood} data-open={item || matter ? "" : undefined}>
      <Scene><CopyStreams /></Scene>
      <WorkList counts={counts} items={items} loaded={live.runs !== null} selected={selected} onSelect={onOpen} onDeleted={onClose} />
      <div className="work-main">
        <TabStrip counts={counts} tabs={tabs} matters={matters} selected={selected} items={items} onSelect={onOpen} onClose={onClose} onMove={onMove} onNew={() => onOpen("new")} />
        <div className="work-body">
          {selected === "new" ? (
            <NewWork visible={visible} draft={draft} onDraftUsed={onDraftUsed} onCreated={(id) => { onClose("new"); onOpen(id); }} />
          ) : matter ? (
            <MatterPane key={matter.id} {...matter} onCreated={(id) => { onClose(matter.id); onOpen(id); }} />
          ) : item ? (
            <RunPane key={item.id} pending={pending} run={item.run} family={items.filter((i) => i.run.plan?.parent === item.id || i.id === item.run.plan?.parent).map((i) => i.run)} tick={live.ticks[item.id] ?? 0} claude={claude} onNext={onNext} onOpen={onOpen} />
          ) : (
            <div className="empty-state">
              <strong className="headline">{selected === null ? tr("Nie ma otwartych zadań", "No open tasks") : tr("Tego zadania już nie ma", "This task no longer exists")}</strong>
              <span>{tr("Wybierz zadanie z listy po lewej albo utwórz nowe.", "Choose a task from the list on the left or create a new one.")}</span>
              <button type="button" className="primary" onClick={() => onOpen("new")}><Icon name="plus" />{tr("Nowe zadanie", "New task")}</button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Streams of light that run together at the upper right, from the farthest and softest to the nearest. */
const streams = [
  { shape: "M-100 330 C500 330 900 250 1180 130 S1500 10 1720 -10 V50 C1520 60 1400 130 1240 230 S600 470 -100 470 Z", light: 0.24, blur: 30 },
  { shape: "M-100 190 C460 200 860 190 1130 110 S1480 14 1720 0 V40 C1500 44 1360 100 1190 176 S560 300 -100 290 Z", light: 0.26, blur: 25 },
  { shape: "M-100 84 C420 110 820 130 1090 84 S1460 16 1720 6 V30 C1500 34 1330 76 1150 126 S500 196 -100 160 Z", light: 0.28, blur: 20 },
];

/** Work under way: separate copies flow together into one, lit where they meet. */
function CopyStreams() {
  return (
    <>
      <defs>
        <radialGradient id="stream-sky"><stop offset="0" stopColor="currentColor" stopOpacity="0.34" /><stop offset="0.45" stopColor="currentColor" stopOpacity="0.1" /><stop offset="1" stopColor="currentColor" stopOpacity="0" /></radialGradient>
        {streams.map(({ light, blur }, i) => (
          <Fragment key={blur}>
            <radialGradient id={`stream-${i}`} cx="1440" cy="60" r="760" gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="currentColor" stopOpacity={light} /><stop offset="0.5" stopColor="currentColor" stopOpacity={light / 3} /><stop offset="1" stopColor="currentColor" stopOpacity="0.02" /></radialGradient>
            <filter id={`stream-blur-${i}`}><feGaussianBlur stdDeviation={blur} /></filter>
          </Fragment>
        ))}
      </defs>
      <ellipse cx="1440" cy="40" rx="520" ry="300" fill="url(#stream-sky)" />
      {streams.map(({ shape, blur }, i) => <path key={blur} d={shape} fill={`url(#stream-${i})`} filter={`url(#stream-blur-${i})`} />)}
    </>
  );
}

function NewWork({ visible, onCreated, draft, onDraftUsed }: { visible: boolean; onCreated: (id: string) => void; draft: Draft | null; onDraftUsed: () => void }) {
  return (
    <section className="pane compose-pane" aria-label={tr("Nowe zadanie", "New task")}>
      <div className="pane-body">
        <div className="compose">
          <h1 className="headline">{tr("Co jest do zrobienia?", "What needs doing?")}</h1>
          <p className="hint">{tr("Claude pracuje na kopii ostatniego commitu i nie dotyka Twoich plików.", "Claude works on a copy of the last commit and does not touch your files.")}</p>
          <NewRun visible={visible} onCreated={onCreated} draft={draft} onDraftUsed={onDraftUsed} />
        </div>
      </div>
    </section>
  );
}

/** A matter that waits for the owner, as the agent's opening message. Claude starts with the owner's first answer, so opening it costs nothing. */
function MatterPane({ project, matter, onCreated }: OpenMatter & { onCreated: (id: string) => void }) {
  const [answer, setAnswer] = useState("");
  const { busy, error, run } = useAction();
  const pasted = usePasted(run);
  const message = pasted.withImages(answer);
  const send = async () => onCreated((await call("runs.submit", { repositoryId: await repositoryOf(project), project: project.name, prompt: ownerPrompt(project, matter, message) })).id);
  return (
    <section className="pane center" aria-label={tr("Rozmowa o sprawie", "Conversation about the matter")}>
      <div className="pane-section">
        <div className="pane-head"><strong title={titleOf(matter)}>{titleOf(matter)}</strong><span className="chip">{projectLabel(project.name)}</span></div>
        <div className="pane-body">
          <ol className="transcript"><li className="say"><RichText text={matter} /></li></ol>
          <ErrorLine text={error} />
        </div>
        <div className="pane-foot">
          <form className="composer follow" onSubmit={(event) => { event.preventDefault(); if (message !== "") void run(send); }}>
            <PastedList images={pasted.images} remove={pasted.remove} disabled={busy} />
            <textarea autoFocus aria-label={tr("Twoja odpowiedź", "Your answer")} rows={1} spellCheck={false} readOnly={busy} placeholder={tr("Napisz decyzję albo zapytaj, o co chodzi", "Write your decision or ask what this is about")}
              value={answer} onChange={(event) => setAnswer(event.target.value)} onPaste={pasted.onPaste} onKeyDown={sendOnEnter} />
            <div className="composer-bar">
              <MicButton onText={(text) => setAnswer((current) => (current.trim() ? `${current.trim()} ${text}` : text))} />
              <IconButton type="submit" icon="send" label={busy ? tr("Wysyłam…", "Sending…") : tr("Wyślij", "Send")} className="primary send" disabled={busy || message === ""} />
            </div>
          </form>
        </div>
      </div>
    </section>
  );
}

function TabStrip({ counts, tabs, matters, selected, items, onSelect, onClose, onMove, onNew }: {
  counts: Map<string, number>;
  tabs: string[];
  matters: OpenMatter[];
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
    <div className="tabbar" role="tablist" aria-label={tr("Otwarte zadania", "Open tasks")}>
      {tabs.map((id) => {
        const item = items.find((i) => i.id === id);
        const matter = matters.find((m) => m.id === id);
        const title = id === "new" ? tr("Nowe zadanie", "New task") : matter ? titleOf(matter.matter) : (item?.title ?? tr("Zadanie", "Task"));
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
            <button type="button" className="tab-close" aria-label={tr(`Zamknij kartę: ${title}`, `Close tab: ${title}`)} onClick={() => onClose(id)}>
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d="M2 2l6 6M8 2L2 8" /></svg>
            </button>
          </div>
        );
      })}
      <button type="button" className="tab-add" aria-label={tr("Nowe zadanie", "New task")} title={tr("Nowe zadanie", "New task")} onClick={onNew}><Icon name="plus" /></button>
    </div>
  );
}

const groupSize = 5;

function WorkList({ counts, items, loaded, selected, onSelect, onDeleted }: { counts: Map<string, number>; items: WorkItem[]; loaded: boolean; selected: string | null; onSelect: (id: string) => void; onDeleted: (id: string) => void }) {
  const [note, setNote] = useState<RunDetail | null>(null);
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
      { name: tr("Aktywne", "Active"), items: shown.filter((i) => i.group === "active") },
      { name: tr("W kolejce", "Queued"), items: shown.filter((i) => i.group === "queued") },
      { name: tr("Zakończone", "Finished"), items: shown.filter((i) => i.group === "done") },
    ].filter((g) => g.items.length > 0);
  }, [items, query, by]);
  return (
    <>
      <nav className="pane lift" aria-label={tr("Zadania", "Tasks")}>
        <div className="pane-head"><strong>{tr("Zadania", "Tasks")}</strong><IconButton icon="plus" label={tr("Nowe zadanie", "New task")} className="primary" onClick={() => onSelect("new")} /></div>
        <div className="runs-filter">
          <input type="text" aria-label={tr("Filtruj zadania", "Filter tasks")} placeholder={tr("Filtruj zadania", "Filter tasks")} spellCheck={false} value={query} onChange={(event) => setQuery(event.target.value)} />
          <div className="switch" role="radiogroup" aria-label={tr("Grupowanie zadań", "Group tasks")}>
            <button type="button" role="radio" aria-checked={by === "status"} onClick={() => group("status")}>{tr("Wg stanu", "By state")}</button>
            <button type="button" role="radio" aria-checked={by === "project"} onClick={() => group("project")}>{tr("Wg projektu", "By project")}</button>
          </div>
        </div>
        <div className="pane-body" style={{ padding: 0 }}>
          {loaded && items.length === 0 && <p className="empty" style={{ padding: "0 14px" }}>{tr("Nie ma jeszcze żadnego zadania.", "There are no tasks yet.")}</p>}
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
                  <div key={i.id} className="run-row">
                    <button type="button" className="run-item" data-audit="run" aria-current={selected === i.id ? "true" : undefined} onClick={() => onSelect(i.id)}>
                      <span className="dot" data-tone={i.tone} data-live={i.live ? "" : undefined} />
                      <span>
                        <div className="name" title={i.title}>{i.title}</div>
                        <div className="meta" title={i.meta}>{i.meta}</div>
                      </span>
                      <ApprovalCount count={counts.get(i.id)} />
                    </button>
                    <RunMenu run={i.run} onNote={setNote} onDeleted={() => onDeleted(i.id)} />
                  </div>
                ))}
                {open && !searching && group.items.length > groupSize && (all || shown.length < group.items.length) && (
                  <button type="button" className="run-more" onClick={() => setFull(toggle(full, key))}>{all ? tr("Pokaż mniej", "Show fewer") : tr(`Pokaż jeszcze ${group.items.length - shown.length}`, `Show ${group.items.length - shown.length} more`)}</button>
                )}
              </div>
            );
          })}
        </div>
      </nav>
      {/* Outside the list: its blur would hold a fixed window inside it. */}
      {note && <WorkNote project={note.repositoryName} title={note.title} reply={replyOf(note)} onClose={() => setNote(null)} />}
    </>
  );
}

const replyOf = (detail: RunDetail) => detail.messages.findLast((m) => m.kind === "assistant")?.text ?? "";

/** What can be done with a task without opening it. The task is read when the menu opens. */
function RunMenu({ run: summary, onNote, onDeleted }: { run: RunSummary; onNote: (detail: RunDetail) => void; onDeleted: () => void }) {
  const { id, status, worktreePath } = summary;
  const menuId = useId();
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [diff, setDiff] = useState<RunDiff | null>(null);
  const [copied, setCopied] = useState<"copied" | "failed" | null>(null);
  const { busy, error, run } = useAction();
  const settled = !active.has(status) && status !== "queued";
  useEffect(() => {
    setDetail(null);
    setDiff(null);
    setCopied(null);
    if (!open) return;
    let current = true;
    void run(async () => {
      const read = await call("runs.get", { id });
      if (current) setDetail(read);
      if (!settled || !worktreePath) return;
      const changes = await call("runs.diff", { id });
      if (current) setDiff(changes);
    });
    return () => { current = false; };
  }, [open, id, settled, worktreePath, summary.version]);
  const testing = detail !== null && testsMark(detail.messages.filter((m) => m.kind === "system" && noteTopic(m.text) === "tests").map((m) => m.text)) === "running";
  // What a delete would take with it beyond the conversation; a copy that could not be read may hold anything.
  const unmerged = !worktreePath ? "" : !diff ? tr(" i kopię plików", " and the working copy") : diff.files.length > 0 ? tr(` i niescalone zmiany (plików: ${diff.files.length})`, ` and unmerged changes (files: ${diff.files.length})`) : "";
  return (
    <>
      <IconButton icon="dots" className="run-dots" label={tr(`Więcej działań: ${summary.title}`, `More actions: ${summary.title}`)} title={tr("Więcej działań", "More actions")} popoverTarget={menuId} />
      <div className="dock-menu run-menu" id={menuId} ref={menu} popover="auto" role="group" aria-label={tr("Działania na wątku", "Task actions")} onToggle={(event) => setOpen(event.newState === "open")}>
        {open && (
          <>
            {status === "completed" && <button type="button" disabled={!detail || replyOf(detail).trim() === ""} onClick={() => { menu.current!.hidePopover(); onNote(detail!); }}><Icon name="edit" />{tr("Notatka", "Note")}</button>}
            <button type="button" disabled={!detail} title={tr("Kopiuje całą rozmowę jako tekst. Wklej ją w rozmowie z Claude.", "Copies the whole conversation as text. Paste it into a conversation with Claude.")}
              onClick={() => void navigator.clipboard.writeText(threadText(detail!)).then(() => setCopied("copied"), () => setCopied("failed"))}>
              <Icon name={copied === "copied" ? "check" : "copy"} /><span aria-live="polite">{copied === "copied" ? tr("Skopiowano", "Copied") : copied === "failed" ? tr("Nie udało się skopiować", "Could not copy") : tr("Kopiuj wątek dla Claude", "Copy the thread for Claude")}</span>
            </button>
            {settled && (
              <ConfirmButton label={tr("Usuń wątek", "Delete task")} icon="trash" named confirm={tr(`Usunąć bezpowrotnie rozmowę${unmerged}?`, `Delete the conversation${unmerged} for good?`)} disabled={busy || testing}
                onConfirm={() => void run(async () => { await call("runs.delete", { id }); onDeleted(); })} />
            )}
            <ErrorLine text={error} />
          </>
        )}
      </div>
    </>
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
            <span>{key === "fiveHour" ? tr("Okno 5-godzinne", "5-hour window") : tr("Tydzień", "Week")}</span>
            {window ? <><Meter percent={window.percent} /><strong>{formatCount(window.percent)}%</strong><small>{window.resetsAt ? tr(`reset ${formatTime(window.resetsAt)}`, `resets ${formatTime(window.resetsAt)}`) : tr("bez czasu resetu", "no reset time")}</small></> : <small>{tr("brak danych", "no data")}</small>}
          </div>
        );
      }) : <p className="hint">{tr("Claude Code nie podał jeszcze procentu limitu.", "Claude Code has not reported a limit percentage yet.")}</p>}
      <p className="hint wide">{tr("Limity są wspólne dla Claude w terminalu, na claude.ai i tutaj.", "The limits are shared by Claude in the terminal, on claude.ai and here.")}</p>
    </div>
  );
}

/** Where a run starts from and goes to; empty means the usual branch of each repository. */
function BranchSelect({ branches, value, disabled, onChange }: { branches: string[]; value: string; disabled?: boolean; onChange: (branch: string) => void }) {
  return (
    <select aria-label={tr("Gałąź docelowa", "Target branch")} title={tr("Gałąź, na której praca się opiera i do której trafi po scaleniu.", "The branch the work starts from and is merged into.")} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
      <option value="">{tr("Gałąź domyślna", "Default branch")}</option>
      {/* The chosen one may have been deleted since. */}
      {[...new Set([...(value ? [value] : []), ...branches])].map((b) => <option key={b} value={b}>{b}</option>)}
    </select>
  );
}

const kindHints = {
  "": tr("Claude robi zadanie od razu.", "Claude does the task right away."),
  audit: tr("Drugi Claude robi ten sam przegląd osobno, nie widząc pierwszego raportu, a różnice trafiają do jednego raportu. Zużywa około dwa razy więcej limitu.", "A second Claude does the same review separately, without seeing the first report, and the differences go into one report. Uses about twice as much of the limit."),
  design: tr("Trzy kroki: zasady, makiety, kod. Kod powstaje dopiero po Twojej zgodzie na zasady i na makiety.", "Three steps: rules, mockups, code. The code is written only after you approve the rules and the mockups."),
};

function NewRun({ visible, onCreated, draft, onDraftUsed }: { visible: boolean; onCreated: (id: string) => void; draft: Draft | null; onDraftUsed: () => void }) {
  const [repositories, setRepositories] = useState<Repository[]>([]);
  // Null until read, so that no folder is preselected before the projects are known.
  const [projects, setProjects] = useState<Project[] | null>(null);
  // "project:<name>" (all its repositories, if any, and its vault), or the id of a connected folder that belongs to no project.
  const [target, setTarget] = useState("");
  const known = projects ?? [];
  const others = projects === null ? [] : repositories.filter((r) => r.disconnectedAt === null && r.name !== "Bez projektu" && !known.some((p) => p.repos.some((repo) => repo.path === r.localPath)));
  const project = known.find((p) => `project:${p.name}` === target);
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
  const [kind, setKind] = useState<"" | "audit" | "design">("");
  const [autoMerge, setAutoMerge] = useState(false);
  // Tasks of the plan to do one after another; the next one builds on the merged result of the one before.
  const [count, setCount] = useState(1);
  const canChain = project?.plan != null && autoMerge && !careful && kind === "";
  const chained = canChain && count > 1;
  // Empty: the usual branch of each repository.
  const [branch, setBranch] = useState("");
  const [branches, setBranches] = useState<string[]>([]);
  const { busy, error, run } = useAction();
  const pasted = usePasted(run);
  const folder = project ? repositories.find((r) => r.disconnectedAt === null && project.repos.some((p) => p.path === r.localPath))?.id : others.find((r) => r.id === target)?.id;
  useEffect(() => {
    setBranch("");
    setBranches([]);
    if (!visible || !folder) return;
    let current = true;
    void call("repositories.branches", { repositoryId: folder, ...(project ? { project: project.name } : {}) }).then((list) => { if (current) setBranches(list); }, () => {});
    return () => { current = false; };
  }, [visible, folder, project?.name]);

  useEffect(() => {
    if (!visible) return;
    void call("workflow.get", {}).then((w) => setWorkflow(w.config), () => {});
    void call("settings.get", {}).then((s) => setAutoMerge(s.autoMerge), () => {});
    void run(async () => {
      setRepositories(await call("repositories.list", {}));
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
    const match = known.find((p) => p.repos.some((r) => wanted.current.includes(r.path)));
    if (match) {
      setTarget(`project:${match.name}`);
      wanted.current = [];
    } else if (target === "" && projects !== null) {
      // The project of the last order, not the first of the list: a default that jumps sends work to the wrong project.
      const last = localStorage.getItem("orderTarget") ?? "";
      const listed = known.some((p) => `project:${p.name}` === last) || others.some((r) => r.id === last);
      setTarget(listed ? last : known[0] ? `project:${known[0].name}` : (others[0]?.id ?? "none"));
    }
  }, [repositories, projects, draft]);

  const submit = async () => {
    const typed = prompt.trim() || (chained && chosen.length === 0 ? "Następne zadanie z planu" : "");
    const request = [typed, ...chosen.map((t) => taskPrompt(project!, t))].filter(Boolean).join("\n\n");
    const text = pasted.withImages(`${request}${diagram ? `\n\n${diagramHint}` : ""}`);
    const repositoryId = project ? await repositoryOf(project) : target === "none" ? (await call("repositories.scratch", {})).id : target;
    const created = await call("runs.submit", { ...(careful ? { careful: true } : {}), repositoryId, ...(project ? { project: project.name } : {}), prompt: text, model, ...(branch ? { target: branch } : {}), ...(kind ? { kind } : {}), ...(chained ? { series: { left: count - 1, done: 0 } } : {}) });
    localStorage.setItem("orderTarget", target);
    setPrompt("");
    pasted.clear();
    setCount(1);
    setKind("");
    setPicked([]);
    onCreated(created.id);
  };
  return (
    <div className="new-run">
      <form className="composer" onSubmit={(event) => { event.preventDefault(); void run(submit); }}>
        <textarea aria-label={tr("Polecenie dla Claude", "Prompt for Claude")} placeholder={tr("Opisz, co Claude ma zrobić", "Describe what Claude should do")} spellCheck={false} value={prompt} onPaste={pasted.onPaste} onKeyDown={sendOnEnter} onChange={(event) => setPrompt(event.target.value)} />
        <PastedList images={pasted.images} remove={pasted.remove} disabled={busy} />
        {tasks.length > 0 && (
          <details className="plan-picks">
            <summary>{tr("Zadania z planu", "Tasks from the plan")}{chosen.length > 0 && `: ${chosen.map((t) => t.id).join(", ")}`}</summary>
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
          <select aria-label={tr("Projekt", "Project")} value={target} onChange={(event) => setTarget(event.target.value)}>
            {target === "" && <option value="" disabled>{tr("Wczytuję projekty…", "Loading projects…")}</option>}
            {known.map((p) => <option key={p.name} value={`project:${p.name}`}>{projectLabel(p.name)}</option>)}
            {others.map((r) => <option key={r.id} value={r.id}>{projectLabel(r.name)}</option>)}
            <option value="none">{tr("Bez projektu", "No project")}</option>
          </select>
          {branches.length > 1 && <BranchSelect branches={branches} value={branch} onChange={setBranch} />}
          <select aria-label={tr("Model", "Model")} value={model} title={modelText[model].hint} onChange={(event) => setModel(event.target.value as ClaudeModel)}>
            {claudeModels.map((m) => <option key={m} value={m}>{modelText[m].name}</option>)}
          </select>
          <select aria-label={tr("Rodzaj pracy", "Kind of work")} value={kind} title={kindHints[kind]} onChange={(event) => setKind(event.target.value as typeof kind)}>
            <option value="">{tr("Zwykła praca", "Regular work")}</option>
            <option value="audit">{tr("Przegląd lub audyt", "Review or audit")}</option>
            <option value="design">{tr("Praca nad wyglądem", "Design work")}</option>
          </select>
          {canChain && (
            <select aria-label={tr("Ile zadań z planu", "How many tasks from the plan")} value={count} title={tr("Po każdym gotowym, sprawdzonym i scalonym zadaniu samo zaczyna się następne z planu. Staje, gdy potrzebna jest Twoja decyzja albo coś się nie uda.", "After each task that is finished, checked and merged, the next one from the plan starts by itself. It stops when it needs your decision or something fails.")} onChange={(event) => setCount(Number(event.target.value))}>
              <option value={1}>{tr("Jedno zadanie", "One task")}</option>
              {[2, 3, 5, 10].map((n) => <option key={n} value={n}>{tr("Zadania z planu: ", "Tasks from the plan: ")}{n}</option>)}
            </select>
          )}
          <MicButton onText={(text) => setPrompt((current) => (current.trim() ? `${current.trim()} ${text}` : text))} />
          <label className="check"><input type="checkbox" checked={diagram} onChange={(event) => setDiagram(event.target.checked)} />{tr(" Diagram", " Diagram")}</label>
          <label className="check" title={tr("Ustawienie całej aplikacji, nie tego jednego zadania: dotyczy też prac, które już trwają. Po udanej pracy zmiany trafiają od razu do Twojej gałęzi (bez wypychania).", "A setting for the whole app, not just this task: it also applies to work already running. When the work succeeds, the changes go straight to your branch (without pushing).")}>
            <input type="checkbox" checked={autoMerge} onChange={(event) => void run(async () => setAutoMerge((await call("settings.update", { autoMerge: event.target.checked })).autoMerge))} />{tr(" Scalaj prace po zakończeniu", " Merge work when it finishes")}
          </label>
          <IconButton type="submit" icon="send" label={busy ? tr("Wysyłam…", "Sending…") : tr("Zleć Claude", "Hand to Claude")} className="primary send" disabled={busy || (prompt.trim() === "" && chosen.length === 0 && !chained) || target === ""} />
        </div>
      </form>
      <ErrorLine text={error} />
    </div>
  );
}

const stepText = { pending: tr("przed nami", "ahead"), in_progress: tr("w toku", "in progress"), done: tr("zrobione", "done") } as const;

/** Where the task stands, kept true by Claude. */
function TaskPlan({ plan }: { plan: RunPlan }) {
  const done = plan.steps.filter((s) => s.status === "done").length;
  return (
    <div className="task-plan">
      {plan.summary && <p>{plan.summary}</p>}
      {plan.steps.length > 0 && (
        <>
          <div className="segs" role="img" aria-label={tr(`Postęp: ${done} z ${plan.steps.length}`, `Progress: ${done} of ${plan.steps.length}`)}>
            {plan.steps.map((s, i) => <i key={i} data-status={s.status} />)}
            <small>{done}/{plan.steps.length}</small>
          </div>
          {plan.plugins.length > 0 && <small>{tr("Pluginy: ", "Plugins: ")}{plan.plugins.map(pluginLabel).join(", ")}</small>}
          <ol>{plan.steps.map((s, i) => <li key={i} data-status={s.status} aria-label={`${s.title}: ${stepText[s.status]}`}>{s.title}</li>)}</ol>
        </>
      )}
    </div>
  );
}

function RunPane({ pending, run: summary, family, tick, claude, onNext, onOpen }: { pending: Pending; run: RunSummary; family: RunSummary[]; tick: number; claude: ClaudeStatusHandle; onNext: (draft: Draft) => void; onOpen: (id: string) => void }) {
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
  const pasted = usePasted(run);
  const message = pasted.withImages(follow);
  const scroller = useRef<HTMLDivElement>(null);
  const { id, status } = summary;
  const send = async (prompt: string, topic?: "same" | "new") => {
    const { run: sent } = await call("runs.send", { id, prompt, ...(topic ? { topic } : {}) });
    setMoved(sent ? null : prompt);
    if (sent && topic === "new") onOpen(sent.id);
    return sent !== null;
  };
  const sendFollow = (topic?: "same" | "new") => void run(async () => { if (await send(message, topic)) { setFollow(""); pasted.clear(); } });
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
  }, [messageCount, diff === null]);

  const canContinue = status === "completed" || status === "failed" || status === "interrupted" || status === "cancelled";
  /** Claude is at work and takes a message on the way. */
  const telling = status === "running" || status === "awaiting_approval";
  const noted = (topic: "tests" | "git") => (detail?.id === id ? detail.messages.filter((m) => m.kind === "system" && noteTopic(m.text) === topic) : []);
  const notes = { tests: noted("tests"), git: noted("git") };
  const testing = testsMark(notes.tests.map((m) => m.text)) === "running";
  const failedTests = testsMark(notes.tests.map((m) => m.text)) === "failed";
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
  const goal = Object.values(summary.plan?.targets ?? {})[0] ?? "";
  const [branches, setBranches] = useState<string[]>([]);
  useEffect(() => {
    setBranches([]);
    if (!settled) return;
    let current = true;
    void call("runs.branches", { id }).then((list) => { if (current) setBranches(list); }, () => {});
    return () => { current = false; };
  }, [id, settled]);
  const review = status === "completed" ? summary.plan?.review : undefined;
  const changeActions = (
    <>
      {detail?.worktreePath && !settled && !diff && <button type="button" disabled={busy} onClick={() => void run(async () => setDiff(await call("runs.diff", { id })))}><Icon name="refresh" />{tr("Wczytaj zmiany", "Load changes")}</button>}
      {settled && diff && diff.files.length > 0 && !diff.delivered && branches.length > 1 && (
        <BranchSelect branches={branches} value={goal} disabled={busy || testing} onChange={(branch) => void run(async () => { await call("runs.setTarget", { id, branch: branch || null }); })} />
      )}
      {settled && diff && diff.files.length > 0 && !testing && (
        <button type="button" className={(!review || review.state === "passed") && !failedTests && !awaitsStage(summary) && !awaitsOwner(summary) ? "primary" : undefined} disabled={busy || review?.state === "running"}
          title={review?.state === "running" ? tr("Poczekaj, aż osobna kontrola skończy sprawdzać wynik.", "Wait until the separate check has finished checking the result.") : tr("Najpierw uruchamia testy z repozytorium; scala, gdy przejdą.", "Runs the repository's tests first; merges when they pass.")} onClick={() => merge()}><Icon name="merge" />{tr("Zatwierdź i scal", "Approve and merge")}</button>
      )}
      {settled && diff && diff.files.length > 0 && (failedTests || testing) && (
        <button type="button" disabled={busy} title={testing ? tr("Przerywa testy i od razu scala.", "Stops the tests and merges right away.") : undefined} onClick={() => merge(true)}><Icon name="merge" />{testing ? tr("Scal bez testów", "Merge without tests") : tr("Scal mimo to", "Merge anyway")}</button>
      )}
      {settled && diff && diff.files.length > 0 && !diff.delivered && (
        <ConfirmButton label={tr("Odrzuć zmiany", "Discard changes")} confirm={tr(`Usunąć kopię bezpowrotnie (plików: ${diff.files.length})?`, `Delete the copy for good (files: ${diff.files.length})?`)} disabled={busy || testing}
          onConfirm={() => void run(async () => { await call("runs.discard", { id }); setDiff(null); setComments([]); })} />
      )}
      {diff?.delivered === "merged" && (
        <button type="button" className={diff.files.length === 0 ? "primary" : undefined} disabled={busy} onClick={() => push()}><Icon name="upload" />{tr("Wypchnij", "Push")}</button>
      )}
      {diff?.delivered === "merged" && pushed?.others && (
        <button type="button" disabled={busy} onClick={() => push(true)}><Icon name="upload" />{tr("Wypchnij wszystko", "Push everything")}</button>
      )}
    </>
  );
  /** Finished work the owner can still move: its decision stands under the conversation, where a question from Claude would. */
  const decides = settled && diff !== null && (diff.files.length > 0 || diff.delivered === "merged" || integration !== null || pushed !== null);
  const testingText = tr("Testy trwają. Po „Zatwierdź i scal” albo przy scalaniu automatycznym scalę sam, gdy przejdą.", "Tests are running. After “Approve and merge”, or with automatic merging on, the app merges by itself once they pass.");
  const lastGit = notes.git.at(-1)?.text;
  const refused = integration !== null && !integration.merged && !integration.pr;
  /** Under the conversation the heading alone says that a merge was refused; the reason is in its tooltip and on the Git tab. */
  const outcome = (
    <>
      {integration && !(decides && refused) && (
        <p className="status" data-tone={refused ? "wait" : "good"} role="status">
          {integration.commit === null ? integration.reason : integration.pr ? tr(`Zatwierdzone (${integration.commit.slice(0, 8)}), otwarty PR: ${integration.pr}`, `Committed (${integration.commit.slice(0, 8)}), open PR: ${integration.pr}`) : integration.merged
            ? tr(`Zatwierdzone (${integration.commit.slice(0, 8)}) i scalone do ${integration.target}.${integration.reason ? ` ${integration.reason}` : ""}`, `Committed (${integration.commit.slice(0, 8)}) and merged into ${integration.target}.${integration.reason ? ` ${integration.reason}` : ""}`)
            : tr(`Zatwierdzone (${integration.commit.slice(0, 8)}), ale nie scalone. ${integration.reason}`, `Committed (${integration.commit.slice(0, 8)}), but not merged. ${integration.reason}`)}
        </p>
      )}
      {!decides && diff?.delivered && <p className="status" data-tone="good" role="status">{tr("Scalone i wypchnięte.", "Merged and pushed.")}</p>}
      {!integration && !pushed && !diff?.delivered && (testing ? !decides : lastGit && !(decides && gitTone(lastGit) === "wait")) && (
        <p className="status" data-tone={testing ? "info" : gitTone(lastGit!)} role="status">{testing ? testingText : lastGit}</p>
      )}
      {pushed && !pushed.pushed && <p className="status" data-tone="bad" role="status">{tr(`Nie udało się wypchnąć: ${pushed.reason}`, `Could not push: ${pushed.reason}`)}</p>}
      {pushed?.others && <ul className="hint">{pushed.others.map((line) => <li key={line}>{line}</li>)}</ul>}
    </>
  );
  const changesTitle = !diff ? tr("Zmiany", "Changes") : diff.files.length > 0 ? tr(`Zmiany · ${diff.files.length}`, `Changes · ${diff.files.length}`) : !diff.vault?.files.length && !diff.delivered ? tr("Bez zmian w plikach", "No file changes") : tr("Zmiany", "Changes");
  const act = (label: string, method: "runs.interrupt" | "runs.cancel") => (
    <IconButton icon={method === "runs.interrupt" ? "pause" : "close"} label={label} disabled={busy} onClick={() => void run(() => call(method, { id }))} />
  );
  return (
    <>
      <Docks label={tr("Przebieg pracy", "Activity")} panels={[
        { id: "changes", title: changesTitle, content: (
          <>
            {!decides && <div className="buttons dock-actions">{changeActions}</div>}
            {status === "completed" && summary.plan?.review && <ReviewStatus review={summary.plan.review} />}
            {diff && diff.files.length > 0 && unchecked && unchecked !== "nic" && <Notice tone="wait" title={tr("Claude nie sprawdził", "Claude did not check")} items={pointsOf(unchecked)} />}
            {!decides && outcome}
            {diff?.vaultCommitted && <p className="hint" role="status">{tr("W czasie tej pracy sejf się zmienił (zmieniać mogłeś też Ty albo inne wątki) i wszystko jest już zacommitowane.", "The vault changed while this task was running (you or other tasks could have changed it too) and everything is already committed.")}</p>}
            {!detail?.worktreePath && notes.git.length === 0 && <p className="hint">{tr("Kopia plików powstaje, gdy Claude zacznie pracę. Wtedy zmiany będzie można tu obejrzeć.", "The working copy is created when Claude starts working. Then you can see the changes here.")}</p>}
            <Comments picked={picked} comments={comments} busy={busy} onChange={setComments} onPicked={() => setPicked(null)}
              onSend={(prompt) => void run(async () => { await send(prompt, "same"); setComments([]); })} />
            {diff && (diff.files.length > 0 || (!diff.vault?.files.length && !diff.delivered)) && <DiffView diff={diff} {...(canContinue ? { onComment: setPicked } : {})} />}
            {diff?.vault && diff.vault.files.length > 0 && (
              <>
                <div className="vault-head">
                  <h3 title={tr("Wszystko, co zmieniło się w sejfie w czasie tej pracy. „Zatwierdź i scal” tego nie dotyczy.", "Everything that changed in the vault while this task was running. “Approve and merge” does not apply to it.")}>{tr("W sejfie (zapisane na dysku): ", "In the vault (saved on disk): ")}{diff.vault.files.length}</h3>
                  <span className="hint">{tr("także zmiany Twoje i innych wątków", "including your changes and those of other tasks")}</span>
                </div>
                <DiffView diff={diff.vault} lead={settled && <button type="button" disabled={busy} onClick={() => void run(async () => { await call("runs.commitVault", { id }); setDiff(await call("runs.diff", { id })); })}><Icon name="check" />{tr("Zacommituj zmiany w sejfie", "Commit the vault changes")}</button>} />
              </>
            )}
          </>
        ) },
        { id: "tests", title: tr("Testy", "Tests") + testMarks[testsMark(notes.tests.map((m) => m.text))], content: (
          <>
            {settled && diff && diff.files.length > 0 && <div className="buttons dock-actions"><IconButton icon="play" label={tr("Uruchom testy", "Run tests")} disabled={busy} title={tr("Uruchamia skrypt check albo test z repozytorium, w kopii tej pracy.", "Runs the repository's check or test script in this task's working copy.")} onClick={() => void run(() => call("runs.check", { id }))} /></div>}
            <Notes items={notes.tests} empty={tr("Testy tej pracy jeszcze nie były uruchamiane z aplikacji.", "The tests for this task have not been run from the app yet.")} />
          </>
        ) },
        { id: "ios", title: tr("Symulator", "Simulator"), lazy: true, content: <LivePreview source="ios" /> },
        { id: "browser", title: tr("Przeglądarka", "Browser"), lazy: true, content: <LivePreview source="browser" /> },
        { id: "shots", title: tr("Artefakty", "Artifacts"), lazy: true, content: <Artifacts id={id} tick={tick} /> },
        { id: "git", title: tr("Git", "Git"), content: <Notes items={notes.git} empty={tr("Nic jeszcze nie zatwierdzono ani nie wypchnięto.", "Nothing has been committed or pushed yet.")} /> },
        { id: "details", title: tr("Szczegóły", "Details"), content: (
          <div className="details">
          <div>
            <h3>{tr("Praca", "Work")}</h3>
            <dl className="kv">
              <div><dt>{tr("Stan", "Status")}</dt><dd>{runLabel(summary)}</dd></div>
              <div><dt>{tr("Repozytorium", "Repository")}</dt><dd>{projectLabel(summary.repositoryName)}</dd></div>
              <div><dt>{tr("Model", "Model")}</dt><dd>{modelText[summary.model].name}</dd></div>
              <div><dt>{tr("Tury", "Turns")}</dt><dd>{summary.turns}</dd></div>
              <div><dt>{tr("Testy", "Tests")}</dt><dd>{summary.plan?.verification === "passed" ? tr("przeszło", "passed") : summary.plan?.verification === "failed" ? tr("nie przeszło", "failed") : tr("nieuruchomione", "not run")}</dd></div>
              <div><dt>{tr("Zlecono", "Requested")}</dt><dd>{formatTime(summary.queuedAt)}</dd></div>
              <div><dt>{tr("Start", "Started")}</dt><dd>{summary.startedAt ? formatClock(summary.startedAt) : "—"}</dd></div>
              <div><dt>{tr("Czas", "Time")}</dt><dd><Elapsed run={summary} /></dd></div>
            </dl>
          </div>
          <div>
            <h3>{tr("Zużycie (raport Claude Code)", "Usage (Claude Code report)")}</h3>
            <dl className="kv">
              <div><dt>{tr("Wejście", "Input")}</dt><dd>{formatCount(summary.tokens.input)}</dd></div>
              <div><dt>{tr("Wyjście", "Output")}</dt><dd>{formatCount(summary.tokens.output)}</dd></div>
            </dl>
          </div>
          {detail?.worktreePath && (
            <div>
              <h3>{tr("Kopia plików", "Working copy")}</h3>
              <p className="hint">{tr("Gałąź ", "Branch ")}<code>{detail.branch}</code>{tr(". Scalasz ją sam, gdy zmiany Ci odpowiadają.", ". You merge it yourself when you are happy with the changes.")}</p>
              <p><code>{detail.worktreePath}</code></p>
            </div>
          )}
          <GivenContext id={id} />
          <div>
            <h3>{tr("Limit Claude", "Claude limit")}</h3>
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
              {active.has(status) && <time title={tr("Czas pracy", "Working time")}><Elapsed run={summary} /></time>}
              {summary.plan?.series && (
                <button type="button" disabled={busy} title={tr("To zadanie idzie do końca, następne z planu się nie zacznie.", "This task will finish; the next one from the plan will not start.")} onClick={() => void run(() => call("runs.endSeries", { id }))}>{tr("Zakończ serię", "End series")}</button>
              )}
              {status === "completed" && awaitsOwner(summary) && (
                <button type="button" disabled={busy} title={tr("Praca przejdzie do zakończonych. Rozmowa zostaje.", "The task moves to finished. The conversation stays.")} onClick={() => void run(() => call("runs.closeQuestion", { id }))}>{tr("Zamknij bez odpowiedzi", "Close without replying")}</button>
              )}
              {active.has(status) && act(tr("Przerwij", "Stop"), "runs.interrupt")}
              {(status === "queued" || status === "interrupted") && act(tr("Anuluj", "Cancel"), "runs.cancel")}
              {active.has(status) && (
                <ConfirmButton label={tr("Anuluj", "Cancel")} icon="close" confirm={tr("Zatrzymać na stałe?", "Stop for good?")} disabled={busy} onConfirm={() => void run(() => call("runs.cancel", { id }))} />
              )}
            </span>
          </div>
          {family.length > 0 && (
            <div className="family">
              <span>{summary.plan?.parent ? tr("Zlecone przez", "Started by") : tr("Zlecone zadania", "Tasks it started")}</span>
              {family.map((r) => <button key={r.id} type="button" className="chip" data-tone={runTone(r)} title={`${r.title}: ${runLabel(r)}`} onClick={() => onOpen(r.id)}><Icon name="link" /><span>{r.title}</span></button>)}
            </div>
          )}
          <RunStages run={summary} />
          <div className="pane-body" ref={scroller}>
            {detail && detail.id === id ? (
              <>
                {detail.messagesOmitted > 0 && <p className="hint">{tr("Starszych wiadomości (", "Older messages (")}{formatCount(detail.messagesOmitted)}{tr(") nie pokazuję.", ") are not shown.")}</p>}
                <Transcript messages={detail.messages.filter((m) => m.kind !== "system" || !noteTopic(m.text))} running={active.has(status)} afterFirst={summary.plan && (summary.plan.summary !== "" || summary.plan.steps.length > 0) && <TaskPlan plan={summary.plan} />} />
                <Results id={id} tick={tick} />
              </>
            ) : !error && <p className="hint">{tr("Wczytuję przebieg…", "Loading the activity…")}</p>}
            {(diff?.files.length ?? 0) === 0 && unchecked && unchecked !== "nic" && <Notice tone="wait" title={tr("Claude nie sprawdził", "Claude did not check")} items={pointsOf(unchecked)} />}
            {summary.plan?.audit === "done" && <p className="hint">{tr("Drugi, niezależny przegląd zrobiony. Szczegóły są w przebiegu.", "The second, independent review is done. The details are in the activity.")}</p>}
            {summary.plan?.audit === "due" && summary.plan.review?.state === "running" && <p className="status" role="status" data-tone="info">{tr("Drugi Claude robi ten sam przegląd osobno.", "A second Claude is doing the same review separately.")}</p>}
            {summary.failureCode && <p>{runFailureText[summary.failureCode]}{summary.failureMessage && <> <code>{summary.failureMessage}</code></>}</p>}
            {summary.waitingFor === "usage_limit" && <p className="hint">{tr("Czeka na reset limitu.", "Waiting for the limit to reset.")}</p>}
            <ErrorLine text={error} />
          </div>
          <ApprovalCards runId={id} pending={pending} />
          {decides && (
            <section className="verdict" aria-label={tr("Wynik pracy", "Result")} data-tone={diff.delivered ? "good" : testing ? "info" : failedTests ? "bad" : review && review.state !== "passed" && !awaitsOwner(summary) ? reviewTones[review.state] : status === "completed" ? "wait" : undefined}>
              <div className="verdict-text">
                <strong role="status" title={testing ? testingText : refused ? integration.reason ?? undefined : diff.delivered ? undefined : lastGit}>{verdictOf(summary, { delivered: diff.delivered, testing, failed: failedTests, refused })}</strong>
                {diff.files.length > 0 && <ChurnTotal files={diff.files} />}
              </div>
              <div className="buttons">{changeActions}</div>
              {outcome}
            </section>
          )}
          {awaitsStage(summary) && (
            <div className="callout" data-tone="wait">
              <p>{summary.plan?.design === "rules" ? tr("Krok 1 z 3: zasady. Uwagi wpisz poniżej; zgoda zaczyna makiety.", "Step 1 of 3: rules. Write your comments below; approval starts the mockups.") : tr("Krok 2 z 3: makiety są w zrzutach. Napisz poniżej, który wariant i co zmienić; zgoda zaczyna kod.", "Step 2 of 3: the mockups are in the screenshots. Write below which version you want and what to change; approval starts the code.")}</p>
              <div className="buttons">
                <button type="button" className="primary" disabled={busy} onClick={() => void run(() => call("runs.approveStage", { id }))}>{summary.plan?.design === "rules" ? tr("Zatwierdź zasady", "Approve rules") : tr("Zatwierdź makiety", "Approve mockups")}</button>
              </div>
            </div>
          )}
          {status === "interrupted" && summary.plan?.ask && <AskForm run={summary} ask={summary.plan.ask} />}
          {status === "completed" && (noNext
            ? <p className="hint">{tr("Ten projekt nie ma w planie następnego zadania gotowego do startu.", "This project's plan has no next task ready to start.")}</p>
            : summary.plan?.ask && <IconButton icon="next" label={tr("Następne zadanie z planu", "Next task from the plan")} className="next-task" disabled={busy} onClick={() => void run(next)} />)}
          {(canContinue || telling) && !summary.plan?.ask && (
            <div className="pane-foot">
              {moved !== null && moved === message && (
                <div className="callout" data-tone="wait" role="status">
                  <p>{tr("To wygląda na nowy temat. Nowa sesja zacznie bez dotychczasowej rozmowy, więc zużyje mniej limitu.", "This looks like a new topic. A new session starts without the conversation so far, so it uses less of the limit.")}</p>
                  <div className="buttons">
                    <button type="button" className="primary" disabled={busy} onClick={() => sendFollow("new")}>{tr("Zacznij nową sesję", "Start a new session")}</button>
                    <button type="button" disabled={busy} onClick={() => sendFollow("same")}>{tr("Wyślij tutaj", "Send here")}</button>
                  </div>
                </div>
              )}
              <form className="composer follow" onSubmit={(event) => { event.preventDefault(); if (message !== "") sendFollow(); }}>
                <PastedList images={pasted.images} remove={pasted.remove} disabled={busy} />
                <textarea
                  aria-label={tr("Dalsze polecenie", "Next prompt")} rows={1} spellCheck={false} readOnly={busy}
                  placeholder={telling ? tr("Dopowiedz coś, zanim Claude skończy", "Add something before Claude finishes") : status === "interrupted" || status === "cancelled" ? tr("Kontynuuj albo napisz, co zmienić", "Continue or say what to change") : tr("Dalsze polecenie w tej samej sesji", "Next prompt in the same session")}
                  value={follow} onChange={(event) => setFollow(event.target.value)}
                  onPaste={pasted.onPaste} onKeyDown={sendOnEnter}
                />
                <div className="composer-bar">
                  {status === "completed" && !noNext && <IconButton icon="next" label={tr("Następne zadanie z planu", "Next task from the plan")} disabled={busy} onClick={() => void run(next)} />}
                  {canContinue && <IconButton icon={talking ? "stop" : "talk"} label={talking ? tr("Zakończ rozmowę", "End conversation") : tr("Rozmowa", "Conversation")} aria-pressed={talking} title={tr("Rozmowa: czyta odpowiedź, słucha do pauzy i sam wysyła. Każda wypowiedź zużywa limit Claude.", "Conversation: reads the answer aloud, listens until you pause and sends by itself. Every turn uses the Claude limit.")} onClick={() => setTalking(!talking)} />}
                  {talking && canContinue && detail?.id === id && detail.version === summary.version ? (
                    <Conversation
                      reply={detail.messages.findLast((m) => m.kind === "assistant")?.text ?? ""}
                      onText={(text) => void run(() => send(text, "same"))}
                      onEnd={() => setTalking(false)}
                    />
                  ) : !talking && <MicButton onText={(text) => setFollow((current) => (current.trim() ? `${current.trim()} ${text}` : text))} />}
                  {(status === "interrupted" || status === "cancelled") && (
                    <IconButton icon="play" label={tr("Kontynuuj", "Continue")} disabled={busy} onClick={() => void run(() => call("runs.resume", { id, prompt: "Continue where you stopped, without repeating finished work." }))} />
                  )}
                  <IconButton type="submit" icon="send" label={tr("Wyślij", "Send")} className="primary send" disabled={busy || message === ""} />
                </div>
              </form>
            </div>
          )}
        </div>
      </Docks>
    </>
  );
}

/** Points the owner should read, one under another; the first line of a point says what, the rest is its evidence. */
function Notice({ tone, title, items, children }: { tone: "wait" | "bad" | "good"; title: string; items: readonly string[]; children?: ReactNode }) {
  return (
    <div className="notice" data-tone={tone}>
      <strong>{title}</strong>
      {items.length > 0 && (
        <ul>
          {items.map((item) => {
            const [what, ...evidence] = item.split("\n");
            return <li key={item}><RichText text={what!} />{evidence.length > 0 && <div className="evidence"><RichText text={evidence.join("\n")} /></div>}</li>;
          })}
        </ul>
      )}
      {children}
    </div>
  );
}

const testMarks = { none: "", passed: " · OK", failed: tr(" · błąd", " · failed"), running: tr(" · trwają", " · running") } as const;
const testTone = { none: undefined, passed: "good", failed: "bad", running: "info" } as const;

/** What the app itself did to the run, newest first; the output of a command keeps its lines, open only for the newest. */
function Notes({ items, empty }: { items: RunMessage[]; empty: string }) {
  if (items.length === 0) return <p className="hint">{empty}</p>;
  return (
    <ul className="plain notes">
      {items.toReversed().filter((m, i) => i === 0 || testsMark([m.text]) !== "running").map((m, i) => {
        const [first, ...rest] = m.text.split("\n");
        return <li key={m.position}><time className="hint">{formatClock(m.createdAt)}</time><span className="status" data-tone={testTone[testsMark([m.text])]}>{first}</span>{rest.length > 0 && <details open={i === 0}><summary>{tr("Wynik polecenia", "Command result")}</summary><pre>{rest.join("\n")}</pre></details>}</li>;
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
          <strong>{tr("Pytanie przed startem", "Question before starting")}</strong>
          <p>{ask.question ?? tr(`Praca wystartuje na modelu ${model}.`, `The task will run on ${model}.`)}</p>
          {proposed.length > 0 && (
            <>
              <ul className="proposals" aria-label={tr("Proponowane zadania", "Suggested tasks")}>
                {proposed.map((t) => (
                  <li key={t.id}><button type="button" disabled={busy} onClick={() => start(t.id)}><strong>{t.id}</strong><span>{t.title}</span>{t.status && <small>{t.status}</small>}</button></li>
                ))}
              </ul>
              <p className="hint">{tr("Kliknięcie zadania od razu zaczyna pracę na modelu ", "Clicking a task starts it right away on ")}{model}.</p>
            </>
          )}
          {others.length > 0 && (
            <select aria-label={tr("Zadanie z planu", "Task from the plan")} value={task} disabled={busy} onChange={(event) => setTask(event.target.value)}>
              <option value="">{proposed.length > 0 ? tr("Inne zadanie z planu", "Another task from the plan") : tr("Wybierz zadanie", "Choose a task")}</option>
              {others.map((t) => <option key={t.id} value={t.id}>{t.id}: {t.title}{t.status ? ` (${t.status})` : ""}</option>)}
            </select>
          )}
          {ask.question && (
            <input aria-label={tr("Dopisek do polecenia", "Note to add to the prompt")} placeholder={ask.tasks?.length ? tr("Albo napisz, co zrobić", "Or write what to do") : undefined} value={answer}
              onKeyDown={(event) => event.key === "Enter" && !busy && ready && start()} onChange={(event) => setAnswer(event.target.value)} />
          )}
          <ErrorLine text={error} />
        </div>
        <div className="buttons">
          <button type="button" className="primary" disabled={busy || !ready} onClick={() => start()}>{tr("Uruchom: ", "Run: ")}{model}</button>
          {ask.question && <button type="button" disabled={busy} onClick={asWritten}>{tr("Wykonaj tak, jak napisałem", "Do it as I wrote it")}</button>}
        </div>
      </div>
    </div>
  );
}

const stepWord = (n: number) => (n === 1 ? tr("krok", "step") : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? tr("kroki", "steps") : tr("kroków", "steps"));
const marks = { error: "✕", denied: "⊘" } as const;
const kindIcon: Record<Step["kind"], IconName> = { read: "file", edit: "edit", run: "work", search: "search", other: "plugin" };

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
    running: tr("Osobna kontrola sprawdza, czy praca spełnia całe polecenie.", "A separate check is making sure the work meets the whole request."), passed: tr("Osobna kontrola nie znalazła braków.", "The separate check found no gaps."),
    gaps: tr("Są braki, więc praca nie jest gotowa:", "There are gaps, so the work is not finished:"), error: tr("Kontrola się nie odbyła. Nie wiadomo, czy praca jest kompletna.", "The check did not take place. It is not known whether the work is complete."),
  }[review.state];
  return (
    <>
      {review.gaps.length > 0
        ? <Notice tone={review.state === "gaps" ? "bad" : "wait"} title={text} items={review.gaps} />
        : <p className="status" data-tone={reviewTones[review.state]} role="status">{text}</p>}
      {review.owner.length > 0 && <Notice tone="wait" title={tr("Tylko Ty możesz to sprawdzić:", "Only you can check this:")} items={review.owner} />}
    </>
  );
}

function TranscriptBlock({ block, live }: { block: Block; live: boolean }) {
  if (block.kind === "say") {
    const { message } = block;
    if (message.kind === "user" && message.text.startsWith(taskReportMark)) {
      // First line: the titles. Second: a note for Claude. Last: what Claude is to do with the reports.
      const [titles = "", , ...reports] = message.text.slice(taskReportMark.length).split("\n");
      const order = reports.pop() ?? "";
      return <li><Notice tone="good" title={tr("Wynik zleconego zadania: ", "Result of a started task: ") + titles.trim()} items={[]}><RichText text={reports.join("\n").replaceAll("\n \n", "\n\n")} /><details><summary>{tr("Co Claude ma z tym zrobić", "What should Claude do about it")}</summary><p>{order}</p></details></Notice></li>;
    }
    if (message.kind === "user" && message.text.startsWith(reviewMark)) {
      const { lead, items, order } = returnParts(message.text.slice(reviewMark.length));
      return <li><Notice tone="wait" title={lead} items={items}>{order && <details><summary>{tr("Co Claude ma z tym zrobić", "What should Claude do about it")}</summary><p>{order}</p></details>}</Notice></li>;
    }
    const owner = message.kind === "user" ? ownerParts(message.text) : null;
    if (owner) {
      return (
        <>
          <li className="say"><RichText text={owner.matter} /></li>
          <li className="say mine"><p className="prose">{owner.answer ?? tr("Wyjaśnij", "Explain")}</p></li>
          <li><details><summary>{tr("Co Claude ma z tym zrobić", "What should Claude do about it")}</summary><p className="prose">{owner.order}</p></details></li>
        </>
      );
    }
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
          <Icon name={kindIcon[last.kind]} />
          <span className="steps-last" title={last.title}>{last.title}</span>
          {failed > 0 && <span className="steps-failed">{failed}{tr(" z błędem", " failed")}</span>}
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
        <summary><Icon name={kindIcon[step.kind]} />{(step.status === "error" || step.status === "denied") && <span className="mark" aria-hidden="true">{marks[step.status]}</span>}<span className="what" title={step.title}>{step.title}</span></summary>
        {step.detail && <pre><code>{step.detail}</code></pre>}
        {step.output && <pre className="output"><code>{step.output}</code></pre>}
      </details>
    </li>
  );
}
