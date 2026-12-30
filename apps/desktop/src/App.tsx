import { tr } from "@command-center/contracts";
import type { HostState, Project, RuntimeStatus } from "@command-center/contracts";
import { useCallback, useEffect, useState } from "react";
import { call, getHostState, onHostState, onRuntimeNotification, restartRuntime } from "./api.ts";
import { ApprovalNotes, useApprovals } from "./Approvals.tsx";
import { QuickAdd } from "./QuickAdd.tsx";
import { Learn } from "./Learn.tsx";
import { Workbench } from "./Claude.tsx";
import { TopMeters, useClaudeStatus } from "./ClaudeStatus.tsx";
import { useLive } from "./data.ts";
import { Icon, type IconName } from "./Icons.tsx";
import { AutomationsView } from "./Automations.tsx";
import { KnowledgeView } from "./Knowledge.tsx";
import { PlanView } from "./Plan.tsx";
import { type Draft, type OpenMatter, Projects } from "./Projects.tsx";
import { SessionsView } from "./Sessions.tsx";
import { BackupList, SettingsView } from "./Settings.tsx";
import { Workflow } from "./Workflow.tsx";
import { showLanguage } from "./lang.ts";
import { taskPrompt } from "./task-prompt.ts";
import { Palette, type PaletteItem } from "./Palette.tsx";
import { Dashboard } from "./Dashboard.tsx";
import { failureText, formatTime, hostStateText, processesText, recoveryText , projectLabel } from "./texts.ts";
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
      <p className="status" role="status" data-tone={overviewTone(host, running)}>{running?.state === "recovery_required" ? tr("Baza wymaga naprawy", "The database needs repair") : hostStateText[host.state]}</p>
      <Alerts host={host} status={running} />
      {running?.state === "recovery_required" && <Recovery status={running} />}
    </div>
  );
}

type View = "home" | "work" | "projects" | "plan" | "learn" | "knowledge" | "workflow" | "automations" | "sessions" | "settings";
const views: { id: View; label: string; icon: IconName }[] = [
  { id: "home", label: tr("Dziś", "Today"), icon: "today" },
  { id: "work", label: tr("Praca", "Work"), icon: "work" },
  { id: "projects", label: tr("Projekty", "Projects"), icon: "projects" },
  { id: "plan", label: tr("Plan", "Plan"), icon: "plan" },
  { id: "learn", label: tr("Nauka", "Learning"), icon: "learn" },
  { id: "knowledge", label: tr("Wiedza", "Knowledge"), icon: "knowledge" },
  { id: "workflow", label: tr("Workflow", "Workflow"), icon: "workflow" },
  { id: "automations", label: tr("Automatyzacje", "Automations"), icon: "automations" },
  { id: "sessions", label: tr("Sesje", "Sessions"), icon: "list" },
];
const viewLabel: Record<View, string> = { home: tr("Dziś", "Today"), work: tr("Praca", "Work"), projects: tr("Projekty", "Projects"), plan: tr("Plan", "Plan"), learn: tr("Nauka", "Learning"), knowledge: tr("Wiedza", "Knowledge"), workflow: tr("Workflow", "Workflow"), automations: tr("Automatyzacje", "Automations"), sessions: tr("Sesje", "Sessions"), settings: tr("Ustawienia", "Settings") };

