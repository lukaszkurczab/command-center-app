import { type Language, tr } from "@command-center/contracts";
import { ownerPrompt } from "../src/task-prompt.ts";

/** The stored language of the fake host: `?lang=en` in the address. The window then starts again in it. */
export const language = (): Language => new URLSearchParams(location.search).get("lang") === "en" ? "en" : "pl";

/** Synthetic data for the layout audit. It leans on long titles and long values on purpose: those are what break layouts. */
export const now = Date.now();
export const ago = (minutes: number) => now - minutes * 60_000;
/** The closest day of the week (Monday is 1) with this hour, after now or before it, as the host tells it. */
export const closest = (time: string, days: number[], step: 1 | -1) => {
  const [hour, minute] = time.split(":").map(Number);
  for (let i = 0; ; i += step) {
    const at = new Date(now);
    at.setDate(at.getDate() + i);
    at.setHours(hour!, minute, 0, 0);
    if (days.includes(at.getDay() || 7) && (at.getTime() - now) * step > 0) return at.toISOString();
  }
};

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
const ownerMatter = "Tryb uprawnień nowych zadań (`nightly-backup`, `link-check`): bez zmiany mogą stanąć na pytaniu. Ustawia tylko właściciel, każde zadanie osobno ([instrukcja](https://example.com/docs/scheduled-tasks)).";
const runs = [
  run("a1", "Popraw pytania z rozdziału o sieciach wirtualnych w certyfikacji AZ-104 i dodaj opis podsieci", "awaiting_approval", "sonnet", 14),
  run("a11", "Popraw wyrównanie długich odpowiedzi w fiszkach na najmniejszych ekranach i w trybie poziomym", "running", "opus", 12),
  run("a12", "Uzupełnij testy importu", "running", "sonnet", 9),
  run("a13", "Zmień kolejność rozdziałów", "starting", "haiku", 7),
  run("a2", "Dodaj testy do generatora map", "queued", "haiku", 6, { plan: { summary: "", plugins: [], steps: [], series: { left: 3, done: 1 } } }),
  { ...run("a3", "Przepisz walidator odpowiedzi tak, żeby przyjmował warianty zapisu liczb", "completed", "opus", 190), plan: { summary: "Walidator ma przyjmować warianty zapisu liczb. Gotowe, gdy testy przechodzą.", plugins: ["ponytail@ponytail"], steps: [{ title: "Znaleźć walidator i jego testy", status: "done" }, { title: "Dodać warianty zapisu z przecinkiem i spacją", status: "in_progress" }, { title: "Uruchomić testy", status: "pending" }], changed: true, review: { state: "gaps", gaps: ["Ta sama przyczyna została w drugim torze: start sesji nadal szuka tylko w puli trybu. `src/features/training/designInterviewTrainingRuntime.ts:180` filtruje `this.catalog.getPool(mode.modeId)`."], owner: ["Odbiór na telefonie. Trzeba fizycznego urządzenia."] } } },
  run("a4", "Napraw błąd w eksporcie PDF", "failed", "sonnet", 410, { failureCode: "EXECUTION_FAILED", failureMessage: "exit status 1: unexpected token in apps/runtime/src/claude/policy.ts" }),
  run("a5", "Uporządkuj nazwy w kontraktach", "interrupted", "sonnet", 800),
  run("a6", "Zaktualizuj dokumentację po zmianie interfejsu", "completed", "haiku", 1500, { plan: { summary: "", plugins: [], steps: [], changed: true, delivery: "merged", review: { state: "passed", gaps: [], owner: ["Na prawdziwym telefonie przejdź całą sesję ćwiczeń z włączonym czytnikiem ekranu i dużym tekstem.", "Sprawdź wydruk."] } } }),
  run("a9", "Nowy ekran wyników", "completed", "opus", 30, { plan: { summary: "", plugins: [], steps: [], changed: false, design: "mockups" } }),
  { ...run("a8", "popraw wyniki", "interrupted", "sonnet", 2, { worktreePath: null }), plan: { summary: "", plugins: [], steps: [], ask: { question: "Czy chodzi o to zadanie z planu?", model: null, tasks: [{ id: "UI-70", title: "Przegląd słabych obszarów na ekranie wyników z bardzo długim tytułem zadania", status: "gotowe do startu" }, { id: "IOS-1", title: "Podgląd adopcji", status: "do zrobienia" }, { id: "UI-71", title: "Komunikaty błędów", status: "gotowe do startu" }], guess: { kind: "task", proposed: 1 } } } },
  run("a10", ownerPrompt({ vaultPath: "" }, ownerMatter, "tak").slice(0, 80), "completed", "opus", 1600),
  run("a7", "Sprawdź zależności", "cancelled", "haiku", 2200),
];

