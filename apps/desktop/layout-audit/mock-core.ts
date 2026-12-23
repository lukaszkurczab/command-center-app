/** Synthetic data for the layout audit. It leans on long titles and long values on purpose: those are what break layouts. */
export const now = Date.now();
export const ago = (minutes: number) => now - minutes * 60_000;

export const repo = (id: string, name: string, path: string) => ({
  id, projectId: null, provider: "local_git", name, localPath: path, remoteUrl: null, externalId: null, defaultBranch: "main",
  lastIndexedAt: null, lastCommitAt: ago(95), createdAt: ago(9999), updatedAt: ago(9999), disconnectedAt: null, version: 1,
});

export const run = (id: string, title: string, status: string, model: string, queued: number, extra: object = {}) => ({
  id, repositoryId: "r1", repositoryName: "fiszki-frontend-system-design", title, model, status, turns: 3,
  branch: `command-center/${id}`, worktreePath: `/Users/someone/Library/Application Support/command-center/worktrees/fiszki-${id}`,
  failureCode: null, failureMessage: null, waitingFor: null, pendingApprovals: status === "awaiting_approval" ? 1 : 0,
  tokens: { input: 1_284_210, output: 219_120, source: "provider_reported" },
  queuedAt: ago(queued), startedAt: status === "queued" ? null : ago(queued - 1), finishedAt: ["completed", "failed", "cancelled", "interrupted"].includes(status) ? ago(queued - 14) : null,
  workMs: status === "queued" ? 0 : 7 * 60_000,
  turnStartedAt: ["starting", "running", "awaiting_approval"].includes(status) ? ago(1) : null,
  version: 4, plan: null, ...extra,
});
const runs = [
  run("a1", "Popraw pytania z rozdziału o sieciach wirtualnych w certyfikacji AZ-104 i dodaj opis podsieci", "awaiting_approval", "sonnet", 14),
  run("a2", "Dodaj testy do generatora map", "queued", "haiku", 6, { plan: { summary: "", plugins: [], steps: [], series: { left: 3, done: 1 } } }),
  { ...run("a3", "Przepisz walidator odpowiedzi tak, żeby przyjmował warianty zapisu liczb", "completed", "opus", 190), plan: { summary: "Walidator ma przyjmować warianty zapisu liczb. Gotowe, gdy testy przechodzą.", plugins: ["ponytail@ponytail"], steps: [{ title: "Znaleźć walidator i jego testy", status: "done" }, { title: "Dodać warianty zapisu z przecinkiem i spacją", status: "in_progress" }, { title: "Uruchomić testy", status: "pending" }], changed: true, review: { state: "gaps", gaps: ["Ta sama przyczyna została w drugim torze: start sesji nadal szuka tylko w puli trybu. `src/features/training/designInterviewTrainingRuntime.ts:180` filtruje `this.catalog.getPool(mode.modeId)`."], owner: ["Odbiór na telefonie. Trzeba fizycznego urządzenia."] } } },
  run("a4", "Napraw błąd w eksporcie PDF", "failed", "sonnet", 410, { failureCode: "EXECUTION_FAILED", failureMessage: "exit status 1: unexpected token in apps/runtime/src/claude/policy.ts" }),
  run("a5", "Uporządkuj nazwy w kontraktach", "interrupted", "sonnet", 800),
  run("a6", "Zaktualizuj dokumentację po zmianie interfejsu", "completed", "haiku", 1500),
  { ...run("a8", "popraw wyniki", "interrupted", "sonnet", 2, { worktreePath: null }), plan: { summary: "", plugins: [], steps: [], ask: { question: "Czy chodzi o to zadanie z planu?", model: null, tasks: [{ id: "UI-70", title: "Przegląd słabych obszarów na ekranie wyników z bardzo długim tytułem zadania", status: "gotowe do startu" }, { id: "IOS-1", title: "Podgląd adopcji", status: "do zrobienia" }, { id: "UI-71", title: "Komunikaty błędów", status: "gotowe do startu" }], guess: { kind: "task", proposed: 1 } } } },
  run("a7", "Sprawdź zależności", "cancelled", "haiku", 2200),
];

