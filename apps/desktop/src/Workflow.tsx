import {
  claudeModels, type ConnectorInfo, defaultStages, type Project, type Repository, resolveStages, type RunSummary, type StageId, stageIds, type Trial, type WorkflowConfig, type WorkflowStages, type WorkflowState, tr,
} from "@command-center/contracts";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { call } from "./api.ts";
import { Flows } from "./Flows.tsx";
import { Icon } from "./Icons.tsx";
import { formatTime, modelText, projectLabel } from "./texts.ts";
import { ConfirmButton, ErrorLine, Field, IconButton, useAction } from "./ui.tsx";
import { courseLead } from "./workflow-lead.ts";
import { type NodeId, nodes, type NodeView, WorkflowCanvas } from "./WorkflowCanvas.tsx";
import { WorkflowScreen } from "./WorkflowScreen.tsx";

const stageText: Record<StageId, { text: string; off: string }> = {
  recognize: { text: tr("Sprawdza, czy polecenie wskazuje zadanie z planu. Numer zadania rozpoznaje reguła, resztę czyta Haiku. Gdy polecenie wskazuje tylko plan („następne zadanie”), zadanie wybiera pracujący Claude. W trwającej rozmowie Haiku pyta, czy zacząć nową sesję, gdy zmieniasz temat. Gdy Haiku nie odpowie w 10 sekund, decydują same reguły.", "Checks whether the prompt points to a task from the plan. A rule recognises the task number, Haiku reads the rest. When the prompt only points to the plan (“next task”), the working Claude picks the task. In a running conversation Haiku asks whether to start a new session when you change the topic. If Haiku does not answer within 10 seconds, the rules alone decide."), off: tr("Polecenie idzie do Claude’a tak, jak je napiszesz.", "The prompt goes to Claude exactly as you write it.") },
  model: { text: tr("Model zaznaczony na starcie w nowym zadaniu. Zawsze możesz wybrać inny.", "The model selected at the start of a new task. You can always choose another one."), off: tr(`Zaznaczony jest ${modelText[defaultStages.model.default].name}.`, `${modelText[defaultStages.model.default].name} is selected.`) },
  instructions: { text: tr("Stały tekst dołączany do każdej pracy. Nie usuwaj z niego linii „Commit:” i „Niesprawdzone:”, bo aplikacja je odczytuje.", "Fixed text added to every task. Do not remove the “Commit:” and “Niesprawdzone:” lines from it, because the app reads them."), off: tr("Claude dostaje tylko informację o katalogach projektu.", "Claude only gets information about the project folders.") },
  plugins: { text: tr("Dołącza to, czego nazwa pada w poleceniu, a Haiku dobiera resztę. Czyta każdą Twoją wiadomość, więc w trakcie pracy może coś dołożyć, ale niczego nie zabiera.", "Adds what you name in the prompt, and Haiku picks the rest. It reads each of your messages, so it can add something during the work, but it never takes anything away."), off: tr("Żaden plugin ani łącznik nie jest dołączany.", "No plugin or connector is added.") },
  title: { text: tr("Nazwa pracy, gdy zadanie z planu jest znane. Dla własnych poleceń tytuł układa Haiku.", "The name of the task when the task from the plan is known. For your own prompts, Haiku writes the title."), off: tr("Tytułem jest początek polecenia.", "The title is the beginning of the prompt.") },
  check: { text: tr("Osobny Claude porównuje wynik z poleceniem i odsyła braki do poprawy. Potem przechodzą testy. Dopiero wtedy praca scala się sama.", "A separate Claude compares the result with the prompt and sends gaps back to be fixed. Then the tests run. Only then does the work merge by itself."), off: tr("Nic nie scala się samo, a przycisk scalania działa bez testów.", "Nothing merges by itself, and the merge button works without tests.") },
};
const triable = ["recognize", "plugins", "title"] as const;
const isTriable = (stage: StageId): stage is (typeof triable)[number] => (triable as readonly string[]).includes(stage);

