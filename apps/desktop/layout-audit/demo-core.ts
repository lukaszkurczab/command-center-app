/** Made-up data for showing the app: two invented projects and nothing from real use. Served by `pnpm demo`. */
import { ago, handlers, invokeWith, job, loginFlow, now, repo, run } from "./mock-core.ts";

type Repository = [id: string, name: string];
const app: Repository = ["r1", "zielnik-app"];
const api: Repository = ["r2", "zielnik-api"];
const web: Repository = ["r3", "trasa-web"];
const projects = "/Users/demo/Projects";

const work = (id: string, [repositoryId, repositoryName]: Repository, title: string, status: string, model: string, queued: number, extra: object = {}) =>
  run(id, title, status, model, queued, { repositoryId, repositoryName, worktreePath: `/Users/demo/Library/Application Support/command-center/worktrees/${repositoryName}-${id}`, ...extra });

const runs = [
  {
    ...work("d1", app, "Przypomnienia o podlewaniu z tygodniowym harmonogramem", "awaiting_approval", "sonnet", 14),
    plan: {
      summary: "Aplikacja ma przypominać o podlewaniu w dni wybrane dla każdej rośliny. Gotowe, gdy testy przechodzą, a powiadomienie przychodzi na symulatorze.", plugins: ["expo@expo"], changed: true,
      steps: [{ title: "Dodać harmonogram do modelu rośliny", status: "done" }, { title: "Zaplanować lokalne powiadomienia", status: "in_progress" }, { title: "Testy i sprawdzenie na symulatorze", status: "pending" }],
    },
  },
  work("d2", web, "Dodaj testy do kalkulatora czasu przejazdu", "queued", "haiku", 6),
  {
    ...work("d3", app, "Eksport listy roślin do PDF", "completed", "opus", 190),
    plan: {
      summary: "Cała lista roślin ma dać się zapisać jako PDF. Gotowe, gdy testy przechodzą.", plugins: [], changed: true,
      steps: [{ title: "Znaleźć menu listy roślin", status: "done" }, { title: "Zbudować PDF z nazwą, gatunkiem i datą podlania", status: "done" }, { title: "Uruchomić testy", status: "done" }],
      review: {
        state: "gaps",
        gaps: ["Eksport pomija rośliny z archiwum, a polecenie mówiło o całej liście. `src/features/export/plantsPdf.ts:5` filtruje `plant.archived === false`."],
        owner: ["Wygląd wydruku na papierze. Trzeba drukarki."],
      },
    },
  },
  work("d4", api, "Przenieś zdjęcia roślin do nowego magazynu plików", "failed", "sonnet", 410, { failureCode: "EXECUTION_FAILED", failureMessage: "exit status 1: brak uprawnień do zasobnika plant-photos-eu" }),
  work("d5", api, "Zaktualizuj opis API po zmianie pola waterEveryDays", "completed", "haiku", 1500),
  {
    ...work("d6", app, "popraw ekran rośliny", "interrupted", "sonnet", 2, { worktreePath: null }),
    plan: {
      summary: "", plugins: [], steps: [],
      ask: {
        question: "Czy chodzi o to zadanie z planu?", model: null, guess: { kind: "task", proposed: 1 },
        tasks: [{ id: "UI-12", title: "Ekran rośliny: historia podlewań", status: "gotowe do startu" }, { id: "UI-14", title: "Ekran rośliny: zdjęcie na całą szerokość", status: "do zrobienia" }],
      },
    },
  },
  work("d7", web, "Uporządkuj nazwy w kontraktach trasy", "completed", "sonnet", 2200),
];

const said = (kind: string, text: string, minutes: number) => ({ turn: 1, kind, text, toolName: null as string | null, toolUseId: null as string | null, status: null as string | null, createdAt: ago(minutes) });
const used = (id: string, toolName: string, input: object, minutes: number) => [
  { ...said("tool_call", JSON.stringify(input), minutes), toolName, toolUseId: id },
  { ...said("tool_result", "ok", minutes), toolUseId: id, status: "ok" },
];
const numbered = (messages: ReturnType<typeof said>[]) => messages.map((message, index) => ({ position: index + 1, ...message }));

