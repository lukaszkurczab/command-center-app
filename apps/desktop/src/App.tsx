import type { ApprovalMode, Backup, HostState, Project, Repository, RuntimeStatus } from "@command-center/contracts";
import { open } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useState } from "react";
import { call, getHostState, onHostState, onRuntimeNotification, restartRuntime } from "./api.ts";
import type { RpcResult } from "@command-center/contracts";
import { ApprovalNotes, useApprovals } from "./Approvals.tsx";
import { QuickAdd } from "./QuickAdd.tsx";
import { Learn } from "./Learn.tsx";
import { Resources } from "./Checks.tsx";
import { Workbench } from "./Claude.tsx";
import { TopMeters, useClaudeStatus } from "./ClaudeStatus.tsx";
import { useLive } from "./data.ts";
import { Icon, type IconName } from "./Icons.tsx";
import { AutomationsView, KnowledgeView, PlanView } from "./Areas.tsx";
import { type Draft, Projects } from "./Projects.tsx";
import { Workflow } from "./Workflow.tsx";
import { taskPrompt } from "./task-prompt.ts";
import { Palette, type PaletteItem } from "./Palette.tsx";
import { Dashboard } from "./Dashboard.tsx";
import { LocalModelSetting, useLocalModel } from "./Ollama.tsx";
import { backupKindText, failureText, formatSize, formatTime, hostStateText, processesText, recoveryText , projectLabel } from "./texts.ts";
import { ConfirmButton, ErrorLine, Section, useAction } from "./ui.tsx";

export function App() {
  const [host, setHost] = useState<HostState | null>(null);
  const [status, setStatus] = useState<RuntimeStatus | null>(null);

  useEffect(() => {
    // Subscribe first, then read the current state, so a change in between is not lost.
    const subscriptions = [onHostState(setHost), onRuntimeNotification({ "runtime.ready": setStatus, "runtime.statusChanged": setStatus })];
    void Promise.all(subscriptions).then(async () => {
      const state = await getHostState();
      setHost(state);
      if (state.state === "running") setStatus(await call("runtime.status", {}));
    });
    return () => subscriptions.forEach((s) => void s.then((unsubscribe) => unsubscribe()));
  }, []);

  if (!host) return null;
  const running = host.state === "running" && status?.pid === host.pid ? status : null;
  if (running?.state === "ready") {
    // A restarted runtime or a restored database means new data, so everything below is loaded again.
    return <Workspace key={`${running.instanceId}-${running.startedAt}`} host={host} status={running} />;
  }
  return (
    <div className="solo">
      <h1>Command Center</h1>
      <p className="status" role="status" data-tone={overviewTone(host, running)}>{running?.state === "recovery_required" ? "Baza wymaga naprawy" : hostStateText[host.state]}</p>
      <Alerts host={host} status={running} />
      {running?.state === "recovery_required" && <Recovery status={running} />}
    </div>
  );
}

type View = "home" | "work" | "projects" | "plan" | "learn" | "knowledge" | "workflow" | "automations" | "settings";
const views: { id: View; label: string; icon: IconName }[] = [
  { id: "home", label: "Dziś", icon: "today" },
  { id: "work", label: "Praca", icon: "work" },
  { id: "projects", label: "Projekty", icon: "projects" },
  { id: "plan", label: "Plan", icon: "plan" },
  { id: "learn", label: "Nauka", icon: "learn" },
  { id: "knowledge", label: "Wiedza", icon: "knowledge" },
  { id: "workflow", label: "Workflow", icon: "workflow" },
  { id: "automations", label: "Automatyzacje", icon: "automations" },
];
const viewLabel: Record<View, string> = { home: "Dziś", work: "Praca", projects: "Projekty", plan: "Plan", learn: "Nauka", knowledge: "Wiedza", workflow: "Workflow", automations: "Automatyzacje", settings: "Ustawienia" };

