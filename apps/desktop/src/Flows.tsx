import { type Flow, type FlowFiles, type FlowLane, type Project, resolveStages, type RunSummary, type WorkflowConfig } from "@command-center/contracts";
import { Fragment, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { call } from "./api.ts";
import { Canvas } from "./Canvas.tsx";
import { flowId, flowPrompt, flowRuns, flowRunTitle, linkText, placeFlow } from "./flow.ts";
import { Icon, type IconName } from "./Icons.tsx";
import { repositoryOf } from "./Projects.tsx";
import { formatTime, modelText, projectLabel, runLabel } from "./texts.ts";
import { ErrorLine, Field, IconButton, useAction } from "./ui.tsx";

const laneText: Record<FlowLane, string> = { screen: "Ekrany", frontend: "Aplikacja (FE)", backend: "Serwer (BE)", external: "Baza i usługi zewnętrzne" };
const laneIcon: Record<FlowLane, IconName> = { screen: "details", frontend: "work", backend: "jobs", external: "plugin" };
/** Nothing is happening with it now, so another one may be started. */
const over = (run: RunSummary) => ["completed", "failed", "cancelled", "interrupted"].includes(run.status);
const unhandled = (step: Flow["steps"][number]) => step.risks.filter((r) => r.handled === null).length;

/** How data moves inside the owner's applications, as Claude read it from the code (ADR-083). */
export function Flows({ visible, runs, onOpenRun }: { visible: boolean; runs: RunSummary[] | null; onOpenRun: (id: string) => void }) {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [config, setConfig] = useState<WorkflowConfig | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [files, setFiles] = useState<{ project: string; list: FlowFiles } | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null); // a step's id, or "" for a new flow
  const panel = useRef<HTMLElement>(null);
  const reading = useAction();
  const sending = useAction();

  const project = projects?.find((p) => p.name === name) ?? projects?.[0] ?? null;
  const writing = useMemo(() => (project ? flowRuns(runs ?? [], project) : new Map<string, RunSummary>()), [runs, project]);
  const progress = [...writing.values()].map((r) => `${r.id}:${r.status}`).join();
  useEffect(() => {
    if (!visible) return;
    void reading.run(async () => {
      setProjects((await call("projects.list", {})).filter((p) => p.repos.length > 0));
      setConfig((await call("workflow.get", {})).config);
    });
  }, [visible]);
  useEffect(() => {
    if (!visible || !project) return;
    let current = true; // an answer about the project chosen before must not replace this one's
    void reading.run(async () => {
      const list = await call("projects.flows", { name: project.name });
      if (current) setFiles({ project: project.name, list });
    });
    return () => { current = false; };
  }, [visible, project?.name, progress]);
  useEffect(() => { if (open !== null) panel.current?.focus(); }, [open]);

  if (!projects) return reading.error ? <ErrorLine text={reading.error} /> : <p className="empty-state">Czytam projekty…</p>;
  if (!project) return <p className="empty-state">Żaden projekt nie ma jeszcze kodu.</p>;
  const list = files?.project === project.name ? files.list : null;
  const file = list?.flows.find((f) => f.id === picked) ?? list?.flows[0] ?? null;
  const flow = file?.flow ?? null;
  const step = flow?.steps.find((s) => s.id === open) ?? null;
  const model = resolveStages(config ?? { common: {}, projects: {} }, project.name).stages.model.default;
  const cost = `Claude przeczyta kod i zużyje limit. Model: ${modelText[model].name}.`;

  const generate = (title: string, id: string, update: boolean) => void sending.run(async () => {
    const created = await call("runs.submit", {
      repositoryId: await repositoryOf(project), project: project.name, model, prompt: flowPrompt(title, `${list!.folder}/${id}.json`, update),
      plan: { title: flowRunTitle(title), summary: "", steps: [], plugins: [] },
    });
    setOpen(null);
    onOpenRun(created.id);
  });
  const close = () => {
    const from = open;
    setOpen(null);
    document.getElementById(from ? `fl-${from}` : "fl-new")?.focus();
  };
  // The title must lead back to this file, or its run would look like the run of another flow.
  const titleOf = (f: FlowFiles["flows"][number]) => (f.flow && flowId(f.flow.title) === f.id ? f.flow.title : f.id);
  const run = file && writing.get(flowId(file.id));
  // A flow whose first run has not written anything yet has no file to be listed under.
  const unwritten = [...writing].filter(([id, r]) => list && !list.flows.some((f) => flowId(f.id) === id) && r.status !== "cancelled").map(([, r]) => r);
  const form = (
    <NewFlow key={project.name} cost={cost} busy={sending.busy || !list} taken={(id) => list?.flows.some((f) => flowId(f.id) === id) || (writing.has(id) && !over(writing.get(id)!)) || false} onCreate={(title) => generate(title, flowId(title), false)} />
  );

  return (
    <div className="wf fl">
      <div className="wf-bar">
        <label>Projekt
          <select value={project.name} onChange={(event) => { setName(event.target.value); setPicked(null); setOpen(null); }}>
            {projects.map((p) => <option key={p.name} value={p.name}>{projectLabel(p.name)}</option>)}
          </select>
        </label>
        {file && (
          <label>Przepływ
            <select value={file.id} onChange={(event) => { setPicked(event.target.value); setOpen(null); }}>
              {list!.flows.map((f) => <option key={f.id} value={f.id}>{f.flow?.title ?? `${f.id} (nieczytelny)`}</option>)}
            </select>
          </label>
        )}
        {file && <button type="button" title={cost} disabled={sending.busy || (run != null && !over(run))} onClick={() => generate(titleOf(file), file.id, true)}>Zaktualizuj z kodu</button>}
        {file && <button type="button" id="fl-new" aria-pressed={open === ""} onClick={() => setOpen("")}>Nowy przepływ</button>}
      </div>
      <div className="fl-about">
        {flow && <p>{flow.summary}</p>}
        {file && <Freshness file={file} />}
        {run && run.status !== "completed" && run.status !== "cancelled" && (run.finishedAt ?? Infinity) > file.savedAt && <RunLine run={run} onOpen={onOpenRun} />}
        {unwritten.map((r) => <RunLine key={r.id} run={r} onOpen={onOpenRun} />)}
        <ErrorLine text={sending.error ?? reading.error} />
      </div>
      <div className="wf-body">
        {flow ? <FlowCanvas key={`${project.name}/${file!.id}`} flow={flow} changed={file!.changed ?? []} selected={step?.id ?? null} panelOpen={step !== null || open === ""} onSelect={setOpen} />
          : file ? <p className="empty-state">Tego pliku nie da się pokazać. „Zaktualizuj z kodu” zapisze go od nowa.</p>
          : list ? <div className="empty-state"><strong>Ten projekt nie ma jeszcze przepływów</strong>{form}</div>
          : !reading.error && <p className="empty-state">Czytam przepływy…</p>}
        <aside className="wf-panel" ref={panel} tabIndex={-1} hidden={!file || (step === null && open !== "")} aria-label={step ? step.name : "Nowy przepływ"} onKeyDown={(event) => { if (event.key === "Escape") close(); }}>
          <header><h2>{step ? step.name : "Nowy przepływ"}</h2><IconButton icon="close" label="Zamknij panel" onClick={close} /></header>
          {step && <StepDetails flow={flow!} step={step} changed={file!.changed ?? []} onSelect={setOpen} />}
          {file && <div hidden={step !== null}>{form}</div>}
        </aside>
      </div>
    </div>
  );
}

