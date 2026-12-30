import { locale, maxParallelRuns, tr } from "@command-center/contracts";
import { ApprovalCount, approvalCounts, type Pending } from "./Approvals.tsx";
import { Attention, KindChip, useAttention } from "./Attention.tsx";
import { TodayPlan } from "./Calendar.tsx";
import type { Project, RunSummary } from "@command-center/contracts";
import { useEffect, useState } from "react";
import { call } from "./api.ts";
import { ToCheckList } from "./ToCheck.tsx";
import { ClaudeStatusLine, type ClaudeStatusHandle, LimitPanel } from "./ClaudeStatus.tsx";
import type { Live } from "./data.ts";
import { runDuration, useNow } from "./metrics.ts";
import { formatClock, formatDuration, modelText, runLabel, runTone, projectLabel } from "./texts.ts";
import { ErrorLine, RunStages, Screen, Section } from "./ui.tsx";

const dateFormat = new Intl.DateTimeFormat(locale(), { weekday: "long", day: "numeric", month: "long" });

/** The home screen: the one thing to do or know now in front, the rest of the day on glass below. */
export function Dashboard({ visible, live, claude, onOpenRun, onOpenWork, onNewRun, onOpenPlan, onOpenProject, installed, pending }: {
  visible: boolean;
  live: Live;
  claude: ClaudeStatusHandle;
  onOpenRun: (id: string) => void;
  onOpenWork: () => void;
  onNewRun: () => void;
  onOpenPlan: () => void;
  onOpenProject: (name: string) => void;
  /** Runs from /Applications, so a new version waits for the owner's look. */
  installed: boolean;
  pending: Pending;
}) {
  const [projects, setProjects] = useState<Project[]>([]);
  useEffect(() => { if (visible) void call("projects.list", {}).then(setProjects, () => {}); }, [visible]);
  const now = useNow();
  const { runs } = live;
  const queued = runs?.filter((r) => r.status === "queued").length ?? 0;
  const working = runs?.filter((r) => r.status === "awaiting_approval" || r.status === "running" || r.status === "starting") ?? [];
  const current = working.find((r) => r.status === "awaiting_approval") ?? working[0];
  const needs = useAttention({ visible, runs: runs ?? [], projects, claude, now,
    onOpen: (target) => (target.kind === "run" ? onOpenRun(target.id) : target.kind === "project" ? onOpenProject(target.name) : onOpenPlan()) });
  // What only the owner can do comes first; then Claude's work; then an invitation to start some.
  const lead = needs.items.find((i) => i.tone !== "info");
  const leadRun = lead ? runs?.find((r) => lead.target.kind === "run" && r.id === lead.target.id) : current;
  const others = working.filter((r) => r !== leadRun);
  const answers = leadRun ? approvalCounts(pending.approvals).get(leadRun.id) : undefined;
  const queue = queued > 0 ? tr(`W kolejce czeka: ${queued}`, `Waiting in the queue: ${queued}`) : tr("Kolejka jest pusta", "The queue is empty");

  return (
    <Screen mood={lead ? "wait" : current ? "live" : "calm"} scene={<MistyRidges />}>
      <header className="screen-head"><h1>{tr("Dziś", "Today")}</h1><p className="date">{dateFormat.format(now)}</p></header>
      <ErrorLine text={live.error} />
      <ErrorLine text={needs.error} />
      {/* Only when something needs attention: the status bar already says that all is well. */}
      {claude.status && (claude.status.provider.status !== "connected" || claude.status.queue.pausedUntil !== null) && <ClaudeStatusLine status={claude.status} />}

      <div className="hero">
        <div className="lead" role="region" aria-label={tr("Teraz", "Now")}>
          {lead ? <div className="lead-kind"><KindChip item={lead} />{answers !== undefined && <ApprovalCount count={answers} />}<span>{lead.detail}</span></div>
            : current && <div className="lead-kind"><span className="chip" data-tone={runTone(current)}>{runLabel(current)}</span></div>}
          <p className="headline" title={lead?.title ?? current?.title}>{lead?.title ?? current?.title ?? tr("Claude nie pracuje", "Claude is idle")}</p>
          {leadRun ? <><RunFacts run={leadRun} now={now} /><RunStages run={leadRun} /></> : !lead && <div className="facts"><span>{queue}</span></div>}
          <div className="buttons">
            {lead ? <button type="button" className="primary" disabled={needs.busy && lead.target.kind === "reminder"} onClick={() => needs.act(lead.target)}>{lead.action}</button>
              : current ? <button type="button" className="primary" onClick={() => onOpenRun(current.id)}>{tr("Otwórz pracę", "Open task")}</button>
                : <button type="button" className="primary" onClick={onNewRun}>{tr("Zleć pracę", "Give Claude a task")}</button>}
          </div>
        </div>
        {/* Claude's state never leaves the picture: what works beside the thing in front stands next to it. */}
        {others.length > 0 && (
          <section className="lift" aria-label={tr("Claude teraz", "Claude now")}>
            <div className="lead-kind">
              <span className="slots" role="img" aria-label={tr(`Zajęte miejsca: ${working.length} z ${maxParallelRuns}`, `Places taken: ${working.length} of ${maxParallelRuns}`)}>
                {Array.from({ length: maxParallelRuns }, (_, at) => <i key={at} data-tone={working[at] && (runTone(working[at]) ?? "info")} />)}
              </span>
              {queued > 0 && <span>{queue}</span>}
            </div>
            {others.map((run) => (
              <div key={run.id} className="beside">
                <button type="button" className="link" title={`${run.title} · ${runLabel(run)}`} onClick={() => onOpenRun(run.id)}>{run.title}</button>
                <RunStages run={run} />
              </div>
            ))}
          </section>
        )}
        {lead && !current && (
          <section className="lift" aria-label={tr("Claude teraz", "Claude now")}>
            <h2>{tr("Claude nie pracuje", "Claude is idle")}</h2>
            <div className="facts"><span>{queue}</span></div>
            <button type="button" onClick={onNewRun}>{tr("Zleć pracę", "Give Claude a task")}</button>
          </section>
        )}
      </div>

      <div className="split">
        <div>
          <Attention needs={needs} lead={lead} />
          <ToCheckList runs={runs ?? []} projects={projects} installed={installed} onOpenRun={onOpenRun} />
          <Section title={tr("Prace Claude", "Claude's tasks")} action={<button type="button" onClick={onOpenWork}>{tr("Wszystkie", "All")}</button>}>
            {runs?.length === 0 && <p className="empty">{tr("Jeszcze nic nie zlecono Claude. Zacznij od nowego zadania.", "Nothing has been handed to Claude yet. Start with a new task.")}</p>}
            {runs && runs.length > 0 && (
              <table className="tbl">
                <thead>
                  <tr><th>{tr("Praca", "Task")}</th><th>{tr("Stan", "Status")}</th><th className="num">{tr("Czas", "Time")}</th></tr>
                </thead>
                <tbody>
                  {runs.slice(0, 6).map((r) => <RunRow key={r.id} run={r} now={now} onOpen={onOpenRun} />)}
                </tbody>
              </table>
            )}
          </Section>
        </div>
        <div>
          <Section title={tr("Plan dnia", "Plan for the day")} className="lift" action={<button type="button" onClick={onOpenPlan}>{tr("Otwórz Plan", "Open Plan")}</button>}>
            <TodayPlan visible={visible} />
          </Section>
          <LimitPanel status={claude.status} refresh={() => void claude.refresh()} busy={claude.busy} error={claude.error} />
        </div>
      </div>
    </Screen>
  );
}