function Workspace({ host, status }: { host: HostState; status: RuntimeStatus }) {
  const [view, setView] = useState<View>("home");
  // Open tabs of the work screen: run ids, or "new" for the form. `selected` is the one in front.
  const [tabs, setTabs] = useState<string[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  // What the palette picked on another screen; a new object each time, so the same one can be picked again.
  const [note, setNote] = useState<{ path: string } | null>(null);
  const [project, setProject] = useState<{ name: string } | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  useEffect(() => { if (paletteOpen) void call("projects.list", {}).then(setProjects, () => {}); }, [paletteOpen]);
  // One probe and one set of lists for every screen.
  const claude = useClaudeStatus(true);
  const live = useLive(status.database?.lastSeq ?? 0);
  const [local] = useLocalModel();
  const pending = useApprovals();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // The runtime sends macOS notifications only while the window is not in front.
  useEffect(() => {
    const report = () => void call("app.setFocus", { focused: document.hasFocus() && !document.hidden }).catch(() => {});
    report();
    window.addEventListener("focus", report);
    window.addEventListener("blur", report);
    document.addEventListener("visibilitychange", report);
    return () => {
      window.removeEventListener("focus", report);
      window.removeEventListener("blur", report);
      document.removeEventListener("visibilitychange", report);
    };
  }, []);

  const menu = usePanel("menu");
  const list = usePanel("list");
  const details = usePanel("details");
  const meters = usePanel("meters");

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
      if (event.key.toLowerCase() === "a") {
        // Select all stays inside the field being written in; elsewhere it would highlight the whole interface.
        const field = event.target;
        if (field instanceof HTMLElement && field.isContentEditable) return;
        event.preventDefault();
        if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) field.select();
        return;
      }
      const panel = { b: menu, l: list, i: details }[event.key.toLowerCase() as "b" | "l" | "i"];
      if (!panel) return;
      event.preventDefault();
      panel.toggle();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menu.toggle, list.toggle, details.toggle]);

  const openTab = (id: string) => {
    setTabs((open) => (open.includes(id) ? open : [...open, id]));
    setSelected(id);
  };
  const closeTab = (id: string) => {
    const index = tabs.indexOf(id);
    const rest = tabs.filter((tab) => tab !== id);
    setTabs(rest);
    if (selected === id) setSelected(rest[Math.min(index, rest.length - 1)] ?? null);
  };
  /** Puts the tab `id` where the tab `over` is now. */
  const moveTab = (id: string, over: string) => setTabs((open) => {
    const to = open.indexOf(over);
    if (to < 0 || id === over || !open.includes(id)) return open;
    const rest = open.filter((tab) => tab !== id);
    return [...rest.slice(0, to), id, ...rest.slice(to)];
  });
  const openRun = (id: string) => { openTab(id); setView("work"); };
  const newRun = () => { openTab("new"); setView("work"); };
  const openProject = (name: string) => { setProject({ name }); setView("projects"); };
  const findNotes = async (query: string): Promise<PaletteItem[]> =>
    (await call("notes.search", { query, limit: 5 })).map((n) => ({ id: `note-${n.path}`, group: "Notatki", label: n.title, hint: n.vault, icon: "knowledge" as IconName, run: () => { setNote({ path: n.path }); setView("knowledge"); } }));
  const openTitle = live.runs?.find((r) => r.id === selected)?.title ?? live.jobs?.find((j) => j.id === selected)?.title ?? null;
  const items: PaletteItem[] = [
    ...views.map((v) => ({ id: `view-${v.id}`, group: "Widoki", label: v.label, icon: v.icon, run: () => setView(v.id) })),
    { id: "view-settings", group: "Widoki", label: "Ustawienia", icon: "settings" as IconName, run: () => setView("settings") },
    { id: "new-run", group: "Działania", label: "Nowe zadanie", icon: "work" as IconName, run: newRun },
    { id: "inbox", group: "Działania", label: "Dodaj do skrzynki (⌘⇧J)", icon: "plan" as IconName, run: () => setAdding(true) },
    { id: "refresh-limit", group: "Działania", label: "Odśwież limit Claude", icon: "today" as IconName, run: () => void claude.refresh() },
    ...projects.map((p) => ({ id: `project-${p.name}`, group: "Projekty", label: projectLabel(p.name), icon: "projects" as IconName, run: () => openProject(p.name) })),
    ...projects.flatMap((p) => [...(p.plan?.active ?? []), ...(p.plan?.next ?? [])].map((t) => ({
      id: `task-${p.name}-${t.id}`, group: "Zadania z planu", label: `${t.id} ${t.title}`, hint: `zleć, ${projectLabel(p.name)}`, icon: "work" as IconName,
      run: () => { setDraft({ prompt: taskPrompt(p, t), paths: p.repos.map((r) => r.path) }); newRun(); },
    }))),
    ...(live.runs ?? []).slice(0, 30).map((r) => ({ id: `run-${r.id}`, group: "Zadania", label: r.title, hint: projectLabel(r.repositoryName), run: () => openRun(r.id) })),
    ...(live.jobs ?? []).filter((j) => j.runId === null).slice(0, 15).map((j) => ({ id: `job-${j.id}`, group: "Zadania", label: j.title, hint: "Qwen", run: () => openRun(j.id) })),
  ];

  return (
    <div className="app" data-view={view} data-menu={menu.open ? undefined : "collapsed"} data-list={list.open ? undefined : "hidden"} data-details={details.open ? undefined : "hidden"}>
      <header className="topbar">
        <div className="top-left">
        <button type="button" className="toggle" aria-pressed={menu.open} aria-label="Menu (⌘B)" title="Menu (⌘B)" onClick={menu.toggle}><Icon name="menu" /></button>
        {view === "work" && <button type="button" className="toggle" aria-pressed={list.open} aria-label="Lista zadań (⌘L)" title="Lista zadań (⌘L)" onClick={list.toggle}><Icon name="list" /></button>}
        <div className="crumbs" title={`Command Center / ${viewLabel[view]}${view === "work" && openTitle ? ` / ${openTitle}` : ""}`}>
          <strong>Command Center</strong>
          <span className="sep">/</span>
          <span>{viewLabel[view]}</span>
          {view === "work" && openTitle && <><span className="sep">/</span><strong title={openTitle}>{openTitle}</strong></>}
        </div>
        </div>
        <button type="button" className="palette-trigger" onClick={() => setPaletteOpen(true)} aria-label="Otwórz paletę poleceń">
          <Icon name="search" /><span title="Szukaj, otwórz pracę lub wpisz polecenie">Szukaj, otwórz pracę lub wpisz polecenie</span><kbd>⌘K</kbd>
        </button>
        <div className="top-right">
          {meters.open && <TopMeters status={claude.status} />}
          <button type="button" className="toggle limits-toggle" aria-pressed={meters.open} title={meters.open ? "Ukryj limity" : "Pokaż limity"} onClick={meters.toggle}>Limit</button>
          {view === "work" && <button type="button" className="toggle" aria-pressed={details.open} aria-label="Panel szczegółów (⌘I)" title="Panel szczegółów (⌘I)" onClick={details.toggle}><Icon name="details" /></button>}
          <span className="light top-model" data-tone={local?.usable ? "local" : "bad"} title="Model lokalny">{local?.usable ? `${local.model}` : "model lokalny"}</span>
        </div>
      </header>
      <div className="body">
        <nav className="activity" aria-label="Widoki">
          {views.map((v) => (
            <button key={v.id} type="button" title={v.label} aria-label={v.label} aria-current={view === v.id ? "page" : undefined} onClick={() => setView(v.id)}>
              <Icon name={v.icon} />{v.label}
            </button>
          ))}
          <div className="spacer" />
          <button type="button" title="Ustawienia" aria-label="Ustawienia" aria-current={view === "settings" ? "page" : undefined} onClick={() => setView("settings")}>
            <Icon name="settings" />Ustawienia
          </button>
        </nav>
        <main className="stage">
          <div className="notices">
            <Alerts host={host} status={status} />
          </div>
          {/* Hidden instead of removed, so a half-written task survives a look at another screen. */}
          <div className="view" data-view="home" hidden={view !== "home"}>
            <Dashboard visible={view === "home"} live={live} claude={claude} local={local} onOpenRun={openRun} onOpenWork={() => setView("work")} onNewRun={newRun} onOpenPlan={() => setView("plan")} onOpenProject={openProject} />
          </div>
          <div className="view" data-view="work" hidden={view !== "work"}>
            <Workbench visible={view === "work"} pending={pending} live={live} claude={claude} tabs={tabs} selected={selected} onOpen={openTab} onClose={closeTab} onMove={moveTab} draft={draft} onDraftUsed={() => setDraft(null)} onNext={(next) => { setDraft(next); newRun(); }} />
          </div>
          <div className="view" data-view="projects" hidden={view !== "projects"}>
            <Projects visible={view === "projects"} pick={project} onDelegate={(next) => { setDraft(next); newRun(); }} />
          </div>
          <div className="view" data-view="plan" hidden={view !== "plan"}><PlanView visible={view === "plan"} onDelegate={(prompt) => { setDraft({ prompt, paths: [] }); newRun(); }} /></div>
          <div className="view" data-view="learn" hidden={view !== "learn"}>
            <Learn visible={view === "learn"} onReview={(prompt) => { setDraft({ prompt, paths: [] }); newRun(); }} />
          </div>
          <div className="view" data-view="knowledge" hidden={view !== "knowledge"}><KnowledgeView visible={view === "knowledge"} pick={note} /></div>
          <div className="view" data-view="workflow" hidden={view !== "workflow"}><Workflow visible={view === "workflow"} runs={live.runs} onOpenRun={openRun} /></div>
          <div className="view" data-view="automations" hidden={view !== "automations"}><AutomationsView visible={view === "automations"} onDelegate={(next) => { setDraft(next); newRun(); }} /></div>
          {view === "settings" && (
            <div className="view" data-view="settings">
              <div className="home">
              <header className="home-head"><div><h1>Ustawienia</h1><p className="date">Katalogi, zgody dla Claude, model lokalny i kopie zapasowe.</p></div></header>
              <div className="sections">
                <Directories lastSeq={status.database?.lastSeq ?? 0} />
                <Copies />
                <LocalModelSetting />
                <ApprovalModeSetting />
                <AllowRules />
                <ClaudePath />
                <Resources />
                <Backups lastBackupAt={status.lastBackupAt} />
              </div>
              </div>
            </div>
          )}
          {/* The agent holds the only slot while it waits, so every screen says which task asks. */}
          <ApprovalNotes pending={pending} runs={live.runs} shown={view === "work" ? selected : null} onOpen={openRun} />
        </main>
      </div>
      <footer className="statusbar">
        <span>v{status.version}</span>
        <span className="light" data-tone={claude.status?.provider.status === "connected" ? "good" : "wait"}>
          {claude.status?.provider.status === "connected" ? `Claude Code ${claude.status.provider.version ?? ""}` : "Claude Code"}
        </span>
        <span className="light" data-tone={overviewTone(host, status)}>{hostStateText[host.state]}</span>
        <span>kopia: {status.lastBackupAt ? formatTime(status.lastBackupAt) : "brak"}</span>
        <span className="right">⌘K paleta poleceń</span>
      </footer>
      <QuickAdd open={adding} onOpen={() => setAdding(true)} onClose={() => setAdding(false)} />
      {paletteOpen && <Palette items={items} find={findNotes} onClose={() => setPaletteOpen(false)} />}
    </div>
  );
}