/** A picture with the proportions of a phone, in the half size the runtime streams. */
const phoneScreen = () => {
  const canvas = Object.assign(document.createElement("canvas"), { width: 660, height: 1434 });
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#35507a";
  context.fillRect(0, 0, 660, 1434);
  context.fillStyle = "#ffffff";
  context.font = "48px sans-serif";
  context.fillText(tr("Ekran symulatora", "Simulator screen"), 60, 160);
  return canvas.toDataURL("image/jpeg").split(",")[1]!;
};
const claudeStatus = () => ({
  provider: { status: "connected", reason: null, subscriptionType: "max", version: "2.4.1", checkedAt: ago(1) },
  queue: { pausedUntil: null, limitType: null },
  official: { fiveHour: { percent: 62, resetsAt: now + 95 * 60_000 }, sevenDay: { percent: 84, resetsAt: now + 3 * 86_400_000 }, freshness: { fetchedAt: ago(1), state: "fresh", error: null }, source: "provider_reported_experimental" },
  own: { source: "provider_reported", fiveHour: { since: ago(300), turns: 14, inputTokens: 4_120_000, outputTokens: 610_000 }, sevenDay: { since: ago(10_080), turns: 96, inputTokens: 31_200_000, outputTokens: 4_800_000 } },
});
const runtimeStatus = () => ({
  state: "ready", recovery: null, version: "0.1.0", nodeVersion: "24.21.0", pid: 4242, instanceId: "i1", startedAt: ago(55), previousShutdown: "clean",
  reapedProcesses: 0, database: { path: "/x/cc.db", schemaVersion: 7, lastSeq: 1200 }, consumers: [], lastBackupAt: ago(600), installed: { commit: "5b86c0b1", behind: 3 },
});

export const loginFlow = (app = "fiszki", api = "fiszki-backend") => ({
  title: tr("Logowanie", "Sign-in"), summary: tr("Użytkownik podaje e-mail i hasło, a aplikacja sprawdza je w Firebase i pobiera jego postępy z serwera. Po udanym logowaniu widzi ekran Dziś.", "The user enters an e-mail and password, the app checks them in Firebase and loads their progress from the server. After signing in they see the Today screen."),
  commits: [{ repo: app, hash: "afcdcbda" }],
  steps: [
    { id: "form", lane: "screen", name: tr("Ekran logowania", "Sign-in screen"), what: tr("Użytkownik wpisuje e-mail i hasło.", "The user types an e-mail and password."), functions: [{ name: "SignInScreen", repo: app, file: "src/screens/SignInScreen.tsx", does: tr("Pokazuje formularz i błędy.", "Shows the form and errors.") }], risks: [] },
    { id: "check", lane: "frontend", name: tr("Sprawdzenie pól i wysłanie danych do Firebase", "Check the fields and send the data to Firebase"), what: tr("Aplikacja sprawdza, czy pola są wypełnione.", "The app checks that the fields are filled in."), functions: [{ name: "signInWithEmailAndRecoverPreviousSession", repo: app, file: "src/services/auth/sessionRecoveryCoordinator.ts", does: tr("Loguje i zapisuje sesję w telefonie.", "Signs in and saves the session on the phone.") }], risks: [{ problem: tr("Brak sieci w chwili logowania", "No network while signing in"), effect: tr("Kręcące się kółko bez komunikatu", "A spinner with no message"), handled: null }, { problem: tr("Podwójne kliknięcie", "Double click"), effect: tr("Nic, drugie kliknięcie jest pomijane", "Nothing, the second click is ignored"), handled: tr("Przycisk jest blokowany na czas logowania", "The button is disabled while signing in") }] },
    { id: "firebase", lane: "external", name: tr("Firebase sprawdza hasło", "Firebase checks the password"), what: tr("Usługa Google porównuje hasło.", "The Google service compares the password."), functions: [], risks: [{ problem: tr("Za dużo prób", "Too many attempts"), effect: tr("Komunikat o blokadzie", "A lockout message"), handled: tr("Osobny tekst błędu", "Its own error text") }] },
    { id: "error", lane: "screen", name: tr("Komunikat o błędzie", "Error message"), what: tr("Użytkownik widzi, co poprawić.", "The user sees what to correct."), functions: [], risks: [] },
    { id: "profile", lane: "backend", name: tr("Pobranie konta i postępów", "Load the account and progress"), what: tr("Serwer sprawdza token i oddaje postępy.", "The server checks the token and returns the progress."), functions: [{ name: "getAccount", repo: api, file: "src/routes/account.ts", does: tr("Oddaje konto.", "Returns the account.") }], risks: [] },
    { id: "db", lane: "external", name: tr("Baza Firestore", "Firestore database"), what: tr("Przechowuje postępy.", "Stores the progress."), functions: [], risks: [] },
    { id: "today", lane: "screen", name: tr("Ekran Dziś", "Today screen"), what: tr("Użytkownik widzi plan na dziś.", "The user sees today's plan."), functions: [], risks: [] },
  ],
  links: [
    { from: "form", to: "check", data: tr("e-mail i hasło", "e-mail and password"), when: null }, { from: "check", to: "form", data: tr("które pole poprawić", "which field to correct"), when: tr("puste pole", "empty field") }, { from: "check", to: "firebase", data: tr("e-mail i hasło", "e-mail and password"), when: null },
    { from: "firebase", to: "error", data: tr("kod błędu", "error code"), when: tr("złe hasło", "wrong password") }, { from: "firebase", to: "profile", data: tr("token sesji ważny przez godzinę i identyfikator użytkownika", "a session token valid for an hour and the user's ID"), when: null },
    { from: "profile", to: "db", data: tr("identyfikator użytkownika", "user ID"), when: null }, { from: "db", to: "today", data: tr("postępy i plan", "progress and plan"), when: null }, { from: "error", to: "form", data: tr("ponowna próba", "another try"), when: null },
  ],
});

