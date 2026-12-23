import {
  claudeModels, type ConnectorInfo, defaultStages, type Project, type Repository, resolveStages, type RunSummary, type StageId, stageIds, type Trial, type WorkflowConfig, type WorkflowStages, type WorkflowState,
} from "@command-center/contracts";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { call } from "./api.ts";
import { Flows } from "./Flows.tsx";
import { Icon } from "./Icons.tsx";
import { formatTime, modelText, projectLabel } from "./texts.ts";
import { ConfirmButton, ErrorLine, Field, IconButton, useAction } from "./ui.tsx";
import { type NodeId, nodes, type NodeView, WorkflowCanvas } from "./WorkflowCanvas.tsx";

const stageText: Record<StageId, { text: string; off: string }> = {
  recognize: { text: "Sprawdza, czy polecenie wskazuje zadanie z planu. Numer zadania rozpoznaje reguła, resztę czyta Haiku. Gdy polecenie wskazuje tylko plan („następne zadanie”), zadanie wybiera pracujący Claude. W trwającej rozmowie Haiku pyta, czy zacząć nową sesję, gdy zmieniasz temat. Gdy Haiku nie odpowie w 10 sekund, decydują same reguły.", off: "Polecenie idzie do Claude’a tak, jak je napiszesz." },
  model: { text: "Model zaznaczony na starcie w nowym zadaniu. Zawsze możesz wybrać inny.", off: `Zaznaczony jest ${modelText[defaultStages.model.default].name}.` },
  instructions: { text: "Stały tekst dołączany do każdej pracy. Nie usuwaj z niego linii „Commit:” i „Niesprawdzone:”, bo aplikacja je odczytuje.", off: "Claude dostaje tylko informację o katalogach projektu." },
  plugins: { text: "Dołącza to, czego nazwa pada w poleceniu, a Haiku dobiera resztę. Czyta każdą Twoją wiadomość, więc w trakcie pracy może coś dołożyć, ale niczego nie zabiera.", off: "Żaden plugin ani łącznik nie jest dołączany." },
  title: { text: "Nazwa pracy, gdy zadanie z planu jest znane. Dla własnych poleceń tytuł układa Haiku.", off: "Tytułem jest początek polecenia." },
  check: { text: "Osobny Claude porównuje wynik z poleceniem i odsyła braki do poprawy. Potem przechodzą testy. Dopiero wtedy praca scala się sama.", off: "Nic nie scala się samo, a przycisk scalania działa bez testów." },
};
const triable = ["recognize", "plugins", "title"] as const;
const isTriable = (stage: StageId): stage is (typeof triable)[number] => (triable as readonly string[]).includes(stage);

/** Steps of the canvas that have nothing to set. */
const stepText: Record<Exclude<NodeId, StageId>, string> = {
  order: "Tu wszystko się zaczyna: wpisujesz polecenie w zakładce Praca albo zlecasz zadanie z planu.",
  choose: "Gdy polecenie nie podaje numeru, a Haiku uzna, że chodzi o jedno konkretne zadanie z planu, praca czeka na Twoje potwierdzenie. Przy „kontynuuj” i „następne zadanie” nie ma pytania: Claude sam wybiera z planu.",
  claude: "Claude pracuje na osobnej kopii projektu. Dostaje to, co jest podpięte pod spodem: model, instrukcje, pluginy i łączniki.",
  merge: "Zmiany trafiają do Twojej gałęzi. Samo scalanie włączasz przy nowym zadaniu, polem „Scal po zakończeniu”.",
  waiting: "Są braki albo testy nie przeszły, więc nic się nie scala samo. W zakładce Praca możesz zlecić poprawkę albo scalić mimo to.",
};
const isStage = (id: string): id is StageId => (stageIds as readonly string[]).includes(id);
type Open = NodeId | "history" | null;