/** Whether a part of the window is shown. The choice stays after a restart. */
function usePanel(name: string): { open: boolean; toggle: () => void } {
  const key = `panel.${name}`;
  const [open, setOpen] = useState(() => localStorage.getItem(key) !== "hidden");
  const toggle = useCallback(() => setOpen((current) => {
    localStorage.setItem(key, current ? "hidden" : "shown");
    return !current;
  }), [key]);
  return { open, toggle };
}

function overviewTone(host: HostState, status: RuntimeStatus | null) {
  const stuck = status?.consumers.some((c) => c.status === "stuck") ?? false;
  const recovery = status?.state === "recovery_required";
  return host.state === "failed" || recovery || stuck ? "bad" : host.state === "running" ? "good" : "wait";
}

/** Problems with the app itself. Nothing is drawn while all is well: the status bar already says so. */
function Alerts({ host, status }: { host: HostState; status: RuntimeStatus | null }) {
  const { busy, error, run } = useAction();
  const stuck = status?.consumers.filter((c) => c.status === "stuck") ?? [];
  const unclean = status?.previousShutdown === "unclean";
  if (host.state !== "failed" && !unclean && stuck.length === 0 && !error) return null;
  return (
    <section className="overview" aria-label="Stan aplikacji">
      <header>
        <h2>{host.state === "failed" ? hostStateText[host.state] : "Do uwagi"}</h2>
        {host.state === "failed" && (
          <button type="button" className="primary" disabled={busy} onClick={() => void run(restartRuntime)}>Uruchom ponownie</button>
        )}
      </header>
      {host.state === "failed" && (
        <>
          <p>{failureText(host)}</p>
          {host.message && <p className="hint"><code>{host.message}</code></p>}
        </>
      )}
      {unclean && status && (
        <p>
          Poprzednio aplikacja zamknęła się nieprawidłowo. Baza została sprawdzona
          {status.reapedProcesses > 0 && `, zatrzymano też pozostawione programy (${processesText(status.reapedProcesses)})`}.
        </p>
      )}
      {stuck.map((consumer) => (
        <p key={consumer.name} className="row">
          <span>Przetwarzanie zdarzeń „{consumer.name}” stanęło: <code>{consumer.lastError}</code></span>
          <button type="button" disabled={busy} onClick={() => void run(() => call("consumers.retry", { name: consumer.name }))}>Spróbuj ponownie</button>
        </p>
      ))}
      <ErrorLine text={error} />
    </section>
  );
}