/** Steps of the canvas that have nothing to set. */
const stepText: Record<Exclude<NodeId, StageId>, string> = {
  order: tr("Tu wszystko się zaczyna: wpisujesz polecenie w zakładce Praca albo zlecasz zadanie z planu.", "Everything starts here: you type a prompt on the Work screen or hand over a task from the plan."),
  choose: tr("Gdy polecenie nie podaje numeru, a Haiku uzna, że chodzi o jedno konkretne zadanie z planu, praca czeka na Twoje potwierdzenie. Przy „kontynuuj” i „następne zadanie” nie ma pytania: Claude sam wybiera z planu.", "When the prompt has no number and Haiku decides it is about one specific task from the plan, the work waits for your confirmation. With “continue” and “next task” there is no question: Claude picks from the plan itself."),
  claude: tr("Claude pracuje na osobnej kopii projektu. Dostaje to, co jest podpięte pod spodem: model, instrukcje, pluginy i łączniki.", "Claude works on a separate copy of the project. It gets what is attached below: the model, instructions, plugins and connectors."),
  merge: tr("Zmiany trafiają do Twojej gałęzi. Samo scalanie włączasz przy nowym zadaniu, polem „Scalaj prace po zakończeniu”.", "The changes go to your branch. You turn on automatic merging when creating a task, with “Merge work when it finishes”."),
  waiting: tr("Są braki albo testy nie przeszły, więc nic się nie scala samo. W zakładce Praca możesz zlecić poprawkę albo scalić mimo to.", "There are gaps or the tests did not pass, so nothing merges by itself. On the Work screen you can ask for a fix or merge anyway."),
};
const isStage = (id: string): id is StageId => (stageIds as readonly string[]).includes(id);
type Open = NodeId | "history" | null;

/** The course of Claude's work, and the flows inside the owner's applications. */
export function Workflow({ visible, runs, onOpenRun }: { visible: boolean; runs: RunSummary[] | null; onOpenRun: (id: string) => void }) {
  const [view, setView] = useState<"runs" | "apps">("runs");
  return (
    <div className="wf-views">
      <div className="switch" role="radiogroup" aria-label={tr("Co pokazać", "What to show")}>
        <button type="button" role="radio" aria-checked={view === "runs"} onClick={() => setView("runs")}>{tr("Praca Claude", "Claude's work")}</button>
        <button type="button" role="radio" aria-checked={view === "apps"} onClick={() => setView("apps")}>{tr("Aplikacje", "Apps")}</button>
      </div>
      {/* Both stay mounted, so unsaved changes survive a look at the other one. */}
      <div hidden={view !== "runs"}><RunFlow visible={visible && view === "runs"} /></div>
      <div hidden={view !== "apps"}><Flows visible={visible && view === "apps"} runs={runs} onOpenRun={onOpenRun} /></div>
    </div>
  );
}