function Workspace({ host, status }: { host: HostState; status: RuntimeStatus }) {
  const [view, setView] = useState<View>("home");
  // Open tabs of the work screen: run ids, or "new" for the form. `selected` is the one in front.
  const [tabs, setTabs] = useState<string[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [matters, setMatters] = useState<OpenMatter[]>([]);
  /** A title sent to the calendar from another screen; a new object each time, so the same title opens the form again. */
  const [block, setBlock] = useState<{ title: string } | null>(null);
  // What the palette picked on another screen; a new object each time, so the same one can be picked again.
  const [note, setNote] = useState<{ path: string } | null>(null);
  const [project, setProject] = useState<{ name: string } | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  useEffect(() => { if (paletteOpen) void call("projects.list", {}).then(setProjects, () => {}); }, [paletteOpen]);
  // One probe and one set of lists for every screen.
  const claude = useClaudeStatus(true);
  const live = useLive(status.database?.lastSeq ?? 0);
  const pending = useApprovals();

  // The window starts in the language it had last time; the stored setting decides.
  useEffect(() => { void call("settings.get", {}).then((settings) => showLanguage(settings.language)).catch(() => {}); }, []);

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
  const openMatter = (matter: OpenMatter) => { setMatters((list) => [...list.filter((m) => m.id !== matter.id), matter]); openRun(matter.id); };
  const newRun = () => { openTab("new"); setView("work"); };
  const openProject = (name: string) => { setProject({ name }); setView("projects"); };
  const findNotes = async (query: string): Promise<PaletteItem[]> =>
    (await call("notes.search", { query, limit: 5 })).map((n) => ({ id: `note-${n.path}`, group: tr("Notatki", "Notes"), label: n.title, hint: n.vault, icon: "knowledge" as IconName, run: () => { setNote({ path: n.path }); setView("knowledge"); } }));
  const openTitle = live.runs?.find((r) => r.id === selected)?.title ?? null;
  const items: PaletteItem[] = [
    ...views.map((v) => ({ id: `view-${v.id}`, group: tr("Widoki", "Views"), label: v.label, icon: v.icon, run: () => setView(v.id) })),
    { id: "view-settings", group: tr("Widoki", "Views"), label: tr("Ustawienia", "Settings"), icon: "settings" as IconName, run: () => setView("settings") },
    { id: "new-run", group: tr("Działania", "Actions"), label: tr("Nowe zadanie", "New task"), icon: "work" as IconName, run: newRun },
    { id: "inbox", group: tr("Działania", "Actions"), label: tr("Dodaj do skrzynki (⌘⇧J)", "Add to inbox (⌘⇧J)"), icon: "plan" as IconName, run: () => setAdding(true) },
    { id: "refresh-limit", group: tr("Działania", "Actions"), label: tr("Odśwież limit Claude", "Refresh the Claude limit"), icon: "today" as IconName, run: () => void claude.refresh() },
    ...projects.map((p) => ({ id: `project-${p.name}`, group: tr("Projekty", "Projects"), label: projectLabel(p.name), icon: "projects" as IconName, run: () => openProject(p.name) })),
    ...projects.flatMap((p) => [...(p.plan?.active ?? []), ...(p.plan?.next ?? [])].map((t) => ({
      id: `task-${p.name}-${t.id}`, group: tr("Zadania z planu", "Tasks from the plan"), label: `${t.id} ${t.title}`, hint: tr(`zleć, ${projectLabel(p.name)}`, `hand over, ${projectLabel(p.name)}`), icon: "work" as IconName,
      run: () => { setDraft({ prompt: taskPrompt(p, t), paths: p.repos.map((r) => r.path) }); newRun(); },
    }))),
    ...(live.runs ?? []).slice(0, 30).map((r) => ({ id: `run-${r.id}`, group: tr("Zadania", "Tasks"), label: r.title, hint: projectLabel(r.repositoryName), run: () => openRun(r.id) })),
  ];

  return (
    <div className="app" data-view={view} data-menu={menu.open ? undefined : "collapsed"} data-list={list.open ? undefined : "hidden"} data-details={details.open ? undefined : "hidden"}>
      <header className="topbar">
        <div className="top-left">
        <button type="button" className="toggle" aria-pressed={menu.open} aria-label={tr("Menu (⌘B)", "Menu (⌘B)")} title={tr("Menu (⌘B)", "Menu (⌘B)")} onClick={menu.toggle}><Icon name="menu" /></button>
        {view === "work" && <button type="button" className="toggle" aria-pressed={list.open} aria-label={tr("Lista zadań (⌘L)", "Task list (⌘L)")} title={tr("Lista zadań (⌘L)", "Task list (⌘L)")} onClick={list.toggle}><Icon name="list" /></button>}
        <div className="crumbs" title={`Command Center / ${viewLabel[view]}${view === "work" && openTitle ? ` / ${openTitle}` : ""}`}>
          <strong>Command Center</strong>
          <span className="sep">/</span>
          <span>{viewLabel[view]}</span>
          {view === "work" && openTitle && <><span className="sep">/</span><strong title={openTitle}>{openTitle}</strong></>}
        </div>
        </div>
        <button type="button" className="palette-trigger" onClick={() => setPaletteOpen(true)} aria-label={tr("Otwórz paletę poleceń", "Open the command palette")}>
          <Icon name="search" /><span title={tr("Szukaj, otwórz pracę lub wpisz polecenie", "Search, open a task or type a command")}>{tr("Szukaj, otwórz pracę lub wpisz polecenie", "Search, open a task or type a command")}</span><kbd>⌘K</kbd>
        </button>
        <div className="top-right">
          {meters.open && <TopMeters status={claude.status} />}
          <button type="button" className="toggle limits-toggle" aria-pressed={meters.open} title={meters.open ? tr("Ukryj limity", "Hide limits") : tr("Pokaż limity", "Show limits")} onClick={meters.toggle}>{tr("Limit", "Limit")}</button>
          {view === "work" && <button type="button" className="toggle" aria-pressed={details.open} aria-label={tr("Panel szczegółów (⌘I)", "Details panel (⌘I)")} title={tr("Panel szczegółów (⌘I)", "Details panel (⌘I)")} onClick={details.toggle}><Icon name="details" /></button>}
        </div>
      </header>
      <div className="body">
        <nav className="activity" aria-label={tr("Widoki", "Views")}>
          {views.map((v) => (
            <button key={v.id} type="button" title={v.label} aria-label={v.label} aria-current={view === v.id ? "page" : undefined} onClick={() => setView(v.id)}>
              <Icon name={v.icon} />{v.label}
            </button>
          ))}
          <div className="spacer" />
          <button type="button" title={tr("Ustawienia", "Settings")} aria-label={tr("Ustawienia", "Settings")} aria-current={view === "settings" ? "page" : undefined} onClick={() => setView("settings")}>
            <Icon name="settings" />{tr("Ustawienia", "Settings")}
          </button>
        </nav>
        <main className="stage">
          <div className="notices">
            <Alerts host={host} status={status} />
          </div>
          {/* Hidden instead of removed, so a half-written task survives a look at another screen. */}
          <div className="view" data-view="home" hidden={view !== "home"}>
            <Dashboard visible={view === "home"} live={live} claude={claude} onOpenRun={openRun} onOpenWork={() => setView("work")} onNewRun={newRun} onOpenPlan={() => setView("plan")} onOpenProject={openProject} installed={status.installed !== null} pending={pending} />
          </div>
          <div className="view" data-view="work" hidden={view !== "work"}>
            <Workbench visible={view === "work"} pending={pending} live={live} claude={claude} tabs={tabs} matters={matters} selected={selected} onOpen={openTab} onClose={closeTab} onMove={moveTab} draft={draft} onDraftUsed={() => setDraft(null)} onNext={(next) => { setDraft(next); newRun(); }} />
          </div>
          <div className="view" data-view="projects" hidden={view !== "projects"}>
            <Projects visible={view === "projects"} pick={project} onDelegate={(next) => { setDraft(next); newRun(); }} onOpenRun={openRun} onMatter={openMatter} onPlan={(title) => { setBlock({ title }); setView("plan"); }} />
          </div>
          <div className="view" data-view="plan" hidden={view !== "plan"}><PlanView visible={view === "plan"} block={block} onDelegate={(prompt) => { setDraft({ prompt, paths: [] }); newRun(); }} /></div>
          <div className="view" data-view="learn" hidden={view !== "learn"}>
            <Learn visible={view === "learn"} onReview={(prompt) => { setDraft({ prompt, paths: [] }); newRun(); }} />
          </div>
          <div className="view" data-view="knowledge" hidden={view !== "knowledge"}><KnowledgeView visible={view === "knowledge"} pick={note} /></div>
          <div className="view" data-view="workflow" hidden={view !== "workflow"}><Workflow visible={view === "workflow"} runs={live.runs} onOpenRun={openRun} /></div>
          <div className="view" data-view="automations" hidden={view !== "automations"}><AutomationsView visible={view === "automations"} onDelegate={(next) => { setDraft(next); newRun(); }} /></div>
          <div className="view" data-view="sessions" hidden={view !== "sessions"}><SessionsView visible={view === "sessions"} /></div>
          {view === "settings" && <div className="view" data-view="settings"><SettingsView lastSeq={status.database?.lastSeq ?? 0} lastBackupAt={status.lastBackupAt} claude={claude} /></div>}
          {/* A waiting agent holds one of the slots, so every screen says which task asks; Today has the first one in front. */}
          <ApprovalNotes pending={pending} runs={live.runs} shown={view === "work" ? selected : view === "home" ? live.runs?.find((r) => r.status === "awaiting_approval")?.id ?? null : null} onOpen={openRun} />
        </main>
      </div>
      <footer className="statusbar">
        <span>v{status.version}{status.installed && ` · ${status.installed.commit.slice(0, 7)}`}</span>
        {status.installed?.behind ? <span className="light" data-tone="wait">{tr("do instalacji: ", "to install: ")}{status.installed.behind}</span> : null}
        <span className="light" data-tone={claude.status?.provider.status === "connected" ? "good" : "wait"}>
          {claude.status?.provider.status === "connected" ? `Claude Code ${claude.status.provider.version ?? ""}` : "Claude Code"}
        </span>
        <span className="light" data-tone={overviewTone(host, status)}>{hostStateText[host.state]}</span>
        <span>{tr("kopia: ", "backup: ")}{status.lastBackupAt ? formatTime(status.lastBackupAt) : tr("brak", "none")}</span>
        <span className="right">{tr("⌘K paleta poleceń", "⌘K command palette")}</span>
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
    <section className="overview" aria-label={tr("Stan aplikacji", "App status")}>
      <header>
        <h2>{host.state === "failed" ? hostStateText[host.state] : tr("Do uwagi", "Needs attention")}</h2>
        {host.state === "failed" && (
          <button type="button" className="primary" disabled={busy} onClick={() => void run(restartRuntime)}>{tr("Uruchom ponownie", "Restart")}</button>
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
          {tr("Poprzednio aplikacja zamknęła się nieprawidłowo. Baza została sprawdzona", "The app did not close properly last time. The database has been checked")}
          {status.reapedProcesses > 0 && tr(`, zatrzymano też pozostawione programy (${processesText(status.reapedProcesses)})`, `, and leftover programs were stopped (${processesText(status.reapedProcesses)})`)}.
        </p>
      )}
      {stuck.map((consumer) => (
        <p key={consumer.name} className="row">
          <span>{tr("Przetwarzanie zdarzeń „", "Processing of “")}{consumer.name}{tr("” stanęło: ", "” events has stopped: ")}<code>{consumer.lastError}</code></span>
          <button type="button" disabled={busy} onClick={() => void run(() => call("consumers.retry", { name: consumer.name }))}>{tr("Spróbuj ponownie", "Try again")}</button>
        </p>
      ))}
      <ErrorLine text={error} />
    </section>
  );
}

function Recovery({ status }: { status: RuntimeStatus }) {
  const { busy, error, run } = useAction();
  if (!status.recovery) return null;
  return (
    <Section title={tr("Naprawa bazy danych", "Database repair")}>
      <p>{recoveryText[status.recovery.reason]}{tr(" Wybierz kopię, od której aplikacja ma zacząć. Obecny plik zostanie odłożony na bok, nie skasowany.", " Choose the backup the app should start from. The current file will be set aside, not deleted.")}</p>
      <BackupList reloadKey={status.startedAt} />
      <div className="row">
        <span className="hint">{tr("Gdy żadna kopia nie działa, możesz zacząć od zera.", "If no backup works, you can start from scratch.")}</span>
        <ConfirmButton
          label={tr("Zacznij z pustą bazą", "Start with an empty database")} confirm={tr("Na pewno zacząć od zera?", "Really start from scratch?")} disabled={busy}
          onConfirm={() => void run(() => call("database.startFresh", {}))}
        />
      </div>
      <ErrorLine text={error} />
    </Section>
  );
}