/** The course of Claude's work, and the flows inside the owner's applications. */
export function Workflow({ visible, runs, onOpenRun }: { visible: boolean; runs: RunSummary[] | null; onOpenRun: (id: string) => void }) {
  const [view, setView] = useState<"runs" | "apps">("runs");
  return (
    <div className="wf-views">
      <div className="switch" role="radiogroup" aria-label="Co pokazać">
        <button type="button" role="radio" aria-checked={view === "runs"} onClick={() => setView("runs")}>Praca Claude</button>
        <button type="button" role="radio" aria-checked={view === "apps"} onClick={() => setView("apps")}>Aplikacje</button>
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
  const [autoMerge, setAutoMerge] = useState(false);
  const [scope, setScope] = useState<string | null>(null);
  const [open, setOpen] = useState<Open>(null);
  const [unsaved, setUnsaved] = useState<Partial<Record<StageId, boolean>>>({});
  const panel = useRef<HTMLElement>(null);
  const { busy, error, run } = useAction();
  const load = async () => setState(await call("workflow.get", {}));
  useEffect(() => {
    if (!visible) return;
    void run(load);
    void call("projects.list", {}).then(setProjects, () => {});
    void call("repositories.list", {}).then((list) => setRepositories(list.filter((r) => r.disconnectedAt === null && r.name !== "Bez projektu")), () => {});
    void call("settings.get", {}).then((s) => setAutoMerge(s.autoMerge), () => {});
  }, [visible]);
  useEffect(() => { if (open) panel.current?.focus(); }, [open]);
  if (!state) return <ErrorLine text={error} />;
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
    if (unsaved[id]) views[id] = { ...views[id], note: "niezapisane zmiany", tone: "wait" };
    else if (broken.includes(id)) views[id] = { ...views[id], note: "nieczytelne ustawienia", tone: "bad" };
    else if (own[id]) views[id] = { ...views[id], changed: true };
  }
  return (
    <div className="wf">
      <div className="wf-bar">
        <label>Ustawienia dla
          <select value={scope ?? ""} onChange={(event) => setScope(event.target.value || null)}>
            <option value="">Wszystkie projekty</option>
            {names.map((name) => <option key={name} value={name}>{projectLabel(name)}{config.projects[name] ? " (ma własne)" : ""}</option>)}
          </select>
        </label>
        <span className="hint">Kliknij krok, żeby go zmienić.</span>
        <button type="button" id="wf-history" aria-pressed={open === "history"} onClick={() => setOpen("history")}>Historia zmian</button>
      </div>
      <div className="wf-body">
        <WorkflowCanvas views={views} selected={open === "history" ? null : open} panelOpen={open !== null} onSelect={setOpen} />
        <aside className="wf-panel" ref={panel} tabIndex={-1} hidden={open === null} aria-label={open === null ? undefined : open === "history" ? "Historia zmian" : nodes[open].name} onKeyDown={(event) => { if (event.key === "Escape") close(); }}>
          <header>
            {open !== null && open !== "history" && <span className="wf-mark" data-by={nodes[open].by}><Icon name={nodes[open].icon} /></span>}
            <h2>{open === "history" ? "Historia zmian" : open && nodes[open].name}</h2>
            <IconButton icon="close" label="Zamknij panel" onClick={close} />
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
              <p className="hint">Przywrócenie dodaje nową wersję, więc niczego nie tracisz.</p>
              <ul className="versions">
                {state.versions.map((v) => (
                  <li key={v.version}>
                    <span>{v.note}<br /><span className="hint">{formatTime(v.savedAt)}</span></span>
                    {v.version === version ? <span className="hint">obecna</span> : <ConfirmButton label="Przywróć" confirm="Na pewno?" disabled={busy} onConfirm={() => restore(v.version)} />}
                  </li>
                ))}
                <li><span>Ustawienia, z którymi przyszła aplikacja</span>{version === 0 ? <span className="hint">obecna</span> : <ConfirmButton label="Przywróć" confirm="Na pewno?" disabled={busy} onConfirm={() => restore(0)} />}</li>
              </ul>
            </>
          )}
          <ErrorLine text={error} />
        </aside>
      </div>
    </div>
  );
}