/** Every stage a run goes through, drawn as a flow and editable without rebuilding the app (ADR-077). */
function RunFlow({ visible }: { visible: boolean }) {
  const [state, setState] = useState<WorkflowState | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [repositories, setRepositories] = useState<Repository[]>([]);
  const [autoMerge, setAutoMerge] = useState<boolean | null>(null); // null: not read
  const [scope, setScope] = useState<string | null>(null);
  const [open, setOpen] = useState<Open>(null);
  const [unsaved, setUnsaved] = useState<Partial<Record<StageId, boolean>>>({});
  const panel = useRef<HTMLElement>(null);
  const { busy, error, run } = useAction();
  const load = async () => setState(await call("workflow.get", {}));
  useEffect(() => {
    if (!visible) return;
    void run(() => Promise.all([
      load(),
      call("projects.list", {}).then(setProjects),
      call("repositories.list", {}).then((list) => setRepositories(list.filter((r) => r.disconnectedAt === null && r.name !== "Bez projektu"))),
      call("settings.get", {}).then((s) => setAutoMerge(s.autoMerge)),
    ]));
  }, [visible]);
  useEffect(() => { if (open) panel.current?.focus(); }, [open]);
  if (!state) {
    return (
      <WorkflowScreen id="course" mood="calm" bar={null}
        lead={<><h1 className="headline">{error ? tr("Nie udało się odczytać ustawień", "The settings could not be read") : tr("Czytam ustawienia…", "Loading settings…")}</h1><ErrorLine text={error} /></>} />
    );
  }
  const { config, version } = state;
  const names = [...new Set([...projects.filter((p) => p.repos.length > 0).map((p) => p.name), ...Object.keys(config.projects)])];
  const { stages, broken } = resolveStages(config, scope);
  const own = (scope === null ? config.common : config.projects[scope]) ?? {};
  const restore = (to: number) => void run(async () => setState(await call("workflow.restore", { version: to, basedOn: version })));
  const close = () => {
    const from = open;
    setOpen(null);
    if (from) document.getElementById(from === "history" ? "wf-history" : `wf-${from}`)?.focus();
  };
  const views = describe(stages, autoMerge);
  for (const id of stageIds) {
    if (unsaved[id]) views[id] = { ...views[id], note: tr("niezapisane zmiany", "unsaved changes"), tone: "wait" };
    else if (broken.includes(id)) views[id] = { ...views[id], note: tr("nieczytelne", "unreadable"), tone: "bad" };
    else if (own[id]) views[id] = { ...views[id], changed: true };
  }
  const draft = stageIds.find((id) => unsaved[id]);
  const lead = courseLead({ unsaved: stageIds.filter((id) => unsaved[id]).map((id) => nodes[id].name), broken: broken.map((id) => nodes[id].name), checked: stages.check.enabled, autoMerge });
  return (
    <WorkflowScreen id="course" mood={draft ? "wait" : "calm"}
      bar={(
        <>
          <label>{tr("Ustawienia dla", "Settings for")}
            <select value={scope ?? ""} onChange={(event) => setScope(event.target.value || null)}>
              <option value="">{tr("Wszystkie projekty", "All projects")}</option>
              {names.map((name) => <option key={name} value={name}>{projectLabel(name)}{config.projects[name] ? tr(" (ma własne)", " (has its own)") : ""}</option>)}
            </select>
          </label>
          <button type="button" id="wf-history" aria-pressed={open === "history"} onClick={() => setOpen("history")}>{tr("Historia zmian", "Change history")}</button>
        </>
      )}
      lead={(
        <>
          <h1 className="headline" title={lead.title}>{lead.title}</h1>
          <div className="facts">
            {draft && open !== draft && <button type="button" className="primary" onClick={() => setOpen(draft)}>{tr("Wróć do zmian", "Back to changes")}</button>}
            <p>{lead.hint}</p>
          </div>
          {open === null && <ErrorLine text={error} />}
        </>
      )}>
      <WorkflowCanvas views={views} selected={open === "history" ? null : open} panelOpen={open !== null} onSelect={setOpen} />
      <aside className="wf-panel" ref={panel} tabIndex={-1} hidden={open === null} aria-label={open === null ? undefined : open === "history" ? tr("Historia zmian", "Change history") : nodes[open].name} onKeyDown={(event) => { if (event.key === "Escape") close(); }}>
        <header>
          {open !== null && open !== "history" && <span className="wf-mark" data-by={nodes[open].by}><Icon name={nodes[open].icon} /></span>}
          <h2>{open === "history" ? tr("Historia zmian", "Change history") : open && nodes[open].name}</h2>
          <IconButton icon="close" label={tr("Zamknij panel", "Close panel")} onClick={close} />
        </header>
        {open !== null && open !== "history" && !isStage(open) && <p>{stepText[open]}</p>}
        {/* All stay mounted, so a half-made change survives a look at another step. */}
        {stageIds.map((id) => (
          // Remounted only when its own saved settings change, so saving one stage keeps the drafts of the others.
          <div key={`${scope}/${id}/${JSON.stringify(stages[id])}`} hidden={open !== id}>
            {id === "recognize" && <Guesses counts={state.guesses} />}
            <StageForm id={id} scope={scope} saved={stages[id]} changed={own[id] !== undefined} broken={broken.includes(id)} version={version} repositories={repositories} config={config} shown={open === id}
              onSaved={setState} onReload={load} onUnsaved={(value) => setUnsaved((now) => ({ ...now, [id]: value }))} />
          </div>
        ))}
        {open === "history" && (
          <>
            <p className="hint">{tr("Przywrócenie dodaje nową wersję, więc niczego nie tracisz.", "Restoring adds a new version, so you lose nothing.")}</p>
            <ul className="versions">
              {state.versions.map((v) => (
                <li key={v.version}>
                  <span>{v.note}<br /><span className="hint">{formatTime(v.savedAt)}</span></span>
                  {v.version === version ? <span className="hint">{tr("obecna", "current")}</span> : <ConfirmButton label={tr("Przywróć", "Restore")} confirm={tr("Na pewno?", "Really restore?")} disabled={busy} onConfirm={() => restore(v.version)} />}
                </li>
              ))}
              <li><span>{tr("Ustawienia, z którymi przyszła aplikacja", "Settings the app came with")}</span>{version === 0 ? <span className="hint">{tr("obecna", "current")}</span> : <ConfirmButton label={tr("Przywróć", "Restore")} confirm={tr("Na pewno?", "Really restore?")} disabled={busy} onConfirm={() => restore(0)} />}</li>
            </ul>
          </>
        )}
        <ErrorLine text={error} />
      </aside>
    </WorkflowScreen>
  );
}