const reminders = numbered([
  said("user", "Dodaj przypomnienia o podlewaniu. Każda roślina ma mieć własne dni tygodnia, a powiadomienie ma przychodzić rano.", 14),
  said("assistant", "Czytam model rośliny i miejsce, w którym aplikacja planuje powiadomienia.", 13),
  ...used("t1", "Read", { path: "src/features/plants/plantModel.ts" }, 13),
  ...used("t2", "Edit", { path: "src/features/reminders/schedule.ts" }, 11),
  said("assistant", "Harmonogram jest w modelu rośliny, a `scheduleReminders` planuje powiadomienia na 8:00 w wybrane dni.\n\n**Zostało:**\n1. Uruchomić testy.\n2. Sprawdzić powiadomienie na symulatorze.\n\nDo testów potrzebuję Twojej zgody na polecenie.", 3),
  { ...said("tool_call", JSON.stringify({ command: "pnpm test && pnpm test:e2e --reporter=dot", description: "Run unit and end-to-end tests" }), 2), toolName: "Bash", toolUseId: "t3" },
]);
const exportToPdf = numbered([
  said("user", "Dodaj eksport całej listy roślin do PDF.", 190),
  said("assistant", "Szukam menu listy roślin i sprawdzam, czym aplikacja już drukuje.", 189),
  ...used("t1", "Grep", { pattern: "PlantListMenu", path: "src" }, 189),
  ...used("t2", "Write", { path: "src/features/export/plantsPdf.ts" }, 186),
  ...used("t3", "Edit", { path: "src/features/plants/PlantListMenu.tsx" }, 185),
  said("assistant", "Eksport działa: pozycja **Eksport do PDF** w menu listy tworzy plik z nazwą, gatunkiem i datą ostatniego podlania.\n\n- nowy plik `src/features/export/plantsPdf.ts`\n- test `plantsPdf.test.ts`, 4 przypadki", 182),
  said("system", "zielnik-app: uruchamiam pnpm test…", 181),
  said("system", "zielnik-app: pnpm test: przeszło.", 179),
]);

const jobs = [
  job("j1", "summarize_context", "Log z pnpm check, 214 linii z ostrzeżeniami o zależnościach", "running", 3),
  job("j2", "classify", "Zadanie: popraw eksport PDF po kontroli wyniku", "completed", 60),
  job("j3", "summarize_run", "Wynik pracy: eksport listy roślin do PDF", "completed", 180),
];

const ci = (status: string, minutes: number) => [{ workflow: "CI", url: "https://github.com/demo/zielnik/actions/runs/1", status, sha: "4c1e9a70b2d84f6e9a1c3d5e7f90123456789abc", runId: 1, createdAt: ago(minutes) }];
const commit = (hash: string, hours: number, subject: string) => ({ hash, at: now - hours * 3_600_000, subject });