/** What each step does with the current settings, in a few words. */
function describe(stages: WorkflowStages, autoMerge: boolean): Record<NodeId, NodeView> {
  const { recognize, model, instructions, plugins, title, check } = stages;
  const own = Object.keys(check.commands).length;
  return {
    order: { note: "wpisujesz, co zrobić" },
    recognize: { note: recognize.smart ? "reguła, potem Haiku" : "same reguły", off: !recognize.enabled },
    choose: { note: "gdy Haiku zgaduje", off: !recognize.enabled || !recognize.smart },
    title: { note: title.format.replaceAll("{id}", "UI-70").replaceAll("{title}", "…"), off: !title.enabled || !recognize.enabled },
    claude: { note: "na kopii projektu" },
    model: { note: modelText[(model.enabled ? model : defaultStages.model).default].name },
    instructions: { note: instructions.text === defaultStages.instructions.text ? "standardowe" : "Twoje", off: !instructions.enabled },
    plugins: { note: plugins.smart ? "dobiera Haiku" : "gdy podasz nazwę", off: !plugins.enabled },
    check: { note: `${check.review ? "kontrola i " : ""}${own > 0 ? "Twoje polecenia" : "testy z repozytorium"}`, off: !check.enabled },
    merge: { note: autoMerge && check.enabled ? "samo" : "po Twoim kliknięciu" },
    waiting: { note: "poprawiasz albo scalasz", off: !check.enabled },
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
    `${name}: trafione ${accepted} z ${total}${total >= 20 && accepted < total * 0.8 ? " (za mało, warto wyłączyć)" : ""}`;
  if (counts.task.total === 0) return <p className="hint">Haiku nie ma jeszcze ocenionych propozycji.</p>;
  return <p className="hint">Propozycje Haiku. {line("Zadanie z planu", counts.task)}.</p>;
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
  const origin = broken ? "Zapisanych ustawień nie da się odczytać, więc działają domyślne." : changed ? (scope === null ? "Zmienione przez Ciebie." : "Własne ustawienia tego projektu.") : scope !== null && config.common[id] ? "Takie same jak dla wszystkich projektów." : "Ustawienia domyślne.";
  return (
    <>
      <p>{text}</p>
      <p className="hint">{origin} Zapisana zmiana działa od razu, a w trwającej pracy od następnego polecenia.</p>
      <form className="stack" onSubmit={(event) => { event.preventDefault(); save(settings); }}>
        <div className="buttons"><label className="wf-switch"><input type="checkbox" role="switch" checked={draft.enabled} onChange={(event) => change({ enabled: event.target.checked })} />Krok włączony</label></div>
        {!draft.enabled ? <p className="hint">{off}</p> : <StageFields draft={draft} change={change} scope={scope} repositories={repositories} shown={shown} />}
        <div className="buttons">
          <button type="submit" disabled={busy || !dirty}>Zapisz</button>
          {isTriable(id) && <button type="button" disabled={busy} onClick={() => void run(async () => setTrials(await call("workflow.try", { project: scope, stage: id, settings })))}>Wypróbuj</button>}
          {(changed || broken) && <ConfirmButton label={scope === null ? "Przywróć domyślne" : "Przywróć wspólne"} confirm="Na pewno?" disabled={busy} onConfirm={() => save(null)} />}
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
        <Smart draft={draft} change={change} label="Haiku czyta polecenie" off="Działają same reguły z listy poniżej." />
        <p className="hint">Listy poniżej działają, gdy Haiku jest wyłączony albo nie odpowie. „Wypróbuj” sprawdza tylko je.</p>
        {list("continueWords", "Słowa, po których Claude wybiera z planu", "Liczy się tylko początek krótkiego polecenia, na przykład „kontynuuj”.")}
        {list("nextPhrases", "Zwroty, po których Claude wybiera z planu", "Wystarczą początki słów: „kolejn zada” znajdzie też „kolejne zadanie”.")}
        {list("taskWords", "Słowa przed numerem zadania", "Na przykład „wykonaj UI-70”.")}
        {count("vagueWords", "Najdłuższe krótkie polecenie (słowa)", "Dłuższe polecenie czyta Haiku.", 20)}
        {count("maxOffered", "Ile zadań na liście przy potwierdzaniu", "Najwyżej 30.", 30)}
      </>
    );
  }
  if ("connectors" in draft) {
    return (
      <>
        <Smart draft={draft} change={change} label="Haiku dobiera pluginy i łączniki" off="Plugin albo łącznik trafia do pracy tylko wtedy, gdy podasz jego nazwę." />
        <Connectors chosen={draft.connectors} shown={shown} onChange={(connectors) => change({ connectors })} />
      </>
    );
  }
  if ("default" in draft) {
    return (
      <Field label="Model na start" hint={modelText[draft.default].hint}>
        <select value={draft.default} onChange={(event) => change({ default: event.target.value })}>{claudeModels.map((m) => <option key={m} value={m}>{modelText[m].name}</option>)}</select>
      </Field>
    );
  }
  if ("text" in draft) return <Field label="Tekst" hint={`${draft.text.length} znaków. Każda praca zużywa je z limitu.`}><textarea rows={12} required spellCheck={false} value={draft.text} onChange={(event) => change({ text: event.target.value })} /></Field>;
  if ("format" in draft) return <Field label="Wzór" hint="{id} to numer zadania, {title} to jego nazwa."><input required maxLength={100} spellCheck={false} value={draft.format} onChange={(event) => change({ format: event.target.value })} /></Field>;
  if ("commands" in draft) {
    const review = (
      <>
        <div className="buttons"><label className="wf-switch"><input type="checkbox" role="switch" checked={draft.review} onChange={(event) => change({ review: event.target.checked })} />Osobny Claude sprawdza kompletność</label></div>
        <p className="hint">{draft.review ? "Szuka niespełnionych wymagań i tego samego błędu w innych miejscach. Zużywa limit Claude po każdej pracy, która coś zmieniła." : "O tym, że praca jest gotowa, decyduje sam wykonawca."}</p>
      </>
    );
    if (scope !== null) return <>{review}<p className="hint">Polecenia ustawiasz osobno dla każdego repozytorium, w widoku „Wszystkie projekty”.</p></>;
    return (
      <>
        {review}
        <p className="hint">Polecenie w wierszu, najwyżej pięć. Puste pole: skrypt check albo test z repozytorium. Uruchamiane w kopii pracy, z Twoimi uprawnieniami.</p>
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
      <legend>Łączniki, których praca może użyć</legend>
      {!list && !error && <p className="hint">Pytam Claude Code o łączniki…</p>}
      {list?.length === 0 && <p className="hint">Konto Claude nie ma łączników. Dodasz je w aplikacji Claude.</p>}
      {[...(list ?? []), ...gone].map((c) => (
        <label key={c.name}>
          <input type="checkbox" checked={chosen.includes(c.name)} disabled={!c.connected && !chosen.includes(c.name)}
            onChange={(event) => onChange(event.target.checked ? [...chosen, c.name] : chosen.filter((name) => name !== c.name))} />
          <span>{c.name}<br /><span className="hint">{c.connected ? `narzędzia: ${c.tools}, w tym tylko do odczytu: ${c.readOnly}` : list ? "niepołączony, zaloguj się w aplikacji Claude" : "wybrany"}</span></span>
        </label>
      ))}
      <p className="hint">Odczyt idzie bez pytania, a w trybie ostrożnym za zgodą. Każda zmiana zawsze czeka na Twoją zgodę. Łącznik z cudzymi treściami, na przykład Gmail, może podsunąć Claude’owi czyjeś polecenia.</p>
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
      <ul>{list.map((word) => <li key={word}>{word}<button type="button" aria-label={`Usuń „${word}”`} title="Usuń" onClick={() => onChange(list.filter((w) => w !== word))}><Icon name="close" /></button></li>)}</ul>
      <input value={text} maxLength={60} spellCheck={false} aria-label={`Dodaj: ${label}`} placeholder="Dopisz i naciśnij Enter" onChange={(event) => setText(event.target.value)} onBlur={add}
        onKeyDown={(event) => { if ((event.key === "Enter" || event.key === ",") && !event.nativeEvent.isComposing) { event.preventDefault(); add(); } }} />
      <p className="hint">{hint}</p>
    </fieldset>
  );
}

function Trials({ trials }: { trials: Trial[] }) {
  const different = trials.filter((t) => t.now !== t.tried);
  const same = trials.filter((t) => t.now === t.tried);
  if (trials.length === 0) return <p className="hint">Nie ma jeszcze poleceń, na których można to sprawdzić.</p>;
  const row = (t: Trial, i: number) => (
    <li key={i}><span className="order" title={t.order}>{t.order.split("\n")[0]}</span><span className="hint">{t.now === t.tried ? t.now : <>{t.now} → <strong>{t.tried}</strong></>}</span></li>
  );
  return (
    <div className="trials" role="status">
      <p>{different.length === 0 ? `Żadne z ${trials.length} ostatnich poleceń nie poszłoby inaczej.` : `Inaczej poszłoby ${different.length} z ${trials.length} ostatnich poleceń.`} <span className="hint">Sprawdzone na dzisiejszym planie, bez uruchamiania Claude’a.</span></p>
      {different.length > 0 && <ul>{different.map(row)}</ul>}
      {same.length > 0 && <details><summary>Bez zmian: {same.length}</summary><ul>{same.map(row)}</ul></details>}
    </div>
  );
}