/** What each step does with the current settings, in a few words. */
function describe(stages: WorkflowStages, autoMerge: boolean | null): Record<NodeId, NodeView> {
  const { recognize, model, instructions, plugins, title, check } = stages;
  const own = Object.keys(check.commands).length;
  return {
    order: { note: tr("wpisujesz, co zrobić", "you type what to do") },
    recognize: { note: recognize.smart ? tr("reguła, potem Haiku", "a rule, then Haiku") : tr("same reguły", "rules only"), off: !recognize.enabled },
    choose: { note: tr("gdy Haiku zgaduje", "when Haiku is guessing"), off: !recognize.enabled || !recognize.smart },
    title: { note: title.format.replaceAll("{id}", "UI-70").replaceAll("{title}", "…"), off: !title.enabled || !recognize.enabled },
    claude: { note: tr("na kopii projektu", "on a copy of the project") },
    model: { note: modelText[(model.enabled ? model : defaultStages.model).default].name },
    instructions: { note: instructions.text === defaultStages.instructions.text ? tr("standardowe", "standard") : tr("Twoje", "yours"), off: !instructions.enabled },
    plugins: { note: plugins.smart ? tr("dobiera Haiku", "picked by Haiku") : tr("gdy podasz nazwę", "when you name it"), off: !plugins.enabled },
    check: { note: `${check.review ? tr("kontrola i ", "check and ") : ""}${own > 0 ? tr("Twoje polecenia", "your commands") : tr("testy z repozytorium", "the repository's tests")}`, off: !check.enabled },
    merge: { note: !check.enabled || autoMerge === false ? tr("po Twoim kliknięciu", "after you click") : autoMerge ? tr("samo", "by itself") : tr("nie wiem, czy samo", "not known if automatic") },
    waiting: { note: tr("poprawiasz albo scalasz", "you fix it or merge"), off: !check.enabled },
  };
}

type Settings = WorkflowStages[StageId];
/** Lists are edited as typed, one item a line; blank lines go only when the draft is used. */
const lines = (list: string[]) => list.map((line) => line.trim()).filter(Boolean);
function cleaned(settings: Settings): Settings {
  if ("commands" in settings) return { ...settings, commands: Object.fromEntries(Object.entries(settings.commands).map(([path, list]) => [path, lines(list)] as const).filter(([, list]) => list.length > 0)) };
  if ("taskWords" in settings) return { ...settings, taskWords: lines(settings.taskWords), continueWords: lines(settings.continueWords), nextPhrases: lines(settings.nextPhrases) };
  return settings;
}