function NewFlow({ cost, busy, taken, onCreate }: { cost: string; busy: boolean; taken: (id: string) => boolean; onCreate: (title: string) => void }) {
  const [title, setTitle] = useState("");
  const id = flowId(title);
  const exists = id !== "" && taken(id);
  return (
    <form className="stack" onSubmit={(event) => { event.preventDefault(); onCreate(title.trim()); }}>
      <Field label="Co opisać" hint={exists ? "Taki przepływ już jest albo właśnie powstaje." : "Jedna rzecz, którą robi użytkownik, na przykład „Logowanie”."}>
        <input required maxLength={80} value={title} onChange={(event) => setTitle(event.target.value)} />
      </Field>
      <p className="hint">{cost}</p>
      <div className="buttons"><button type="submit" disabled={busy || id === "" || exists}>Wygeneruj</button></div>
    </form>
  );
}

function Freshness({ file: { savedAt, flow, problem, changed } }: { file: FlowFiles["flows"][number] }) {
  if (!flow) return <p className="hint" data-tone="bad">Plik z {formatTime(savedAt)} jest nieczytelny: {problem}</p>;
  const open = flow.steps.reduce((sum, s) => sum + unhandled(s), 0);
  return (
    <p className="hint">
      Zapisany {formatTime(savedAt)}.{" "}
      {changed === null ? <span data-tone="wait">Nie da się sprawdzić, czy kod się od tego czasu zmienił.</span>
        : changed.length === 0 ? "Opisane pliki się od tego czasu nie zmieniły."
        : <span data-tone="wait" title={changed.join("\n")}>Opisane pliki, które się zmieniły albo których nie ma: {changed.length}. Warto zaktualizować.</span>}{" "}
      {open > 0 && <span data-tone="bad">Problemy, których kod nie obsługuje: {open}.</span>}
    </p>
  );
}

const RunLine = ({ run, onOpen }: { run: RunSummary; onOpen: (id: string) => void }) => (
  <p className="hint">{run.title}: {run.status === "completed" ? "praca się skończyła, ale nie zapisała przepływu" : runLabel(run).toLowerCase()}. <button type="button" className="link" onClick={() => onOpen(run.id)}>Otwórz pracę</button></p>
);