export const job = (id: string, task: string, title: string, status: string, queued: number, escalation: object | null = null) => ({
  id, task, title, repositoryId: "r1", runId: null, status, attempts: 1,
  routing: { provider: "ollama", rule: "local_helper_task", decidedBy: "rule", createdAt: ago(queued) }, escalation, failureCode: status === "failed" ? "INVALID_OUTPUT" : null,
  inputChars: 184_000, queuedAt: ago(queued), startedAt: status === "queued" ? null : ago(queued - 1), finishedAt: status === "completed" || status === "failed" ? ago(queued - 2) : null,
  contentPurgedAt: null, version: 2,
});
const jobs = [
  job("j1", "summarize_context", "Log z pnpm check, 214 linii z ostrzeżeniami o zależnościach", "running", 3),
  job("j2", "classify", "Zadanie: napraw eksport PDF", "completed", 60),
  job("j3", "summarize_run", "Wynik pracy: walidator odpowiedzi i jego testy jednostkowe", "completed", 180),
  job("j4", "summarize_context", "Zrzut błędów z CI po zmianie kontraktów", "awaiting_claude", 300, { id: "e1", reason: "INVALID_OUTPUT", status: "pending", createdAt: ago(299), decidedAt: null }),
  job("j5", "summarize_context", "Plik wynikowy testów integracyjnych", "failed", 500),
];
const longLine = "ERROR apps/runtime/src/claude/policy.ts:41:17 - error TS2345: Argument of type 'string | undefined' is not assignable to parameter of type 'string'.";
const jobDetail = (id: string) => ({
  ...jobs.find((j) => j.id === id)!,
  facts: {
    problems: [
      { severity: "error", line: 41, text: longLine, count: 3 },
      { severity: "warning", line: 118, text: "WARN deprecated @types/jsdom@21.1.7: this stub types definition is no longer needed", count: 1 },
      { severity: "security", line: 202, text: "found 1 high severity vulnerability in a transitive dependency", count: 1 },
    ],
    omittedProblems: 4, exitCodes: [{ code: 1, line: 214 }], changedFiles: null, omittedChangedFiles: 0,
  },
  inputShortened: true, failureMessage: null, routingHistory: [], usage: { inputTokens: 5200, outputTokens: 380, source: "local_runtime" }, model: "qwen3.5:9b",
  result: { task: "summarize_context", output: {
    summary: "Testy przeszły z jednym błędem typów w pliku polityki narzędzi, który blokuje budowę. Pozostałe ostrzeżenia dotyczą przestarzałych pakietów.",
    key_facts: ["Błąd TS2345 w policy.ts, linia 41, trzy wystąpienia", "Ostrzeżenie o przestarzałym pakiecie @types/jsdom", "Jedna podatność wysokiej wagi w zależności pośredniej"],
    files: ["apps/runtime/src/claude/policy.ts", "packages/infra/src/claude/capabilities.test.ts"],
  } },
});
const claudeStatus = () => ({
  provider: { status: "connected", reason: null, subscriptionType: "max", version: "2.4.1", checkedAt: ago(1) },
  queue: { pausedUntil: null, limitType: null },
  official: { fiveHour: { percent: 62, resetsAt: now + 95 * 60_000 }, sevenDay: { percent: 84, resetsAt: now + 3 * 86_400_000 }, freshness: { fetchedAt: ago(1), state: "fresh", error: null }, source: "provider_reported_experimental" },
  own: { source: "provider_reported", fiveHour: { since: ago(300), turns: 14, inputTokens: 4_120_000, outputTokens: 610_000 }, sevenDay: { since: ago(10_080), turns: 96, inputTokens: 31_200_000, outputTokens: 4_800_000 } },
});
const runtimeStatus = () => ({
  state: "ready", recovery: null, version: "0.1.0", nodeVersion: "24.21.0", pid: 4242, instanceId: "i1", startedAt: ago(55), previousShutdown: "clean",
  reapedProcesses: 0, database: { path: "/x/cc.db", schemaVersion: 7, lastSeq: 1200 }, consumers: [], lastBackupAt: ago(600),
});
const ollama = { status: "connected", reason: null, usable: true, version: "0.12.0", testedVersion: "0.12.0", model: "qwen3.5:9b", modelLoaded: true, models: ["qwen3.5:9b"], checkedAt: ago(1) };