/** Whether Haiku's proposals are worth keeping: at least 8 of 10 taken, judged after 20 (ADR-078). */
function Guesses({ counts }: { counts: WorkflowState["guesses"] }) {
  const line = (name: string, { accepted, total }: { accepted: number; total: number }) =>
    tr(`${name}: trafione ${accepted} z ${total}${total >= 20 && accepted < total * 0.8 ? " (za mało, warto wyłączyć)" : ""}`, `${name}: ${accepted} of ${total} correct${total >= 20 && accepted < total * 0.8 ? " (too few, consider turning it off)" : ""}`);
  if (counts.task.total === 0) return <p className="hint">{tr("Haiku nie ma jeszcze ocenionych propozycji.", "There are no rated Haiku suggestions yet.")}</p>;
  return <p className="hint">{tr("Propozycje Haiku. ", "Haiku suggestions. ")}{line(tr("Zadanie z planu", "Task from the plan"), counts.task)}.</p>;
}

function StageForm({ id, scope, saved, changed, broken, version, repositories, config, shown, onSaved, onReload, onUnsaved }: {
  id: StageId; scope: string | null; saved: Settings; changed: boolean; broken: boolean; version: number; repositories: Repository[]; config: WorkflowConfig; shown: boolean;
  onSaved: (state: WorkflowState) => void; onReload: () => Promise<void>; onUnsaved: (value: boolean) => void;
}) {
  const [draft, setDraft] = useState(saved);
  const [trials, setTrials] = useState<Trial[] | null>(null);
  const { busy, error, run } = useAction();
  const { text, off } = stageText[id];
  const settings = cleaned(draft);
  const dirty = JSON.stringify(settings) !== JSON.stringify(saved);
  useEffect(() => onUnsaved(dirty), [dirty]);
  const change = (part: object) => { setDraft({ ...draft, ...part } as Settings); setTrials(null); };
  const save = (next: Settings | null) => void run(async () => {
    try {
      onSaved(await call("workflow.save", { project: scope, stage: id, settings: next, basedOn: version }));
    } catch (e) {
      await onReload().catch(() => {}); // the next try is based on what is saved now
      throw e;
    }
  });
  const origin = broken ? tr("Zapisanych ustawień nie da się odczytać, więc działają domyślne.", "The saved settings can't be read, so the defaults are used.") : changed ? (scope === null ? tr("Zmienione przez Ciebie.", "Changed by you.") : tr("Własne ustawienia tego projektu.", "This project's own settings.")) : scope !== null && config.common[id] ? tr("Takie same jak dla wszystkich projektów.", "The same as for all projects.") : tr("Ustawienia domyślne.", "Default settings.");
  return (
    <>
      <p>{text}</p>
      <p className="hint">{origin}{tr(" Zapisana zmiana działa od razu, a w trwającej pracy od następnego polecenia.", " A saved change applies right away, and in running work from the next prompt.")}</p>
      <form className="stack" onSubmit={(event) => { event.preventDefault(); save(settings); }}>
        <div className="buttons"><label className="wf-switch"><input type="checkbox" role="switch" checked={draft.enabled} onChange={(event) => change({ enabled: event.target.checked })} />{tr("Krok włączony", "Step on")}</label></div>
        {!draft.enabled ? <p className="hint">{off}</p> : <StageFields draft={draft} change={change} scope={scope} repositories={repositories} shown={shown} />}
        <div className="buttons">
          <button type="submit" className="primary" disabled={busy || !dirty}>{tr("Zapisz", "Save")}</button>
          {isTriable(id) && <button type="button" disabled={busy} onClick={() => void run(async () => setTrials(await call("workflow.try", { project: scope, stage: id, settings })))}>{tr("Wypróbuj", "Try it")}</button>}
          {(changed || broken) && <ConfirmButton label={scope === null ? tr("Przywróć domyślne", "Restore defaults") : tr("Przywróć wspólne", "Restore shared")} confirm={tr("Na pewno?", "Really restore?")} disabled={busy} onConfirm={() => save(null)} />}
        </div>
      </form>
      {trials && <Trials trials={trials} />}
      <ErrorLine text={error} />
    </>
  );
}