function FlowCanvas({ flow, changed, selected, panelOpen, onSelect }: { flow: Flow; changed: string[]; selected: string | null; panelOpen: boolean; onSelect: (id: string) => void }) {
  const { width, height, tileWidth, lanes, steps, lines } = useMemo(() => placeFlow(flow), [flow]);
  const on = (link: { from: string; to: string }) => (link.from === selected || link.to === selected ? "" : undefined);
  const hint = (link: Flow["links"][number]) => (link.when ? `${link.when}: ${link.data}` : link.data);
  return (
    <Canvas size={{ width, height }} selected={selected && `fl-${selected}`} panelOpen={panelOpen} legend={lanes.map(({ lane }) => <span key={lane} data-lane={lane} style={{ color: "var(--lane)" }}>{laneText[lane]}</span>)}>
      {lanes.map(({ lane, y, height }) => <div key={lane} className="fl-lane" data-lane={lane} style={{ top: y, height }}><span>{laneText[lane]}</span></div>)}
      <svg width={width} height={height} aria-hidden="true">
        <defs><marker id="fl-tip" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path className="wf-tip" d="M0 0L8 4L0 8z" /></marker></defs>
        {lines.map((line, i) => <path key={i} className="wf-edge" d={line.d} data-on={on(line)} markerStart={line.start ? "url(#fl-tip)" : undefined} markerEnd={line.end ? "url(#fl-tip)" : undefined} />)}
      </svg>
      {lines.map(({ text }, i) => text && <span key={i} className="fl-link" data-on={on(text.link)} title={hint(text.link)} style={{ left: text.x, top: text.y }}>{linkText(text.link)}</span>)}
      {steps.map(({ step, x, y, height, calls }) => {
        const open = unhandled(step);
        const stale = step.functions.some((f) => changed.includes(`${f.repo}/${f.file}`));
        return (
          <Fragment key={step.id}>
            <button id={`fl-${step.id}`} type="button" className="fl-step" data-lane={step.lane} title={step.name} aria-pressed={selected === step.id} style={{ left: x, top: y, width: tileWidth, height }} onClick={() => onSelect(step.id)}>
              <Icon name={laneIcon[step.lane]} />
              <span>
                <span className="wf-name">{step.name}</span>
                {open > 0 && <span className="wf-note" data-tone="bad">bez obsługi: {open}</span>}
                {stale && <span className="wf-note" data-tone="wait">kod się zmienił</span>}
              </span>
            </button>
            <div className="fl-under" style={{ left: x + 34, top: y + height, width: tileWidth - 34 }}>
              {calls.map(({ link, down }, i) => <p key={i} data-on={on(link)} title={hint(link)}>{down ? "↓" : "↑"} {linkText(link)}</p>)}
            </div>
          </Fragment>
        );
      })}
    </Canvas>
  );
}

function StepDetails({ flow, step, changed, onSelect }: { flow: Flow; step: Flow["steps"][number]; changed: string[]; onSelect: (id: string) => void }) {
  const nameOf = (id: string) => flow.steps.find((s) => s.id === id)!.name;
  const passed = (title: string, links: Flow["links"], end: "from" | "to") => links.length > 0 && (
    <Section title={title}>
      {links.map((link, i) => <li key={i}><p>{link.data}</p><p className="hint">{link.when && `gdy ${link.when}, `}{end === "from" ? "z kroku" : "do kroku"} <button type="button" className="link" onClick={() => onSelect(link[end])}>{nameOf(link[end])}</button></p></li>)}
    </Section>
  );
  return (
    <>
      <p className="hint">{laneText[step.lane]}</p>
      <p>{step.what}</p>
      {step.risks.length > 0 && (
        <Section title="Co może się zepsuć">
          {step.risks.map((risk, i) => (
            <li key={i}><p><strong>{risk.problem}</strong></p><p>Użytkownik widzi: {risk.effect}</p><p className="hint" data-tone={risk.handled === null ? "bad" : undefined}>{risk.handled === null ? "Kod tego nie obsługuje." : `Zabezpieczenie: ${risk.handled}`}</p></li>
          ))}
        </Section>
      )}
      {passed("Dostaje", flow.links.filter((l) => l.to === step.id), "from")}
      {passed("Przekazuje", flow.links.filter((l) => l.from === step.id), "to")}
      {step.functions.length > 0 && (
        <Section title="Funkcje w kodzie">
          {step.functions.map((f, i) => (
            <li key={i}><p><code>{f.name}</code></p><p>{f.does}</p><p className="hint">{f.repo}/{f.file}</p>{changed.includes(`${f.repo}/${f.file}`) && <p className="hint" data-tone="wait">Ten plik się zmienił albo go nie ma.</p>}</li>
          ))}
        </Section>
      )}
    </>
  );
}

const Section = ({ title, children }: { title: string; children: ReactNode }) => <><h3>{title}</h3><ul className="fl-list">{children}</ul></>;