function Copies() {
  const [result, setResult] = useState<RpcResult<"worktrees.cleanup"> | null>(null);
  const { busy, error, run } = useAction();
  return (
    <Section
      title="Kopie robocze"
      hint="Usuwa kopie zakończonych prac, w których nie ma niczego, czego nie masz już u siebie. Pliki ignorowane przez git w tych kopiach też znikają. Treść rozmów usuwa się sama po 90 dniach."
      action={<ConfirmButton label="Posprzątaj" confirm="Usunąć scalone kopie?" disabled={busy} onConfirm={() => void run(async () => setResult(await call("worktrees.cleanup", {})))} />}
    >
      <ErrorLine text={error} />
      {result && <p role="status">Usunięte kopie: {result.removed}. Zostawione: {result.kept.length}.</p>}
      <ul>{result?.kept.map((k, i) => <li key={i} className="row"><span>{k.title}</span><small>{k.reason}</small></li>)}</ul>
    </Section>
  );
}

function Directories({ lastSeq }: { lastSeq: number }) {
  const [repositories, setRepositories] = useState<Repository[] | null>(null);
  const { busy, error, run } = useAction();
  const load = useCallback(async () => setRepositories(await call("repositories.list", {})), []);
  useEffect(() => void run(load), [load, lastSeq]);

  const add = async () => {
    const path = await open({ directory: true, title: "Wybierz repozytorium" });
    if (!path) return;
    await call("repositories.connect", { path });
    await load();
  };
  return (
    <Section
      title="Katalogi robocze"
      hint="Claude będzie mógł pracować tylko w tych repozytoriach."
      action={<button type="button" disabled={busy} onClick={() => void run(add)}>Dodaj katalog…</button>}
    >
      <ErrorLine text={error} />
      {repositories?.length === 0 && <p className="empty">Nie ma jeszcze żadnego katalogu.</p>}
      <ul>
        {repositories?.map((repository) => (
          <li key={repository.id} className="row">
            <div>
              <strong>{repository.name}</strong>
              <code>{repository.localPath}</code>
            </div>
            <ConfirmButton
              label="Odłącz"
              confirm="Na pewno odłączyć?"
              disabled={busy}
              onConfirm={() => void run(async () => {
                await call("repositories.disconnect", { id: repository.id });
                await load();
              })}
            />
          </li>
        ))}
      </ul>
    </Section>
  );
}