function RunFacts({ run, now }: { run: RunSummary; now: number }) {
  const duration = runDuration(run, now);
  return <div className="facts"><span>{projectLabel(run.repositoryName)}</span><span>{modelText[run.model].name}</span>{duration !== null && <span>{formatDuration(duration)}</span>}</div>;
}

/** From the farthest ridge to the nearest: each one darker and sharper, with fog lying in between. */
const ridges = [
  { top: "M-100 372 C400 372 860 330 1080 262 S1400 196 1700 214", light: 0.5, blur: "url(#ridge-far)" },
  { top: "M-100 398 C480 398 900 366 1130 308 S1450 236 1700 262", light: 0.42, blur: "url(#ridge-mid)" },
  { top: "M-100 424 C540 424 960 398 1200 344 S1500 304 1700 296", light: 0.36, blur: "url(#ridge-near)" },
  { top: "M-100 450 C600 450 1040 434 1270 386 S1540 356 1700 352", light: 0.26, blur: undefined },
];

/** Ridges in the mist, lit from behind by the mood of the screen. */
function MistyRidges() {
  return (
    <>
      <defs>
        <radialGradient id="ridge-sky" cx="1290" cy="236" r="470" gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="currentColor" stopOpacity="0.5" /><stop offset="0.4" stopColor="currentColor" stopOpacity="0.16" /><stop offset="1" stopColor="currentColor" stopOpacity="0" /></radialGradient>
        {ridges.map(({ light }, i) => <linearGradient key={i} id={`ridge-${i}`} x1="0" y1={200 + i * 44} x2="0" y2={400 + i * 30} gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="currentColor" stopOpacity={light} /><stop offset="1" stopColor="currentColor" stopOpacity="0.02" /></linearGradient>)}
        {[["far", 7], ["mid", 3], ["near", 1.2]].map(([name, by]) => <filter key={name} id={`ridge-${name}`}><feGaussianBlur stdDeviation={by} /></filter>)}
      </defs>
      <rect width="1600" height="480" fill="url(#ridge-sky)" />
      {ridges.map(({ top, blur }, i) => (
        <g key={i} filter={blur}>
          <path d={`${top} V560 H-100 Z`} fill="#0a1230" fillOpacity="0.7" />
          <path d={`${top} V560 H-100 Z`} fill={`url(#ridge-${i})`} />
        </g>
      ))}
    </>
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