function StageFields({ draft, change, scope, repositories, shown }: { draft: Settings; change: (part: object) => void; scope: string | null; repositories: Repository[]; shown: boolean }): ReactNode {
  if ("taskWords" in draft) {
    const list = (key: "taskWords" | "continueWords" | "nextPhrases", label: string, hint: string) => (
      <Chips label={label} hint={hint} list={draft[key]} onChange={(list) => change({ [key]: list })} />
    );
    const count = (key: "vagueWords" | "maxOffered", label: string, hint: string, max: number) => (
      <Field label={label} hint={hint}><input type="number" required min={1} max={max} value={Number.isNaN(draft[key]) ? "" : draft[key]} onChange={(event) => change({ [key]: event.target.valueAsNumber })} /></Field>
    );
    return (
      <>
        <Smart draft={draft} change={change} label={tr("Haiku czyta polecenie", "Haiku reads the prompt")} off={tr("Działają same reguły z listy poniżej.", "Only the rules from the list below are used.")} />
        <p className="hint">{tr("Listy poniżej działają, gdy Haiku jest wyłączony albo nie odpowie. „Wypróbuj” sprawdza tylko je.", "The lists below are used when Haiku is off or does not answer. “Try it” checks only them.")}</p>
        {list("continueWords", tr("Słowa, po których Claude wybiera z planu", "Words after which Claude picks from the plan"), tr("Liczy się tylko początek krótkiego polecenia, na przykład „kontynuuj”.", "Only the beginning of a short prompt counts, for example “kontynuuj” (continue)."))}
        {list("nextPhrases", tr("Zwroty, po których Claude wybiera z planu", "Phrases after which Claude picks from the plan"), tr("Wystarczą początki słów: „kolejn zada” znajdzie też „kolejne zadanie”.", "The beginnings of words are enough: “kolejn zada” also finds “kolejne zadanie” (next task)."))}
        {list("taskWords", tr("Słowa przed numerem zadania", "Words before a task number"), tr("Na przykład „wykonaj UI-70”.", "For example “wykonaj UI-70” (do UI-70)."))}
        {count("vagueWords", tr("Najdłuższe krótkie polecenie (słowa)", "Longest short prompt (words)"), tr("Dłuższe polecenie czyta Haiku.", "Longer prompts are read by Haiku."), 20)}
        {count("maxOffered", tr("Ile zadań na liście przy potwierdzaniu", "How many tasks to list when confirming"), tr("Najwyżej 30.", "30 at most."), 30)}
      </>
    );
  }
  if ("connectors" in draft) {
    return (
      <>
        <Smart draft={draft} change={change} label={tr("Haiku dobiera pluginy i łączniki", "Haiku picks plugins and connectors")} off={tr("Plugin albo łącznik trafia do pracy tylko wtedy, gdy podasz jego nazwę.", "A plugin or connector is added only when you name it.")} />
        <Connectors chosen={draft.connectors} shown={shown} onChange={(connectors) => change({ connectors })} />
      </>
    );
  }
  if ("default" in draft) {
    return (
      <Field label={tr("Model na start", "Starting model")} hint={modelText[draft.default].hint}>
        <select value={draft.default} onChange={(event) => change({ default: event.target.value })}>{claudeModels.map((m) => <option key={m} value={m}>{modelText[m].name}</option>)}</select>
      </Field>
    );
  }
  if ("text" in draft) return <Field label={tr("Tekst", "Text")} hint={tr(`${draft.text.length} znaków. Każda praca zużywa je z limitu.`, `${draft.text.length} characters. Every task uses them from the limit.`)}><textarea rows={12} required spellCheck={false} value={draft.text} onChange={(event) => change({ text: event.target.value })} /></Field>;
  if ("format" in draft) return <Field label={tr("Wzór", "Pattern")} hint={tr("{id} to numer zadania, {title} to jego nazwa.", "{id} is the task number, {title} is its name.")}><input required maxLength={100} spellCheck={false} value={draft.format} onChange={(event) => change({ format: event.target.value })} /></Field>;
  if ("commands" in draft) {
    const review = (
      <>
        <div className="buttons"><label className="wf-switch"><input type="checkbox" role="switch" checked={draft.review} onChange={(event) => change({ review: event.target.checked })} />{tr("Osobny Claude sprawdza kompletność", "A separate Claude checks completeness")}</label></div>
        <p className="hint">{draft.review ? tr("Szuka niespełnionych wymagań i tego samego błędu w innych miejscach. Zużywa limit Claude po każdej pracy, która coś zmieniła.", "Looks for unmet requirements and the same mistake in other places. Uses the Claude limit after every task that changed something.") : tr("O tym, że praca jest gotowa, decyduje sam wykonawca.", "The one doing the work decides alone whether it is finished.")}</p>
      </>
    );
    if (scope !== null) return <>{review}<p className="hint">{tr("Polecenia ustawiasz osobno dla każdego repozytorium, w widoku „Wszystkie projekty”.", "Commands are set separately for each repository, in the “All projects” view.")}</p></>;
    return (
      <>
        {review}
        <p className="hint">{tr("Polecenie w wierszu, najwyżej pięć. Puste pole: skrypt check albo test z repozytorium. Uruchamiane w kopii pracy, z Twoimi uprawnieniami.", "One command per line, five at most. Empty field: the repository's check or test script. Run in the working copy, with your permissions.")}</p>
        {repositories.map((r) => (
          <label key={r.id}>{projectLabel(r.name)}
            <textarea rows={2} spellCheck={false} value={(draft.commands[r.localPath!] ?? []).join("\n")} onChange={(event) => change({ commands: { ...draft.commands, [r.localPath!]: event.target.value.split("\n") } })} />
          </label>
        ))}
      </>
    );
  }
  return null;
}