const approvalChoices: { mode: ApprovalMode; name: string; text: string }[] = [
  {
    mode: "careful", name: "Ostrożny (domyślny)",
    text: "Bez pytania idą tylko proste odczyty i proste zmiany plików w kopii repozytorium. Pozostałe polecenia powłoki, sieć i odczyty poza kopią pytają.",
  },
  {
    mode: "trusted", name: "Zaufany",
    text: "Agent robi prawie wszystko sam: polecenia powłoki, odczyt plików na dysku i sieć. Pytam tylko o push i publikację, sudo, brew, ssh, polecenia gh, które coś zmieniają, usuwanie i zmiany poza kopią oraz odczyt miejsc z sekretami (.ssh, .aws, .env poza kopią). Zapis plików przez agenta nadal tylko w kopii. W obu trybach o to, co zleciłeś (ponowne CI), nie pytam drugi raz.",
  },
  {
    mode: "auto", name: "Auto (filtr Claude)",
    text: "Polecenia, które nie są oczywiście bezpieczne, ocenia filtr Claude Code zamiast Ciebie: puszcza albo blokuje. Obejmuje też zadania z logiem z CI. Pytam tylko o push i publikację, sudo, wymuszony push, rm -rf na katalogu domowym i podobne, sekrety i konfigurację agenta. Usuwanie poza kopią też ocenia filtr. Każda ocena to dodatkowe zapytanie, więc limit może schodzić szybciej.",
  },
];