export const loginFlow = (app = "fiszki", api = "fiszki-backend") => ({
  title: "Logowanie", summary: "Użytkownik podaje e-mail i hasło, a aplikacja sprawdza je w Firebase i pobiera jego postępy z serwera. Po udanym logowaniu widzi ekran Dziś.",
  commits: [{ repo: app, hash: "afcdcbda" }],
  steps: [
    { id: "form", lane: "screen", name: "Ekran logowania", what: "Użytkownik wpisuje e-mail i hasło.", functions: [{ name: "SignInScreen", repo: app, file: "src/screens/SignInScreen.tsx", does: "Pokazuje formularz i błędy." }], risks: [] },
    { id: "check", lane: "frontend", name: "Sprawdzenie pól i wysłanie danych do Firebase", what: "Aplikacja sprawdza, czy pola są wypełnione.", functions: [{ name: "signInWithEmailAndRecoverPreviousSession", repo: app, file: "src/services/auth/sessionRecoveryCoordinator.ts", does: "Loguje i zapisuje sesję w telefonie." }], risks: [{ problem: "Brak sieci w chwili logowania", effect: "Kręcące się kółko bez komunikatu", handled: null }, { problem: "Podwójne kliknięcie", effect: "Nic, drugie kliknięcie jest pomijane", handled: "Przycisk jest blokowany na czas logowania" }] },
    { id: "firebase", lane: "external", name: "Firebase sprawdza hasło", what: "Usługa Google porównuje hasło.", functions: [], risks: [{ problem: "Za dużo prób", effect: "Komunikat o blokadzie", handled: "Osobny tekst błędu" }] },
    { id: "error", lane: "screen", name: "Komunikat o błędzie", what: "Użytkownik widzi, co poprawić.", functions: [], risks: [] },
    { id: "profile", lane: "backend", name: "Pobranie konta i postępów", what: "Serwer sprawdza token i oddaje postępy.", functions: [{ name: "getAccount", repo: api, file: "src/routes/account.ts", does: "Oddaje konto." }], risks: [] },
    { id: "db", lane: "external", name: "Baza Firestore", what: "Przechowuje postępy.", functions: [], risks: [] },
    { id: "today", lane: "screen", name: "Ekran Dziś", what: "Użytkownik widzi plan na dziś.", functions: [], risks: [] },
  ],
  links: [
    { from: "form", to: "check", data: "e-mail i hasło", when: null }, { from: "check", to: "form", data: "które pole poprawić", when: "puste pole" }, { from: "check", to: "firebase", data: "e-mail i hasło", when: null },
    { from: "firebase", to: "error", data: "kod błędu", when: "złe hasło" }, { from: "firebase", to: "profile", data: "token sesji ważny przez godzinę i identyfikator użytkownika", when: null },
    { from: "profile", to: "db", data: "identyfikator użytkownika", when: null }, { from: "db", to: "today", data: "postępy i plan", when: null }, { from: "error", to: "form", data: "ponowna próba", when: null },
  ],
});