function Smart({ draft, change, label, off }: { draft: { smart: boolean }; change: (part: object) => void; label: string; off: string }) {
  return (
    <>
      <div className="buttons"><label className="wf-switch"><input type="checkbox" role="switch" checked={draft.smart} onChange={(event) => change({ smart: event.target.checked })} />{label}</label></div>
      {!draft.smart && <p className="hint">{off}</p>}
    </>
  );
}

/** Which connectors of the Claude account runs may use. Asked for only when the step is open, as it starts Claude Code. */
function Connectors({ chosen, shown, onChange }: { chosen: string[]; shown: boolean; onChange: (names: string[]) => void }) {
  const [list, setList] = useState<ConnectorInfo[] | null>(null);
  const { error, run } = useAction();
  useEffect(() => { if (shown) void run(async () => setList(await call("workflow.connectors", {}))); }, [shown]);
  const gone = chosen.filter((name) => !list?.some((c) => c.name === name)).map((name) => ({ name, connected: false, tools: 0, readOnly: 0 }));
  return (
    <fieldset className="wf-connectors">
      <legend>{tr("Łączniki, których praca może użyć", "Connectors the work can use")}</legend>
      {!list && !error && <p className="hint">{tr("Pytam Claude Code o łączniki…", "Asking Claude Code for connectors…")}</p>}
      {list?.length === 0 && <p className="hint">{tr("Konto Claude nie ma łączników. Dodasz je w aplikacji Claude.", "The Claude account has no connectors. You can add them in the Claude app.")}</p>}
      {[...(list ?? []), ...gone].map((c) => (
        <label key={c.name}>
          <input type="checkbox" checked={chosen.includes(c.name)} disabled={!c.connected && !chosen.includes(c.name)}
            onChange={(event) => onChange(event.target.checked ? [...chosen, c.name] : chosen.filter((name) => name !== c.name))} />
          <span>{c.name}<br /><span className="hint">{c.connected ? tr(`narzędzia: ${c.tools}, w tym tylko do odczytu: ${c.readOnly}`, `tools: ${c.tools}, of which read-only: ${c.readOnly}`) : list ? tr("niepołączony, zaloguj się w aplikacji Claude", "not connected, sign in in the Claude app") : tr("wybrany", "selected")}</span></span>
        </label>
      ))}
      <p className="hint">{tr("Odczyt idzie bez pytania, a w trybie ostrożnym za zgodą. Każda zmiana zawsze czeka na Twoją zgodę. Łącznik z cudzymi treściami, na przykład Gmail, może podsunąć Claude’owi czyjeś polecenia.", "Reading happens without asking, and in cautious mode only with approval. Every change always waits for your approval. A connector with other people's content, for example Gmail, can slip someone else's instructions to Claude.")}</p>
      <ErrorLine text={error} />
    </fieldset>
  );
}