const learning = (hints: string[]) => ({ task: { id: "two-sum-budget", title: tr("Dwa zakupy za cały bon", "Two items for the whole voucher"), topic: "HashMaps", difficulty: "easy", statement: tr("Dostajesz tablicę cen i kwotę bonu. Zwróć indeksy dwóch pozycji.\n\nPrzykład: `[2, 7, 11, 15]`, bon `9` → `[0, 1]`.", "You get an array of prices and the voucher amount. Return the indexes of two items.\n\nExample: `[2, 7, 11, 15]`, voucher `9` → `[0, 1]`."), estimatedMinutes: 20 }, hints, hintCount: 5, code: "function pickTwo(prices, voucher) {\n  \n}", attempts: ["failed", "little_help"], upcoming: null, problems: [] });
const learningReport = (passed: boolean) => ({
  outcome: passed ? "passed" : "failed", output: "",
  cases: [[tr("Przykład z treści", "Example from the text"), true, null], [tr("Para na końcu tablicy", "A pair at the end of the array"), passed, passed ? null : tr("Dla [3, 2, 4] i bonu 6 oczekiwano [1, 2], a wyszło undefined", "For [3, 2, 4] and voucher 6 expected [1, 2], got undefined")], [tr("Dwie takie same ceny", "Two equal prices"), true, null], [tr("Ukryty test 1", "Hidden test 1"), passed, null]].map(([name, ok, message]) => ({ name, hidden: false, passed: ok, message })),
});
export const handlers: Record<string, (params: any) => unknown> = {
  "runtime.status": runtimeStatus,
  "settings.get": () => ({ claudePath: "/Users/someone/.local/bin/claude", approvalMode: "careful", autoMerge: true, dayLimitHours: 8, writeFolders: [], delivery: {}, mailboxes: {}, analytics: {}, language: language(), allowRules: [{ key: "sh:pnpm test", label: tr("polecenie „pnpm test”", "the “pnpm test” command") }] }),
  "workflow.get": () => ({ version: 2, config: { common: { check: { commands: { "/Users/someone/Desktop/Projects/Sprint": ["pnpm check"] } } }, projects: { Fiszki: { title: { format: "{id} {title}" } } } }, versions: [{ version: 2, savedAt: ago(5), note: "Tytuł (Fiszki): zmiana" }, { version: 1, savedAt: ago(900), note: "Polecenia sprawdzające przeniesione z Ustawień" }], guesses: { task: { accepted: 19, total: 21 }, choose: { accepted: 12, total: 20 } } }),
  "workflow.connectors": () => [{ name: "Expo", connected: true, tools: 57, readOnly: 41 }, { name: "Subframe z bardzo długą nazwą łącznika zespołu projektowego", connected: true, tools: 70, readOnly: 30 }, { name: "Google Drive", connected: false, tools: 0, readOnly: 0 }],
  "runs.send": () => ({ run: null }),
  "workflow.try": () => [{ order: "Kontynuuj poprawki interfejsu w aplikacji mobilnej, webowej i w panelu administracyjnym, a potem uporządkuj nazwy w kontraktach i opisz to w sejfie projektu", project: "Fiszki", now: "idzie tak, jak napisane", tried: "lista do wyboru (12)" }, { order: "UI-70", project: "Fiszki", now: "zadanie UI-70", tried: "zadanie UI-70" }],
  "settings.detectClaude": () => ({ candidates: [] }),
  "projects.flows": ({ name }) => ({ folder: "/Users/x/Vaults/Fiszki/Ogólne/Przepływy", flows: name !== "Fiszki" ? [] : [{ id: "logowanie", savedAt: ago(4000), problem: null, changed: ["fiszki/src/services/auth/sessionRecoveryCoordinator.ts"], flow: loginFlow() }, { id: "zakup", savedAt: ago(90), flow: null, problem: "steps.3.lane: Invalid option", changed: null }] }),
  "projects.builds": () => ({ problem: null, builds: [
    { platform: "ios", profile: "release", store: true, version: "1.4.0 (31)", status: "running", createdAt: ago(20), expiresAt: null },
    { platform: "android", profile: "sandbox-with-a-long-profile-name", store: false, version: "1.4.0 (30)", status: "ok", createdAt: ago(2000), expiresAt: ago(-9000) },
  ] }),
  "projects.github": () => [{ name: "frontend", problem: null, fetchedAt: ago(2), ci: [{ workflow: "CI", url: "https://github.com/o/r/actions/runs/1", status: "failed", sha: "0123456789012345678901234567890123456789", runId: 1, createdAt: ago(3) }], prs: [{ number: 12, title: "Dodaj obsługę wariantów zapisu liczb w walidatorze odpowiedzi", url: "https://github.com/o/r/pull/12", draft: false, review: "waiting", checks: "running", headSha: "0123456789012345678901234567890123456789" }] }],
  "repositories.branches": () => ["main", "stage"], "runs.branches": () => ["main", "stage"],
  "repositories.list": () => [repo("r1", "fiszki-frontend-system-design", "/Users/someone/Desktop/Projects/Fiszki/apps/frontend"), repo("r2", "sprint", "/Users/someone/Desktop/Projects/Sprint")],
  "backups.list": () => [{ fileName: "a", kind: "daily", createdAt: ago(600), sizeBytes: 482_000 }, { fileName: "b", kind: "manual", createdAt: ago(3000), sizeBytes: 470_000 }],
  "runs.list": () => runs,
  "speech.speak": () => ({}),
  "speech.stop": () => ({}),
  "speech.status": () => ({ ready: true, missing: null }),
  "notes.agenda": () => ({ sections: [{ title: "Otwarte", status: "aktywny", tasks: [{ text: "Sprawdzić zasady odnowienia domeny — przypomnienie: **2027-03-01**", due: "2027-03-01", path: "Knowledge/Zadania.md", line: 3, raw: "- [ ] Sprawdzić zasady odnowienia domeny" }] }, { title: "Oczekujące", status: "odroczony", tasks: [{ text: "Odpowiedź dostawcy w sprawie nowego cennika, brak nowych informacji od dłuższego czasu i nie ma sensu pytać ponownie przed końcem miesiąca", due: null, path: "Knowledge/Zadania.md", line: 6, raw: "- [ ] Odpowiedź" }] }], plans: [{ path: "Knowledge/Plans/Plan nauki.md", title: "Plan nauki", updated: "2026-12-01", status: "aktywny" }] }),
  "notes.search": ({ query, vault }) => query === "brak" ? [] : vault === "Poranny briefing" ? [{ path: "Poranny briefing/Archiwum/2026-12-18.md", title: "2026-12-18", vault: "Poranny briefing", snippet: "" }, { path: "Poranny briefing/Archiwum/2026-12-17.md", title: "2026-12-17", vault: "Poranny briefing", snippet: "" }] : [{ path: "Fiszki/Ogólne/WORKING_STATE.md", title: "WORKING_STATE", vault: "Fiszki", snippet: "" }, { path: "Knowledge/Start.md", title: "Start — bardzo długa nazwa notatki, która musi się zawinąć albo skrócić", vault: "Knowledge", snippet: "Mapa: codzienne sprawy, myśli, nauka i plany" }],
  "notes.ask": () => ({ answer: "Domena odnawia się 1 marca 2027, a przypomnienie jest ustawione na tydzień wcześniej. Notatki nie mówią, ile kosztuje odnowienie u obecnego dostawcy.", sources: [{ path: "Knowledge/Start.md", title: "Start — bardzo długa nazwa notatki, która musi się zawinąć albo skrócić", vault: "Knowledge" }, { path: "Fiszki/Ogólne/WORKING_STATE.md", title: "WORKING_STATE", vault: "Fiszki" }] }),
  "notes.read": () => ({ path: "Knowledge/Start.md", title: "Start", truncated: false, text: "## Na początek\n\n- **Zadania** — bieżące działania\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n| Wariant | Powód | Koszt utrzymania | Kto decyduje |\n|---|---|---|---|\n| `apps/desktop/src/bardzo/długa/ścieżka/bez/spacji.ts` | działa bez sieci i bez konta, także na działce | żaden | właściciel |\n\n```\npnpm --dir apps/desktop exec vite --config layout-audit/vite.config.ts --mode demo --port 5299 --strictPort --host 127.0.0.1\n```" }),
  "automations.list": () => [
    { id: "morning-briefing", description: "Codzienny poranny raport: dzień właściciela z sejfu Knowledge i krótki przegląd techniczny, wysyłany e-mailem i zapisywany w archiwum.", prompt: "Prepare the owner's daily morning briefing and email it to the owner's own mailbox.\n\nStep 0 - memory of previous briefings.\n\nStep 1 - rules.", changedAt: "2026-12-20T07:00:00.000Z", schedule: { enabled: true, time: "06:30", repeat: "week", days: [1, 2, 3, 4, 5], repositoryId: "r2" }, nextAt: closest("06:30", [1, 2, 3, 4, 5], 1), lastAt: closest("06:30", [1, 2, 3, 4, 5], -1), failure: null },
    { id: "monday-status-report-z-bardzo-dluga-nazwa-zadania", description: "", prompt: "Write the weekly status.", changedAt: "2026-12-15T07:00:00.000Z", schedule: null, nextAt: null, lastAt: null, failure: null },
  ],
  "sessions.list": () => [
    { id: "-work-shop/a1", title: "Naprawa koszyka", cwd: "/Users/demo/work/shop", changedAt: now - 4 * 60_000 },
    { id: "-work-blog/b2", title: "Bardzo długi tytuł sesji, który opisuje przegląd całej dokumentacji projektu i nie mieści się w jednym wierszu", cwd: "/Users/demo/work/blog", changedAt: now - 26 * 3_600_000 },
    { id: "-work-blog/c3", title: null, cwd: null, changedAt: now - 5 * 86_400_000 },
  ],
  "sessions.read": () => ({ earlier: true, messages: [
    { role: "user", text: "Koszyk gubi produkty po odświeżeniu. Znajdź przyczynę." },
    { role: "assistant", text: "Przyczyna: stan koszyka był zapisywany **przed** dodaniem produktu.\n\n- poprawiony zapis w `cart.ts`\n- dopisany test" },
  ] }),
  "automations.save": () => ({}),
  "automations.schedule": () => ({}),
  "notes.vaults": () => ["CommandCenter", "Knowledge", "Fiszki"],
  "notes.meaning": () => ({ indexed: 12, total: 40, state: "working" }),
  "notes.raw": () => ({ path: "Knowledge/Start.md", hash: "h", text: "---\ntype: index\n---\n# Start\n\n- **Zadania** — bieżące działania" }),
  "calendar.reminders": () => [{ id: "m1", title: "Odnowić certyfikat strony: bardzo długa nazwa przypomnienia, która się nie mieści", category: "private", startAt: new Date().setHours(8, 0, 0, 0), endAt: new Date().setHours(8, 0, 0, 0) + 900_000, tz: "Europe/Warsaw", published: null, conflict: null, reminder: { doneAt: null, notifiedAt: null } }],
  "calendar.range": () => {
    const h = (day: number, hour: number) => new Date().setHours(0, 0, 0, 0) + day * 86_400_000 + hour * 3_600_000;
    return {
      blocks: [{ id: "m1", title: "Odnowić certyfikat strony: bardzo długa nazwa przypomnienia, która się nie mieści", category: "private", startAt: h(0, 8), endAt: h(0, 8) + 900_000, tz: "Europe/Warsaw", published: null, conflict: null, reminder: { doneAt: null, notifiedAt: null } }, { id: "b1", title: "Siłownia", category: "private", startAt: h(0, 17), endAt: h(0, 18.5), tz: "Europe/Warsaw", published: null, conflict: null, reminder: null }, { id: "b2", title: "Fiszki: bardzo długa nazwa bloku pracy nad bankiem pytań", category: "work", startAt: h(1, 9), endAt: h(1, 12), tz: "Europe/Warsaw", published: null, conflict: null, reminder: null }],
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
    { name: "Kuźnia", vaultPath: "/Users/x/Vaults/Kuźnia", jobs: [], state: { heading: "Stan w skrócie (2026-11-12)", text: "Prototyp działa lokalnie.", source: "Start.md" }, plan: null, waiting: [ownerMatter], deviceChecks: [], problems: ["Stan z 2026-11-12 jest starszy niż notatki sejfu: ostatnia zmiana 2026-12-04."], repos: [] },
  ],
  "repositories.scratch": () => repo("r0", "Bez projektu", "/Users/someone/scratch"),
  // No events here, so an order opens a run that is already on the list.
  "runs.submit": () => runs.find((r) => r.id === "a10"),
  "runs.get": ({ id }) => ({
    ...runs.find((r) => r.id === id)!, messagesOmitted: 0, approvals: [],
    messages: id === "a10" ? [{ position: 1, turn: 1, kind: "user", text: ownerPrompt({ vaultPath: "/Users/x/Vaults/Kuźnia" }, ownerMatter, "Powinno być zrobione, sprawdź."), toolName: null, toolUseId: null, status: null, createdAt: now }] : [
      { position: 1, turn: 1, kind: "user", text: "Popraw pytania z rozdziału o sieciach i dodaj diagram. Zwróć uwagę na pytania o peering i trasy zdefiniowane przez użytkownika.", toolName: null, toolUseId: null, status: null, createdAt: ago(14) },
      { position: 2, turn: 1, kind: "assistant", text: "Przejrzałem rozdział. Zmieniam trzy pytania i dodaję opis podsieci wraz z przykładem tablicy tras.", toolName: null, toolUseId: null, status: null, createdAt: ago(13) },
      { position: 3, turn: 1, kind: "tool_call", text: "{\"path\":\"chapters/networking/virtual-networks-and-peering-overview.md\"}", toolName: "Read", toolUseId: "t1", status: null, createdAt: ago(13) },
      { position: 4, turn: 1, kind: "tool_result", text: "ok", toolName: null, toolUseId: "t1", status: "ok", createdAt: ago(13) },
      ...[5, 6, 7, 8, 9].flatMap((n) => [
        { position: n * 2, turn: 1, kind: "tool_call", text: JSON.stringify({ command: "sed -n '1,30p' .claude/scripts/lint-vault.py | head -40; python3 -I .claude/scripts/lint-vault.py Knowledge > /tmp/lint-knowledge.txt", description: "Read lint script header and run it" }), toolName: "Bash", toolUseId: `b${n}`, status: null, createdAt: ago(12) },
        { position: n * 2 + 1, turn: 1, kind: "tool_result", text: "#!/usr/bin/env python3 " + "x".repeat(300), toolName: null, toolUseId: `b${n}`, status: n === 7 ? "error" : "ok", createdAt: ago(12) },
      ]),
      { position: 30, turn: 1, kind: "assistant", text: "Knowledge jest **strukturalnie czysty**. Sprawdzam pozostałe sejfy.\n\n**Proponowana kolejność:**\n1. Usunąć scalone gałęzie `work/2026-10-23` i `maintenance/atlas/2026-10-23`.\n2. Sejf `CommandCenter`: zdecydować o trzech osieroconych notatkach w `Projects/Command Center`.\n\n- Niescalona gałąź: `codex/atlas-maintenance-20261021-with-a-very-long-name-that-must-wrap-somewhere`.\n\nNie robię nic bez Twojej zgody.\n\nNiesprawdzone:\n- Wniosek o roli pochodzi ze streszczenia, a nie z dosłownego tekstu strony.\n- Wygląd na telefonie.", toolName: null, toolUseId: null, status: null, createdAt: ago(11) },
      { position: 29, turn: 1, kind: "user", text: "[Kontrola wyniku] Osobna kontrola znalazła braki w tej pracy:\n- Nowa opcja 013 D da się obronić jako poprawna, bo treść pytania nie mówi, gdzie działa aplikacja.\n`chapters/networking/virtual-networks-and-peering-overview.json`, pytanie 013: komunikat zakłada fakt, którego nie ma w pytaniu ani w jego warunkach.\n- Brakuje opisu podsieci.\nNapraw każdy z tych braków; gdzie trzeba, popraw też testy i wpisy w notatkach. Na końcu podsumuj całą pracę, nie tylko tę poprawkę.", toolName: null, toolUseId: null, status: null, createdAt: ago(12) },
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
    id: "ap1", runId: "a1", toolName: "Bash", description: tr("Uruchomienie polecenia w powłoce", "Run a shell command"), inputPreview: "{\"command\":\"pnpm check && pnpm test:e2e --reporter=dot\"}",
    risk: "high", resources: ["pnpm check && pnpm test:e2e --reporter=dot"], requestedAt: ago(2), expiresAt: now + 28 * 60_000, status: "pending", decidedAt: null,
  }],
  "claude.status": claudeStatus, "claude.refresh": claudeStatus,
  "preview.frame": async ({ source }) => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    return source === "ios" ? { seq: 1, image: phoneScreen(), note: null, url: null } : { seq: 1, image: null, note: tr("Nie otwarto jeszcze żadnej strony.", "No page has been opened yet."), url: null };
  },
  "preview.devices": () => [{ udid: "00000000-0000-4000-8000-000000000001", name: "iPhone 17 Pro Max", system: "iOS 27.3", booted: false, selected: false }],
  "images.save": () => ({ path: "/Users/x/pasted/zrzut.png" }), "runs.screenshots": () => [], "runs.results": () => [], "runs.result": () => ({ data: "", next: null }), "runs.saveResult": () => ({ path: "/Users/x/Downloads/film.mp4" }), "runs.context": () => ({ guidance: "You are working inside a run.", files: [], plugins: [] }),
  "system.resources": () => ({ freePercent: 41 }),
  "learning.next": ({ skip }) => skip?.length ? { ...learning([]), task: null, attempts: [], upcoming: new Date(now + 3 * 86_400_000).toLocaleDateString("sv") } : learning([]),
  "learning.hint": () => learning([tr("Dla każdej ceny wiesz dokładnie, jakiej drugiej szukasz.", "For each price you know exactly which other one you are looking for.")]),
  "learning.run": () => learningReport(false),
  "learning.finish": () => ({ grade: "little_help", nextReviewOn: new Date(now + 3 * 86_400_000).toLocaleDateString("sv"), report: learningReport(true) }),
  "learning.progress": () => ({
    topics: [{ topic: "HashMaps", tasks: ["solved", "tried", "new", "new"] }, { topic: "Sliding Window", tasks: ["solved", "solved", "new"] }, { topic: "Stacks", tasks: ["new", "new"] }],
    reviews: [-1, 0, 2, 2, 9].map((days) => new Date(now + days * 86_400_000).toLocaleDateString("sv")),
  }),
  "learning.draft": () => ({}),
  "github.overview": () => ({ readAt: ago(3), projects: [{ name: "Fiszki", repos: [{ name: "frontend", path: "/x", problem: null, fetchedAt: ago(3), ci: [{ workflow: "CI", url: "https://github.com/o/r", status: "failed", sha: "abc", runId: 1, createdAt: ago(3) }], prs: [] }] }] }),
  "usage.daily": () => [[0, 96_000], [1, 71_000], [4, 39_000]].map(([back, tokens]) => ({ day: new Date(now - back! * 86_400_000).toLocaleDateString("sv"), tokens: tokens! })),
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