export const handlers: Record<string, (params: any) => unknown> = {
  "runtime.status": runtimeStatus,
  "settings.get": () => ({ claudePath: "/Users/someone/.local/bin/claude", ollamaModel: "qwen3.5:9b", approvalMode: "careful", autoMerge: true, dayLimitHours: 8, allowRules: [{ key: "sh:pnpm test", label: "polecenie „pnpm test”" }] }),
  "workflow.get": () => ({ version: 2, config: { common: { check: { commands: { "/Users/someone/Desktop/Projects/Sprint": ["pnpm check"] } } }, projects: { Fiszki: { title: { format: "{id} {title}" } } } }, versions: [{ version: 2, savedAt: ago(5), note: "Tytuł (Fiszki): zmiana" }, { version: 1, savedAt: ago(900), note: "Polecenia sprawdzające przeniesione z Ustawień" }], guesses: { task: { accepted: 19, total: 21 }, choose: { accepted: 12, total: 20 } } }),
  "workflow.connectors": () => [{ name: "Expo", connected: true, tools: 57, readOnly: 41 }, { name: "Subframe z bardzo długą nazwą łącznika zespołu projektowego", connected: true, tools: 70, readOnly: 30 }, { name: "Google Drive", connected: false, tools: 0, readOnly: 0 }],
  "runs.send": () => ({ run: null }),
  "workflow.try": () => [{ order: "Kontynuuj poprawki interfejsu w aplikacji mobilnej, webowej i w panelu administracyjnym, a potem uporządkuj nazwy w kontraktach i opisz to w sejfie projektu", project: "Fiszki", now: "idzie tak, jak napisane", tried: "lista do wyboru (12)" }, { order: "UI-70", project: "Fiszki", now: "zadanie UI-70", tried: "zadanie UI-70" }],
  "settings.detectClaude": () => ({ candidates: [] }),
  "projects.flows": ({ name }) => ({ folder: "/Users/x/Vaults/Fiszki/Ogólne/Przepływy", flows: name !== "Fiszki" ? [] : [{ id: "logowanie", savedAt: ago(4000), problem: null, changed: ["fiszki/src/services/auth/sessionRecoveryCoordinator.ts"], flow: loginFlow() }, { id: "zakup", savedAt: ago(90), flow: null, problem: "steps.3.lane: Invalid option", changed: null }] }),
  "projects.github": () => [{ name: "frontend", problem: null, fetchedAt: ago(2), ci: [{ workflow: "CI", url: "https://github.com/o/r/actions/runs/1", status: "failed", sha: "0123456789012345678901234567890123456789", runId: 1, createdAt: ago(3) }], prs: [{ number: 12, title: "Dodaj obsługę wariantów zapisu liczb w walidatorze odpowiedzi", url: "https://github.com/o/r/pull/12", draft: false, review: "waiting", checks: "running", headSha: "0123456789012345678901234567890123456789" }] }],
  "repositories.list": () => [repo("r1", "fiszki-frontend-system-design", "/Users/someone/Desktop/Projects/Fiszki/apps/frontend"), repo("r2", "sprint", "/Users/someone/Desktop/Projects/Sprint")],
  "backups.list": () => [{ fileName: "a", kind: "daily", createdAt: ago(600), sizeBytes: 482_000 }, { fileName: "b", kind: "manual", createdAt: ago(3000), sizeBytes: 470_000 }],
  "ollama.status": () => ollama, "ollama.check": () => ollama,
  "router.preview": () => ({ provider: "ollama", rule: "local_helper_task", decidedBy: "rule", createdAt: now }),
  "jobs.list": () => jobs, "jobs.get": ({ id }) => jobDetail(id),
  "ollama.stats": () => ({ calls: 41, failures: 1, inputTokens: 182_000, outputTokens: 9_400, coldStarts: 6, coldLoadMs: 8_200, answerMs: 21_000 }),
  "runs.list": () => runs,
  "speech.speak": () => ({}),
  "speech.stop": () => ({}),
  "speech.status": () => ({ ready: true, missing: null }),
  "notes.agenda": () => ({ sections: [{ title: "Otwarte", status: "aktywny", tasks: [{ text: "Sprawdzić zasady odnowienia domeny — przypomnienie: **2027-03-01**", due: "2027-03-01", path: "Knowledge/Zadania.md", line: 3, raw: "- [ ] Sprawdzić zasady odnowienia domeny" }] }, { title: "Oczekujące", status: "odroczony", tasks: [{ text: "Odpowiedź dostawcy w sprawie nowego cennika, brak nowych informacji od dłuższego czasu i nie ma sensu pytać ponownie przed końcem miesiąca", due: null, path: "Knowledge/Zadania.md", line: 6, raw: "- [ ] Odpowiedź" }] }], plans: [{ path: "Knowledge/Plans/Plan nauki.md", title: "Plan nauki", updated: "2026-12-01", status: "aktywny" }] }),
  "notes.search": ({ vault }) => vault === "Poranny briefing" ? [{ path: "Poranny briefing/Archiwum/2026-12-18.md", title: "2026-12-18", vault: "Poranny briefing", snippet: "" }, { path: "Poranny briefing/Archiwum/2026-12-17.md", title: "2026-12-17", vault: "Poranny briefing", snippet: "" }] : [{ path: "Fiszki/Ogólne/WORKING_STATE.md", title: "WORKING_STATE", vault: "Fiszki", snippet: "" }, { path: "Knowledge/Start.md", title: "Start — bardzo długa nazwa notatki, która musi się zawinąć albo skrócić", vault: "Knowledge", snippet: "Mapa: codzienne sprawy, myśli, nauka i plany" }],
  "notes.read": () => ({ path: "Knowledge/Start.md", title: "Start", truncated: false, text: "## Na początek\n\n- **Zadania** — bieżące działania\n\n| A | B |\n|---|---|\n| 1 | 2 |" }),
  "automations.list": () => [
    { id: "morning-briefing", description: "Codzienny poranny raport: dzień właściciela z sejfu Knowledge i krótki przegląd techniczny, wysyłany e-mailem i zapisywany w archiwum.", prompt: "Prepare the owner's daily morning briefing and email it to the owner's own mailbox.\n\nStep 0 - memory of previous briefings.\n\nStep 1 - rules.", changedAt: "2026-12-20T07:00:00.000Z", schedule: { enabled: true, time: "06:30", repeat: "week", days: [1, 2, 3, 4, 5], repositoryId: "r2" }, nextAt: "2026-12-23T05:30:00.000Z", lastAt: "2026-12-22T05:30:00.000Z", failure: null },
    { id: "monday-status-report-z-bardzo-dluga-nazwa-zadania", description: "", prompt: "Write the weekly status.", changedAt: "2026-12-15T07:00:00.000Z", schedule: null, nextAt: null, lastAt: null, failure: null },
  ],
  "automations.save": () => ({}),
  "automations.schedule": () => ({}),
  "notes.vaults": () => ["CommandCenter", "Knowledge", "Fiszki"],
  "notes.meaning": () => ({ indexed: 12, total: 40, state: "working" }),
  "notes.raw": () => ({ path: "Knowledge/Start.md", hash: "h", text: "---\ntype: index\n---\n# Start\n\n- **Zadania** — bieżące działania" }),
  "calendar.range": ({ from }) => {
    const h = (day: number, hour: number) => from + day * 86_400_000 + hour * 3_600_000;
    return {
      blocks: [{ id: "b1", title: "Siłownia", category: "private", startAt: h(0, 17), endAt: h(0, 18.5), tz: "Europe/Warsaw", published: null, conflict: null }, { id: "b2", title: "Fiszki: bardzo długa nazwa bloku pracy nad bankiem pytań", category: "work", startAt: h(1, 9), endAt: h(1, 12), tz: "Europe/Warsaw", published: null, conflict: null }],
      events: [{ calendarId: "c", eventId: "e1", title: "Spotkanie zespołu", category: "work", startAt: h(1, 10), endAt: h(1, 11), startDate: null, endDate: null }],
      state: { access: "granted", error: null, calendars: [{ id: "c", account: "someone@example.com", name: "Praca", category: "work", selected: true, writable: true, syncedAt: 1 }] },
    };
  },
  "calendar.sync": () => ({ access: "granted", error: null, calendars: [] }),
  "projects.list": () => [
    {
      name: "Fiszki", vaultPath: "/Users/x/Vaults/Fiszki", waiting: [], jobs: [{ title: "Aktualizacja atlasu", about: "Claude sprawdza, czy atlas zgadza się z kodem, i uzupełnia to, co się rozjechało.", prompt: "Zaktualizuj atlas implementacji projektu.\n\nNie zmieniaj kodu aplikacji." }, { title: "Sprzątanie atlasu", about: "Claude szuka w atlasie notatek bez odpowiednika w kodzie i nieaktualnych opisów. Nic nie znika bez Twojej zgody.", prompt: "Posprzątaj atlas implementacji projektu.\n\nNajpierw pokaż mi listę tego, co chcesz wycofać." }], deviceChecks: ["LEARN-05 — odstępy powtórek dopasowane do daty egzaminu", "UI-56 — powtórki po aktualizacji"], problems: [],
      state: { heading: "Stan bieżący", text: "**Android:** build `c18febd2` na telefonie.\n- czeka na konto Google Play", source: "WORKING_STATE.md" },
      plan: {
        updated: "2026-12-18",
        stages: [{ id: "S0", name: "Teraz: praca ciągła i porządki", done: 14, total: 30, active: 3 }, { id: "S1", name: "Program UI (po przeglądzie 09.12)", done: 30, total: 49, active: 2 }],
        decisions: [{ id: "O1", question: "Konto Google Play i fakty sklepu do dokumentów", recommendation: "Założyć konto i wypełnić formularz (opcja A)", blocks: "AND-4 … AND-9" }],
        blockers: [{ id: "B2", text: "Macierz 8F.1 dla bieżącego main do odświeżenia.", who: "wykonawca" }],
        active: [{ id: "UI-71", title: "Poprawić układ karty wyniku na małych ekranach", stage: "Program UI (po przeglądzie 09.12)", note: "", details: null }],
        next: [{ id: "IOS-1", title: "Sprawdzić logowanie przez Apple po opłaceniu programu deweloperskiego", stage: "iOS: urządzenie i publikacja", note: "", details: null }],
      },
      repos: [{ name: "fiszki", path: "/Users/x/Projects/Fiszki/fiszki", branch: "main", uncommitted: 0, unpushed: 2, commits: [{ hash: "afcdcbda", at: 1_797_000_000_000, subject: "UI-71: fix the result card layout on narrow screens with a very long commit subject" }] }],
    },
    { name: "Kuźnia", vaultPath: "/Users/x/Vaults/Kuźnia", jobs: [], state: { heading: "Stan w skrócie (2026-11-12)", text: "Prototyp działa lokalnie.", source: "Start.md" }, plan: null, waiting: ["Wybrać serwer do pierwszego wdrożenia: porównanie jest w notatce „Roadmapa”, część 2."], deviceChecks: [], problems: ["Stan z 2026-11-12 jest starszy niż notatki sejfu: ostatnia zmiana 2026-12-04."], repos: [] },
  ],
  "runs.get": ({ id }) => ({
    ...runs.find((r) => r.id === id)!, messagesOmitted: 0, approvals: [],
    messages: [
      { position: 1, turn: 1, kind: "user", text: "Popraw pytania z rozdziału o sieciach i dodaj diagram. Zwróć uwagę na pytania o peering i trasy zdefiniowane przez użytkownika.", toolName: null, toolUseId: null, status: null, createdAt: ago(14) },
      { position: 2, turn: 1, kind: "assistant", text: "Przejrzałem rozdział. Zmieniam trzy pytania i dodaję opis podsieci wraz z przykładem tablicy tras.", toolName: null, toolUseId: null, status: null, createdAt: ago(13) },
      { position: 3, turn: 1, kind: "tool_call", text: "{\"path\":\"chapters/networking/virtual-networks-and-peering-overview.md\"}", toolName: "Read", toolUseId: "t1", status: null, createdAt: ago(13) },
      { position: 4, turn: 1, kind: "tool_result", text: "ok", toolName: null, toolUseId: "t1", status: "ok", createdAt: ago(13) },
      ...[5, 6, 7, 8, 9].flatMap((n) => [
        { position: n * 2, turn: 1, kind: "tool_call", text: JSON.stringify({ command: "sed -n '1,30p' .claude/scripts/lint-vault.py | head -40; python3 -I .claude/scripts/lint-vault.py Knowledge > /tmp/lint-knowledge.txt", description: "Read lint script header and run it" }), toolName: "Bash", toolUseId: `b${n}`, status: null, createdAt: ago(12) },
        { position: n * 2 + 1, turn: 1, kind: "tool_result", text: "#!/usr/bin/env python3 " + "x".repeat(300), toolName: null, toolUseId: `b${n}`, status: n === 7 ? "error" : "ok", createdAt: ago(12) },
      ]),
      { position: 30, turn: 1, kind: "assistant", text: "Knowledge jest **strukturalnie czysty**. Sprawdzam pozostałe sejfy.\n\n**Proponowana kolejność:**\n1. Usunąć scalone gałęzie `work/2026-10-23` i `maintenance/atlas/2026-10-23`.\n2. Sejf `CommandCenter`: zdecydować o trzech osieroconych notatkach w `Projects/Command Center`.\n\n- Niescalona gałąź: `codex/atlas-maintenance-20261021-with-a-very-long-name-that-must-wrap-somewhere`.\n\nNie robię nic bez Twojej zgody.", toolName: null, toolUseId: null, status: null, createdAt: ago(11) },
      { position: 31, turn: 1, kind: "system", text: "fiszki: uruchamiam npm run test…", toolName: null, toolUseId: null, status: null, createdAt: ago(9) },
      { position: 32, turn: 1, kind: "system", text: "fiszki: npm run test: nie przeszło.\n✖ src/content/canonical/runtimeCatalog.test.ts 'Promise resolution is still pending but the event loop has already resolved'\ntest at src/content/canonical/weightedBlueprintAllocation.test.ts:1:1", toolName: null, toolUseId: null, status: null, createdAt: ago(8) },
      { position: 33, turn: 1, kind: "system", text: "fiszki: Zmiany zatwierdzone (82a7de96) i scalone do gałęzi main.", toolName: null, toolUseId: null, status: null, createdAt: ago(5) },
      { position: 34, turn: 1, kind: "system", text: "fiszki: Wypchnięto gałąź main do origin.", toolName: null, toolUseId: null, status: null, createdAt: ago(4) },
    ],
  }),
  "runs.diff": () => ({
    files: [{ path: "chapters/networking/virtual-networks-and-peering-overview.md", status: "modified", additions: 12, deletions: 4 }, { path: "chapters/networking/routes.md", status: "added", additions: 40, deletions: 0 }],
    baseCommit: "abc1234", truncated: false, vault: { truncated: false, files: [{ path: "Ogólne/WORKING_STATE.md", status: "modified", additions: 1, deletions: 1 }], patch: "diff --git a/Ogólne/WORKING_STATE.md b/Ogólne/WORKING_STATE.md\n@@ -265,2 +265,2 @@\n-- **Wniosek (zmienia plan):** krok czeka na odbiór na symulatorze przed dalszą pracą nad wydaniem.\n+- **Wniosek (zmienia plan):** krok odbioru pominięty, bo ścieżka wydania jest wykluczona.\n \n" },
    patch: "diff --git a/chapters/networking/routes.md b/chapters/networking/routes.md\n@@ -10,4 +10,12 @@\n-stare pytanie o trasy zdefiniowane przez użytkownika w tablicy tras przypisanej do podsieci\n+nowe pytanie o trasy\n+kolejna linia z bardzo długim opisem, który nie mieści się w jednej linii podglądu różnic i powinien się przewijać\n",
  }),
  "approvals.list": () => [{
    id: "ap1", runId: "a1", toolName: "Bash", description: "Uruchomienie polecenia w powłoce", inputPreview: "{\"command\":\"pnpm check && pnpm test:e2e --reporter=dot\"}",
    risk: "high", resources: ["pnpm check && pnpm test:e2e --reporter=dot"], requestedAt: ago(2), expiresAt: now + 28 * 60_000, status: "pending", decidedAt: null,
  }],
  "claude.status": claudeStatus, "claude.refresh": claudeStatus,
  "preview.frame": () => ({ seq: 1, image: null, note: "Żaden symulator nie jest włączony. Wybierz urządzenie.", url: null }),
  "preview.devices": () => [{ udid: "00000000-0000-4000-8000-000000000001", name: "iPhone 17 Pro Max", system: "iOS 27.3", booted: false, selected: false }],
  "runs.screenshots": () => [], "runs.context": () => ({ guidance: "You are working inside a run.", files: [], plugins: [] }),
  "system.resources": () => ({ freePercent: 41, models: ["qwen3.5:9b"] }),
  "learning.next": () => ({ task: { id: "two-sum-budget", title: "Dwa zakupy za cały bon", topic: "HashMaps", difficulty: "easy", statement: "Dostajesz tablicę cen i kwotę bonu. Zwróć indeksy dwóch pozycji.\n\nPrzykład: `[2, 7, 11, 15]`, bon `9` → `[0, 1]`.", estimatedMinutes: 20 }, hints: [], hintCount: 5, code: "function pickTwo(prices, voucher) {\n  \n}", attempts: 0, upcoming: null, problems: [] }),
  "learning.draft": () => ({}),
  "github.overview": () => ({ readAt: ago(3), projects: [{ name: "Fiszki", repos: [{ name: "frontend", path: "/x", problem: null, fetchedAt: ago(3), ci: [{ workflow: "CI", url: "https://github.com/o/r", status: "failed", sha: "abc", runId: 1, createdAt: ago(3) }], prs: [] }] }] }),
  "usage.summary": () => [{ project: "command-center", model: "sonnet", turns: 12, inputTokens: 184_000, outputTokens: 22_000, workMs: 3_600_000 }],
};

/** The fake host over one table of answers; the demo swaps the table (see demo-core.ts). */
export const invokeWith = (table: typeof handlers) => async (command: string, args: any) => {
  if (command === "host_state") return { state: "running", pid: 4242, restarts: 0, code: null, message: null };
  if (command === "rpc") {
    const handler = table[args.method];
    if (!handler) throw { code: "INTERNAL", message: `no mock for ${args.method}` };
    return handler(args.params);
  }
  return null;
};
export const invoke = invokeWith(handlers);