/** Words as removable chips; Enter, a comma or leaving the field adds what was typed. */
function Chips({ label, hint, list, onChange }: { label: string; hint: string; list: string[]; onChange: (list: string[]) => void }) {
  const [text, setText] = useState("");
  const add = () => {
    const fresh = [...new Set(lines(text.split(",")))].filter((word) => !list.includes(word));
    if (fresh.length > 0) onChange([...list, ...fresh]);
    setText("");
  };
  return (
    <fieldset className="wf-chips">
      <legend>{label}</legend>
      <ul>{list.map((word) => <li key={word}>{word}<button type="button" aria-label={tr(`Usuń „${word}”`, `Remove “${word}”`)} title={tr("Usuń", "Remove")} onClick={() => onChange(list.filter((w) => w !== word))}><Icon name="close" /></button></li>)}</ul>
      <input value={text} maxLength={60} spellCheck={false} aria-label={tr(`Dodaj: ${label}`, `Add: ${label}`)} placeholder={tr("Dopisz i naciśnij Enter", "Type and press Enter")} onChange={(event) => setText(event.target.value)} onBlur={add}
        onKeyDown={(event) => { if ((event.key === "Enter" || event.key === ",") && !event.nativeEvent.isComposing) { event.preventDefault(); add(); } }} />
      <p className="hint">{hint}</p>
    </fieldset>
  );
}

function Trials({ trials }: { trials: Trial[] }) {
  const different = trials.filter((t) => t.now !== t.tried);
  const same = trials.filter((t) => t.now === t.tried);
  if (trials.length === 0) return <p className="hint">{tr("Nie ma jeszcze poleceń, na których można to sprawdzić.", "There are no prompts to test this on yet.")}</p>;
  const row = (t: Trial, i: number) => (
    <li key={i}><span className="order" title={t.order}>{t.order.split("\n")[0]}</span><span className="hint">{t.now === t.tried ? t.now : <>{t.now} → <strong>{t.tried}</strong></>}</span></li>
  );
  return (
    <div className="trials" role="status">
      <p>{different.length === 0 ? tr(`Żadne z ${trials.length} ostatnich poleceń nie poszłoby inaczej.`, `None of the last ${trials.length} prompts would have gone differently.`) : tr(`Inaczej poszłoby ${different.length} z ${trials.length} ostatnich poleceń.`, `${different.length} of the last ${trials.length} prompts would have gone differently.`)} <span className="hint">{tr("Sprawdzone na dzisiejszym planie, bez uruchamiania Claude’a.", "Checked against today's plan, without running Claude.")}</span></p>
      {different.length > 0 && <ul>{different.map(row)}</ul>}
      {same.length > 0 && <details><summary>{tr("Bez zmian: ", "Unchanged: ")}{same.length}</summary><ul>{same.map(row)}</ul></details>}
    </div>
  );
}