function ApprovalModeSetting() {
  const [mode, setMode] = useState<ApprovalMode | null>(null);
  const { busy, error, run } = useAction();
  useEffect(() => void run(async () => setMode((await call("settings.get", {})).approvalMode)), []);
  return (
    <Section title="Zgody agenta" hint="Dotyczy prac Claude uruchamianych w tej aplikacji. Zmiana działa od następnej pracy.">
      <form className="stack" onSubmit={(event) => event.preventDefault()}>
        {approvalChoices.map((choice) => (
          <label key={choice.mode} className="choice">
            <input
              type="radio" name="approval-mode" checked={mode === choice.mode} disabled={busy || mode === null}
              onChange={() => void run(async () => setMode((await call("settings.update", { approvalMode: choice.mode })).approvalMode))}
            />
            <span><strong>{choice.name}</strong><span className="hint">{choice.text}</span></span>
          </label>
        ))}
        {mode === "trusted" && (
          <p className="hint">Polecenia powłoki działają z Twoimi uprawnieniami. Kopia repozytorium chroni Twoje pliki projektu, ale nie chroni reszty dysku przed błędnym poleceniem, którego lista powyżej nie zatrzyma.</p>
        )}
      </form>
      <ErrorLine text={error} />
    </Section>
  );
}

function AllowRules() {
  const [rules, setRules] = useState<RpcResult<"settings.get">["allowRules"] | null>(null);
  const { busy, error, run } = useAction();
  useEffect(() => void run(async () => setRules((await call("settings.get", {})).allowRules)), []);
  return (
    <Section title="Dozwolone zawsze" hint="O to agent już nie pyta, we wszystkich projektach.">
      <ErrorLine text={error} />
      {rules?.length === 0 && <p className="empty">Nic jeszcze nie dodałeś.</p>}
      <ul>
        {rules?.map((rule) => (
          <li key={rule.key} className="row">
            <span>{rule.label}</span>
            <button type="button" disabled={busy} onClick={() => void run(async () => setRules((await call("settings.update", { allowRules: rules.filter((r) => r.key !== rule.key) })).allowRules))}>Usuń</button>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function ClaudePath() {
  const [saved, setSaved] = useState<string | null>(null);
  const [value, setValue] = useState("");
  const { busy, error, run } = useAction();
  const apply = (path: string | null) => {
    setSaved(path);
    setValue(path ?? "");
  };
  useEffect(() => void run(async () => apply((await call("settings.get", {})).claudePath)), []);

  const save = async () => apply((await call("settings.update", { claudePath: value.trim() || null })).claudePath);
  const detect = async () => {
    const [found] = (await call("settings.detectClaude", {})).candidates;
    if (found) setValue(found);
  };
  return (
    <Section title="Claude Code" hint="Ścieżka do zainstalowanego programu claude. Aplikacja go nie zmienia ani nie loguje.">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void run(save);
        }}
      >
        <input
          type="text" aria-label="Ścieżka do programu claude" placeholder="/Users/…/.local/bin/claude" spellCheck={false}
          value={value} onChange={(event) => setValue(event.target.value)}
        />
        <button type="button" disabled={busy} onClick={() => void run(detect)}>Wykryj</button>
        <button type="submit" className="primary" disabled={busy || value.trim() === (saved ?? "")}>Zapisz</button>
      </form>
      <ErrorLine text={error} />
    </Section>
  );
}

function Backups({ lastBackupAt }: { lastBackupAt: number | null }) {
  const { busy, error, run } = useAction();
  return (
    <Section
      title="Kopie zapasowe"
      hint="Aplikacja robi kopię raz dziennie. Zachowuje 7 dziennych i 4 tygodniowe, a ręcznych nie usuwa."
      action={<button type="button" disabled={busy} onClick={() => void run(() => call("backups.create", {}))}>Zrób kopię teraz</button>}
    >
      <ErrorLine text={error} />
      <BackupList reloadKey={lastBackupAt} />
    </Section>
  );
}

function Recovery({ status }: { status: RuntimeStatus }) {
  const { busy, error, run } = useAction();
  if (!status.recovery) return null;
  return (
    <Section title="Naprawa bazy danych">
      <p>{recoveryText[status.recovery.reason]} Wybierz kopię, od której aplikacja ma zacząć. Obecny plik zostanie odłożony na bok, nie skasowany.</p>
      <BackupList reloadKey={status.startedAt} />
      <div className="row">
        <span className="hint">Gdy żadna kopia nie działa, możesz zacząć od zera.</span>
        <ConfirmButton
          label="Zacznij z pustą bazą" confirm="Na pewno zacząć od zera?" disabled={busy}
          onConfirm={() => void run(() => call("database.startFresh", {}))}
        />
      </div>
      <ErrorLine text={error} />
    </Section>
  );
}

function BackupList({ reloadKey }: { reloadKey: number | null }) {
  const [backups, setBackups] = useState<Backup[] | null>(null);
  const { busy, error, run } = useAction();
  useEffect(() => void run(async () => setBackups(await call("backups.list", {}))), [reloadKey]);
  return (
    <>
      <ErrorLine text={error} />
      {backups?.length === 0 && <p className="empty">Nie ma jeszcze żadnej kopii.</p>}
      <ul className="scroll">
        {backups?.map((backup) => (
          <li key={backup.fileName} className="row">
            <div>
              <strong>{formatTime(backup.createdAt)}</strong>
              <span className="hint">{backupKindText[backup.kind]}, {formatSize(backup.sizeBytes)}</span>
            </div>
            <ConfirmButton
              label="Przywróć" confirm="Zastąpić obecne dane?" disabled={busy}
              onConfirm={() => void run(() => call("backups.restore", { fileName: backup.fileName }))}
            />
          </li>
        ))}
      </ul>
    </>
  );
}