const demo: typeof handlers = {
  "runs.list": () => runs,
  "runs.get": ({ id }) => ({ ...runs.find((r) => r.id === id)!, messagesOmitted: 0, approvals: [], messages: id === "d1" ? reminders : exportToPdf }),
  "runs.diff": () => ({
    files: [{ path: "src/features/export/plantsPdf.ts", status: "added", additions: 7, deletions: 0 }, { path: "src/features/plants/PlantListMenu.tsx", status: "modified", additions: 1, deletions: 0 }],
    baseCommit: "4c1e9a7", truncated: false,
    vault: { truncated: false, files: [{ path: "Stan.md", status: "modified", additions: 1, deletions: 1 }], patch: "diff --git a/Stan.md b/Stan.md\n@@ -12,2 +12,2 @@\n-- eksport do PDF: do zrobienia\n+- eksport do PDF: gotowy, czeka na kontrolę wyniku\n \n" },
    patch: [
      "diff --git a/src/features/export/plantsPdf.ts b/src/features/export/plantsPdf.ts",
      "@@ -0,0 +1,7 @@",
      "+import { printToFileAsync } from \"expo-print\";",
      "+import type { Plant } from \"../plants/plantModel\";",
      "+",
      "+export async function exportPlants(plants: Plant[]) {",
      "+  const rows = plants.filter((plant) => plant.archived === false).map(row).join(\"\");",
      "+  return printToFileAsync({ html: `<table>${rows}</table>` });",
      "+}",
      "diff --git a/src/features/plants/PlantListMenu.tsx b/src/features/plants/PlantListMenu.tsx",
      "@@ -18,2 +18,3 @@",
      "   <MenuItem title=\"Sortuj\" onPress={onSort} />",
      "+  <MenuItem title=\"Eksport do PDF\" onPress={() => exportPlants(plants)} />",
      "   <MenuItem title=\"Archiwum\" onPress={onArchive} />",
      "",
    ].join("\n"),
  }),
  "jobs.list": () => jobs,
  "jobs.get": ({ id }) => ({ ...(handlers["jobs.get"]!({ id }) as object), ...jobs.find((j) => j.id === id) }),
  "approvals.list": () => [{
    id: "ap1", runId: "d1", toolName: "Bash", description: "Uruchomienie polecenia w powłoce", inputPreview: "{\"command\":\"pnpm test && pnpm test:e2e --reporter=dot\"}",
    risk: "medium", resources: ["pnpm test && pnpm test:e2e --reporter=dot"], requestedAt: ago(2), expiresAt: now + 28 * 60_000, status: "pending", decidedAt: null,
  }],
  "repositories.list": () => [repo(...app, `${projects}/Zielnik/zielnik-app`), repo(...api, `${projects}/Zielnik/zielnik-api`), repo(...web, `${projects}/Trasa/trasa-web`)],
  "settings.get": () => ({ claudePath: "/Users/demo/.local/bin/claude", ollamaModel: "qwen3.5:9b", approvalMode: "careful", autoMerge: true, dayLimitHours: 8, allowRules: [{ key: "sh:pnpm test", label: "polecenie „pnpm test”" }] }),
  "usage.summary": () => [
    { project: "zielnik-app", model: "sonnet", turns: 31, inputTokens: 2_184_000, outputTokens: 212_000, workMs: 5 * 3_600_000 },
    { project: "zielnik-api", model: "haiku", turns: 12, inputTokens: 384_000, outputTokens: 41_000, workMs: 3_600_000 },
    { project: "trasa-web", model: "sonnet", turns: 9, inputTokens: 512_000, outputTokens: 58_000, workMs: 2 * 3_600_000 },
  ],
  "projects.list": () => [
    {
      name: "Zielnik", vaultPath: "/Users/demo/Vaults/Zielnik", waiting: [], jobs: [], deviceChecks: ["UI-09 — powiadomienie o podlewaniu na prawdziwym telefonie"], problems: [],
      state: { heading: "Stan bieżący", text: "**Wersja 0.4** jest na telefonach testowych.\n- przypomnienia o podlewaniu w toku\n- eksport do PDF czeka na poprawkę po kontroli wyniku", source: "Stan.md" },
      plan: {
        updated: "2026-12-21",
        stages: [{ id: "S1", name: "Podstawy: lista i karta rośliny", done: 18, total: 18, active: 0 }, { id: "S2", name: "Przypomnienia i eksport", done: 7, total: 12, active: 2 }, { id: "S3", name: "Wydanie w sklepach", done: 1, total: 9, active: 0 }],
        decisions: [{ id: "O1", question: "Czy przypomnienia mają działać bez konta?", recommendation: "Tak, lokalnie na telefonie (opcja A)", blocks: "UI-15 … UI-17" }],
        blockers: [{ id: "B1", text: "Konto w sklepie czeka na weryfikację.", who: "właściciel" }],
        active: [{ id: "UI-11", title: "Przypomnienia o podlewaniu z tygodniowym harmonogramem", stage: "Przypomnienia i eksport", note: "", details: null }],
        next: [{ id: "UI-12", title: "Ekran rośliny: historia podlewań", stage: "Przypomnienia i eksport", note: "", details: null }],
      },
      repos: [
        { name: "zielnik-app", path: `${projects}/Zielnik/zielnik-app`, branch: "main", uncommitted: 0, unpushed: 1, commits: [commit("4c1e9a70", 3, "UI-10: the plant card shows the last watering date")] },
        { name: "zielnik-api", path: `${projects}/Zielnik/zielnik-api`, branch: "main", uncommitted: 0, unpushed: 0, commits: [commit("b81f02d3", 26, "API-7: rename waterEveryDays and keep the old field for one release")] },
      ],
    },
    {
      name: "Trasa", vaultPath: "/Users/demo/Vaults/Trasa", jobs: [], waiting: ["Wybrać dostawcę map: koszty i limity są w notatce „Mapy — porównanie”."], deviceChecks: [], problems: [], plan: null,
      state: { heading: "Stan w skrócie", text: "Prototyp liczy czas przejazdu dla trzech środków transportu.", source: "Start.md" },
      repos: [{ name: "trasa-web", path: `${projects}/Trasa/trasa-web`, branch: "main", uncommitted: 2, unpushed: 0, commits: [commit("0d9a6e15", 50, "Travel time: count transfers between lines")] }],
    },
  ],
  "projects.flows": ({ name }) => ({
    folder: "/Users/demo/Vaults/Zielnik/Przepływy",
    flows: name !== "Zielnik" ? [] : [{ id: "logowanie", savedAt: ago(4000), problem: null, changed: ["zielnik-app/src/services/auth/sessionRecoveryCoordinator.ts"], flow: loginFlow("zielnik-app", "zielnik-api") }],
  }),
  "projects.github": ({ name }) => name !== "Zielnik" ? [] : [
    { name: "zielnik-app", problem: null, fetchedAt: ago(2), ci: ci("ok", 180), prs: [{ number: 12, title: "Przypomnienia o podlewaniu", url: "https://github.com/demo/zielnik/pull/12", draft: true, review: "waiting", checks: "running", headSha: "4c1e9a70b2d84f6e9a1c3d5e7f90123456789abc" }] },
    { name: "zielnik-api", problem: null, fetchedAt: ago(2), ci: ci("failed", 40), prs: [] },
  ],
  "github.overview": () => ({ readAt: ago(3), projects: [{ name: "Zielnik", repos: [{ name: "zielnik-api", path: `${projects}/Zielnik/zielnik-api`, problem: null, fetchedAt: ago(3), ci: ci("failed", 40), prs: [] }] }] }),
  "workflow.get": () => ({
    version: 3,
    config: { common: { check: { commands: { [`${projects}/Zielnik/zielnik-app`]: ["pnpm check"] } } }, projects: { Zielnik: { title: { format: "{id} {title}" } } } },
    versions: [{ version: 3, savedAt: ago(5), note: "Tytuł (Zielnik): zmiana" }, { version: 2, savedAt: ago(900), note: "Sprawdzenie wyniku: włączone" }, { version: 1, savedAt: ago(4000), note: "Pierwsza wersja" }],
    guesses: { task: { accepted: 19, total: 21 }, choose: { accepted: 12, total: 20 } },
  }),
  "workflow.connectors": () => [{ name: "Expo", connected: true, tools: 57, readOnly: 41 }, { name: "GitHub", connected: true, tools: 34, readOnly: 20 }, { name: "Google Drive", connected: false, tools: 0, readOnly: 0 }],
  "workflow.try": () => [{ order: "dokończ przypomnienia i uruchom testy", project: "Zielnik", now: "zadanie UI-11", tried: "zadanie UI-11" }, { order: "popraw ekran rośliny", project: "Zielnik", now: "idzie tak, jak napisane", tried: "lista do wyboru (2)" }],
  "notes.vaults": () => ["Notatki", "Trasa", "Zielnik"],
  "notes.meaning": () => ({ indexed: 3, total: 3, state: "idle" }),
  "notes.agenda": () => ({
    sections: [
      { title: "Otwarte", status: "aktywny", tasks: [
        { text: "Odnowić domenę aplikacji — przypomnienie: **2027-03-01**", due: "2027-03-01", path: "Notatki/Zadania.md", line: 3, raw: "- [ ] Odnowić domenę aplikacji" },
        { text: "Umówić testerów wersji 0.4", due: null, path: "Notatki/Zadania.md", line: 4, raw: "- [ ] Umówić testerów wersji 0.4" },
      ] },
      { title: "Oczekujące", status: "odroczony", tasks: [{ text: "Odpowiedź drukarni w sprawie próbnego wydruku", due: null, path: "Notatki/Zadania.md", line: 8, raw: "- [ ] Odpowiedź drukarni" }] },
    ],
    plans: [{ path: "Notatki/Plany/Wydanie Zielnika.md", title: "Wydanie Zielnika", updated: "2026-12-18", status: "aktywny" }],
  }),
  "notes.search": ({ vault }) => vault === "Poranny briefing" ? [] : [
    { path: "Zielnik/Stan.md", title: "Stan", vault: "Zielnik", snippet: "Wersja 0.4 jest na telefonach testowych" },
    { path: "Zielnik/Decyzje.md", title: "Decyzje", vault: "Zielnik", snippet: "Przypomnienia działają lokalnie, bez konta" },
    { path: "Notatki/Plany/Wydanie Zielnika.md", title: "Wydanie Zielnika", vault: "Notatki", snippet: "Kolejność: sklep, testerzy, strona" },
  ],
  "notes.read": () => ({ path: "Zielnik/Decyzje.md", title: "Decyzje", truncated: false, text: "## Przypomnienia\n\n- działają **lokalnie na telefonie**, bez konta\n- godzina jest wspólna dla wszystkich roślin\n\n| Wariant | Wybrany | Powód |\n|---|---|---|\n| lokalnie | tak | działa bez sieci |\n| z serwera | nie | wymaga konta |" }),
  "notes.raw": () => ({ path: "Zielnik/Decyzje.md", hash: "h", text: "---\ntype: decyzje\n---\n# Decyzje\n\n## Przypomnienia\n\n- działają lokalnie na telefonie, bez konta" }),
  "calendar.range": ({ from, to }) => {
    const at = (day: number, hour: number) => from + day * 86_400_000 + hour * 3_600_000;
    return {
      blocks: [
        { id: "b1", title: "Zielnik: przypomnienia", category: "work", startAt: at(0, 9), endAt: at(0, 12), tz: "Europe/Warsaw", published: null, conflict: null },
        { id: "b2", title: "Siłownia", category: "private", startAt: at(0, 17), endAt: at(0, 18.5), tz: "Europe/Warsaw", published: null, conflict: null },
        { id: "b3", title: "Trasa: testy kalkulatora", category: "work", startAt: at(1, 9), endAt: at(1, 11), tz: "Europe/Warsaw", published: null, conflict: null },
      ].filter((block) => block.startAt < to),
      events: [{ calendarId: "c", eventId: "e1", title: "Przegląd tygodnia", category: "work", startAt: at(0, 13), endAt: at(0, 13.5), startDate: null, endDate: null }],
      state: { access: "granted", error: null, calendars: [{ id: "c", account: "demo@example.com", name: "Praca", category: "work", selected: true, writable: true, syncedAt: 1 }] },
    };
  },
  "automations.list": () => [
    { id: "poranny-przeglad", description: "Codzienny przegląd: co wymaga decyzji, co Claude skończył od wczoraj i stan CI w projektach.", prompt: "Przygotuj poranny przegląd.\n\n1. Przeczytaj stan projektów w sejfach.\n2. Sprawdź CI i otwarte PR-y.\n3. Zapisz przegląd w sejfie Notatki.", changedAt: "2026-12-20T07:00:00.000Z", schedule: { enabled: true, time: "06:30", repeat: "week", days: [1, 2, 3, 4, 5], repositoryId: "r1" }, nextAt: new Date(now + 9 * 3_600_000).toISOString(), lastAt: new Date(now - 15 * 3_600_000).toISOString(), failure: null },
    { id: "tygodniowy-raport", description: "W poniedziałek: co zostało zrobione w zeszłym tygodniu i co jest następne.", prompt: "Napisz raport z tygodnia na podstawie planów projektów i historii gita.", changedAt: "2026-12-15T07:00:00.000Z", schedule: { enabled: true, time: "08:00", repeat: "week", days: [1], repositoryId: "r1" }, nextAt: new Date(now + 5 * 86_400_000).toISOString(), lastAt: new Date(now - 2 * 86_400_000).toISOString(), failure: null },
  ],
};

export const invoke = invokeWith({ ...handlers, ...demo });
