// Measures the rendered layout of the real UI against a fake host: text that spills out of its box, text outside its container
// and unreadable contrast. It opens no window and shows nothing on screen. Run with `pnpm audit:layout`.
// With `--shots` (`pnpm demo:shots`) it measures nothing: it saves pictures of the demo data to docs/screenshots.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "playwright-core";
import { language, setLanguage, tr } from "../packages/contracts/src/lang.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const desktop = join(root, "apps/desktop");
/** `--en` goes through the same screens in English. `CC_AUDIT_PORT` lets two runs go side by side. */
if (process.argv.includes("--en")) setLanguage("en");
const url = `http://127.0.0.1:${process.env["CC_AUDIT_PORT"] ?? 5190}/?lang=${language()}`;
const probe = readFileSync(join(desktop, "layout-audit/probe.js"), "utf8");
const shots = process.argv.includes("--shots");

interface Issues {
  spill: { where: string; text: string; by: number }[];
  exceeds: { where: string; inside: string; text: string; by: number }[];
  contrast: { where: string; text: string; ratio: number; need: number }[];
  truncated: { where: string; text: string; by: number; titled: boolean }[];
}

function findChromium(): string {
  const fromEnv = process.env["CC_AUDIT_CHROMIUM"];
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  if (existsSync(chrome)) return chrome;
  const cache = join(homedir(), "Library/Caches/ms-playwright");
  const shells = existsSync(cache) ? readdirSync(cache).filter((d) => d.startsWith("chromium_headless_shell-")).sort().reverse() : [];
  for (const dir of shells) {
    for (const arch of ["chrome-headless-shell-mac-arm64", "chrome-headless-shell-mac-x64"]) {
      const candidate = join(cache, dir, arch, "chrome-headless-shell");
      if (existsSync(candidate)) return candidate;
    }
  }
  throw new Error("No headless Chromium found. Set CC_AUDIT_CHROMIUM, or run: npx playwright-core install chromium-headless-shell");
}

async function startServer(): Promise<ChildProcess> {
  const child = spawn("pnpm", ["exec", "vite", "--config", "layout-audit/vite.config.ts", ...(shots ? ["--mode", "demo"] : [])], { cwd: desktop, stdio: "ignore", detached: true });
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(url)).ok) return child;
    } catch { /* not up yet */ }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  stop(child);
  throw new Error("The preview server did not start.");
}

function stop(child: ChildProcess) {
  if (child.pid) {
    try { process.kill(-child.pid); } catch { /* already gone */ }
  }
}

const click = async (page: Page, selector: string) => {
  const target = page.locator(selector).first();
  if (await target.count()) await target.click();
};

/** A tab of a run's panels, also when it waits in the menu of those that did not fit. */
const openTab = async (page: Page, title: string) => {
  const tab = page.getByRole("tab", { name: title });
  if (await tab.count()) return tab.click();
  await page.getByRole("button", { name: tr("Więcej zakładek", "More tabs") }).click();
  await page.locator(".dock-menu:popover-open").getByRole("button", { name: title }).click();
};

/** The app opened again with some of the host's answers changed for this page only. */
const openWith = async (page: Page, answers: string, view: string) => {
  await page.route("**/mock-core.ts*", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replace("export const invoke = ", `${answers}\nexport const invoke = `) });
  });
  await page.goto(url);
  await page.waitForSelector(".activity");
  await page.getByRole("button", { name: view, exact: true }).click();
};
const openFlows = async (page: Page, answers: string) => {
  await openWith(page, answers, "Workflow");
  await page.getByRole("radio", { name: tr("Aplikacje", "Apps") }).click();
};
const openAutomations = (page: Page, answers = "") => openWith(page, answers, tr("Automatyzacje", "Automations"));
const openTask = async (page: Page, name: string, answers = "") => {
  await openAutomations(page, answers);
  await page.locator(".auto-week button", { hasText: name }).click();
};
/** The Sessions screen with some answers changed. */
const openSessions = (page: Page, answers = "") => openWith(page, answers, tr("Sesje", "Sessions"));
/** Coming back to the screen reads it again, now with the later answers. */
const comeBack = async (page: Page) => { await page.evaluate("window.later = true"); for (const view of [tr("Wiedza", "Knowledge"), tr("Sesje", "Sessions")]) await page.getByRole("button", { name: view, exact: true }).click(); };
/** The host answers until the page is told that it is later. */
const failsLater = (method: string) => `{ const read = handlers["${method}"]; handlers["${method}"] = (p) => { if (window.later) throw new Error("Nie można odczytać katalogu"); return read(p); }; }`;
/** The calendar with some of its fields changed. */
const calendarWith = (fields: string) => `{ const read = handlers["calendar.range"]; handlers["calendar.range"] = (p) => ({ ...read(p), ${fields} }); }`;
/** The settings with some of their fields changed. */
const settingsWith = (fields: string) => `{ const read = handlers["settings.get"]; handlers["settings.get"] = () => ({ ...read({}), ${fields} }); }`;
/** The first of the tasks with some of its fields changed. */
const firstTask = (fields: string) => `{ const list = handlers["automations.list"]; handlers["automations.list"] = () => { const [first, ...rest] = list(); return [{ ...first, ${fields} }, ...rest]; }; }`;

/** One scenario = a way to put the app into a state worth measuring. */
const scenarios: { name: string; setup: (page: Page) => Promise<void> }[] = [
  { name: "Dziś", setup: async () => {} },
  { name: "Dziś / kalendarz niepołączony", setup: async (page) => { await openWith(page, calendarWith(`blocks: [], events: [], state: { access: "notDetermined", error: null, calendars: [] }`), tr("Dziś", "Today")); await page.locator(".view[data-view='home']").getByText(tr("Kalendarz nie jest połączony.", "The calendar is not connected.")).waitFor(); } },
  {
    name: "Praca",
    setup: async (page) => {
      await page.getByRole("button", { name: tr("Praca", "Work"), exact: true }).click();
      await click(page, ".run-item");
      await click(page, `button[aria-label='${tr("Wczytaj zmiany", "Load changes")}']`);
    },
  },
  {
    name: "Praca / zmiany na boku",
    setup: async (page) => {
      await page.getByRole("button", { name: tr("Praca", "Work"), exact: true }).click();
      await click(page, ".run-item");
      await click(page, `button[aria-label='${tr("Wczytaj zmiany", "Load changes")}']`);
      // Drag the changes to the side, where they share the column with the details as tabs.
      const tab = page.getByRole("tab", { name: tr("Zmiany", "Changes") });
      if (await tab.count()) await tab.dragTo(page.locator("[data-dock='side']"));
    },
  },
  {
    name: "Praca / braki po kontroli",
    setup: async (page) => {
      await page.getByRole("button", { name: tr("Praca", "Work"), exact: true }).click();
      await click(page, `.run-item:has-text('Przepisz walidator')`);
      await page.getByText(tr("Są braki, więc praca nie jest gotowa:", "There are gaps, so the work is not finished:")).waitFor({ state: "attached" });
      await page.getByRole("tab", { name: tr("Zmiany", "Changes") }).click();
    },
  },
  { name: "Praca / pytanie przed startem", setup: async (page) => { await page.getByRole("button", { name: tr("Praca", "Work"), exact: true }).click(); await click(page, `.run-item:has-text('popraw wyniki')`); await page.getByLabel(tr("Zadanie z planu", "Task from the plan")).waitFor(); } },
  {
    name: "Praca / menu wątku",
    setup: async (page) => {
      await page.getByRole("button", { name: tr("Praca", "Work"), exact: true }).click();
      await page.locator(".run-row", { hasText: "Przepisz walidator" }).hover();
      await page.locator(".run-row", { hasText: "Przepisz walidator" }).locator(".run-dots").click();
      await page.getByRole("button", { name: tr("Usuń wątek", "Delete task") }).click();
    },
  },
  { name: "Praca / nowe", setup: async (page) => { await page.getByRole("button", { name: tr("Praca", "Work"), exact: true }).click(); await click(page, `button:has-text('${tr("Nowe zadanie", "New task")}'), button[aria-label='${tr("Nowe zadanie", "New task")}']`); } },
  {
    name: "Praca / schowane panele",
    setup: async (page) => {
      await page.getByRole("button", { name: tr("Praca", "Work"), exact: true }).click();
      for (const key of ["Control+B", "Control+L", "Control+I"]) await page.keyboard.press(key);
    },
  },
  ...[["Symulator", "Simulator"], ["Przeglądarka", "Browser"], ["Artefakty", "Artifacts"]].map(([tab, english]) => ({
    name: `Praca / ${tab!.toLowerCase()}`,
    setup: async (page: Page) => { await page.getByRole("button", { name: tr("Praca", "Work"), exact: true }).click(); await click(page, ".run-item"); await openTab(page, tr(tab!, english!)); },
  })),
  { name: "Nauka", setup: async (page) => { await page.getByRole("button", { name: tr("Nauka", "Learning"), exact: true }).click(); await page.locator(".code-editor .cm-editor").waitFor(); } },
  {
    name: "Nauka / testy i notatka",
    setup: async (page) => {
      await page.getByRole("button", { name: tr("Nauka", "Learning"), exact: true }).click();
      await page.getByRole("button", { name: tr("Podpowiedź 1 z 5", "Hint 1 of 5") }).click();
      await page.getByRole("button", { name: tr("Uruchom testy", "Run tests") }).click();
      await page.getByText(tr("Notatka do próby", "Notes on this attempt")).click();
      await page.getByText(tr("Nie wszystkie testy przechodzą.", "Some tests are failing.")).waitFor();
    },
  },
  { name: "Nauka / wynik", setup: async (page) => { await page.getByRole("button", { name: tr("Nauka", "Learning"), exact: true }).click(); await page.getByRole("button", { name: tr("Zakończ próbę", "Finish attempt") }).click(); await page.getByRole("button", { name: tr("Następne zadanie", "Next exercise") }).waitFor(); } },
  { name: "Nauka / bez zadania", setup: async (page) => { await page.getByRole("button", { name: tr("Nauka", "Learning"), exact: true }).click(); await page.getByRole("button", { name: tr("Inne zadanie", "Another exercise") }).click(); await page.getByRole("button", { name: tr("Wróć do pominiętych", "Go back to the skipped ones") }).waitFor(); } },
  { name: "Projekty", setup: async (page) => { await page.getByRole("button", { name: tr("Projekty", "Projects"), exact: true }).click(); } },
  ...[["Poczta", "Mail"], ["Analityka", "Analytics"]].map(([tab, english]) => ({ name: `Projekty / ${tab!.toLowerCase()}`, setup: async (page: Page) => { await page.getByRole("button", { name: tr("Projekty", "Projects"), exact: true }).click(); await page.getByRole("radio", { name: tr(tab!, english!) }).click(); } })),
  { name: "Projekty / odpowiedź", setup: async (page) => { await page.getByRole("button", { name: tr("Projekty", "Projects"), exact: true }).click(); await click(page, `.proj-nav li button:has-text('Kuźnia')`); await click(page, `button[aria-label^='${tr("Odpowiedz:", "Reply:")}']`); } },
  { name: "Projekty / przekazana odpowiedź", setup: async (page) => { await page.getByRole("button", { name: tr("Projekty", "Projects"), exact: true }).click(); await click(page, `.proj-nav li button:has-text('Kuźnia')`); await click(page, `button[aria-label^='${tr("Odpowiedz:", "Reply:")}']`); await page.locator(".work .follow textarea").fill("Powinno być zrobione, sprawdź."); await click(page, ".work .follow button[type=submit]"); await page.locator(".work .transcript .mine").waitFor({ timeout: 5000 }); } },
  { name: "Praca / wybór z planu", setup: async (page) => { await page.getByRole("button", { name: tr("Praca", "Work"), exact: true }).click(); await click(page, `button:has-text('${tr("Nowe zadanie", "New task")}'), button[aria-label='${tr("Nowe zadanie", "New task")}']`); await click(page, ".plan-picks summary"); } },
  { name: "Plan", setup: async (page) => { await page.locator(`button[aria-label='${"Plan"}']`).click(); } },
  { name: "Plan / tylko całodniowe", setup: async (page) => { await openWith(page, `handlers["calendar.reminders"] = () => []; { const read = handlers["notes.agenda"]; handlers["notes.agenda"] = (p) => ({ ...read(p), sections: [] }); } ${calendarWith(`blocks: [], events: [{ calendarId: "c", eventId: "d1", title: "Konferencja o projektowaniu aplikacji", category: "work", startAt: 0, endAt: 0, startDate: "2020-01-01", endDate: "2999-01-01" }]`)}`, "Plan"); await page.locator(".view[data-view='plan'] .lead").getByText("Konferencja o projektowaniu").waitFor(); } },
  { name: "Plan / przypomnienie", setup: async (page) => { await page.locator(`button[aria-label='${"Plan"}']`).click(); await click(page, `button:has-text('${tr("Nowe przypomnienie", "New reminder")}')`); } },
  { name: "Plan / wpis", setup: async (page) => { await page.locator(`button[aria-label='${"Plan"}']`).click(); await click(page, `.view[data-view='plan'] .lead button:has-text('${tr("Otwórz", "Open")}')`); } },
  { name: "Plan / dzień", setup: async (page) => { await page.locator(`button[aria-label='${"Plan"}']`).click(); await click(page, `button:text-is('${tr("Dzień", "Day")}')`); await click(page, ".view[data-view='plan'] section.fold summary"); } },
  {
    name: "Plan / wybór daty",
    setup: async (page) => {
      await page.locator(`button[aria-label='${"Plan"}']`).click();
      await page.locator(".cal-bar .date-pick").click();
      await page.getByRole("button", { name: tr("Rok później", "Next year") }).click();
      await page.locator(".date-months button:visible").first().click();
    },
  },
  { name: "Wiedza", setup: async (page) => { await page.getByRole("button", { name: tr("Wiedza", "Knowledge"), exact: true }).click(); await page.locator(".note-cards li").first().waitFor(); } },
  ...[["wyniki", "tekst", ".note-cards[data-results]"], ["brak wyników", "brak", `text=${tr("nie pasuje do „brak”", "matches “brak”")}`]].map(([name, words, shown]) => ({
    name: `Wiedza / ${name}`,
    setup: async (page: Page) => { await page.getByRole("button", { name: tr("Wiedza", "Knowledge"), exact: true }).click(); await page.getByLabel(tr("Szukaj w notatkach", "Search notes")).fill(words!); await page.locator(shown!).waitFor(); },
  })),
  { name: "Wiedza / odpowiedź", setup: async (page) => { await page.getByRole("button", { name: tr("Wiedza", "Knowledge"), exact: true }).click(); await page.getByLabel(tr("Szukaj w notatkach", "Search notes")).fill("Kiedy odnawia się domena?"); await click(page, `button:has-text('${tr("Zapytaj notatki", "Ask the notes")}')`); await page.locator(".note-answer .note-cards").waitFor(); } },
  { name: "Wiedza / notatka", setup: async (page) => { await page.getByRole("button", { name: tr("Wiedza", "Knowledge"), exact: true }).click(); await click(page, ".view[data-view='knowledge'] .note-cards li button"); await page.locator(".page .md").waitFor(); } },
  { name: "Plan / listy", setup: async (page) => { await page.locator(`button[aria-label='${"Plan"}']`).click(); await click(page, `button:has-text('${tr("Zadania i plany", "Tasks and plans")}')`); } },
  { name: "Wiedza / edycja", setup: async (page) => { await page.getByRole("button", { name: tr("Wiedza", "Knowledge"), exact: true }).click(); await click(page, ".view[data-view='knowledge'] .note-cards li button"); await page.locator(".page .md").waitFor(); await click(page, `button:has-text('${tr("Edytuj lub usuń", "Edit or delete")}')`); await page.locator(".note-editor").waitFor(); } },
  { name: "Wiedza / nowa notatka", setup: async (page) => { await page.getByRole("button", { name: tr("Wiedza", "Knowledge"), exact: true }).click(); await click(page, `button:has-text('${tr("Nowa notatka", "New note")}')`); await page.getByText(tr("W którym projekcie ma się znaleźć?", "Which project should it go to?")).waitFor(); } },
  { name: "Wiedza / treść nowej notatki", setup: async (page) => { await page.getByRole("button", { name: tr("Wiedza", "Knowledge"), exact: true }).click(); await click(page, `button:has-text('${tr("Nowa notatka", "New note")}')`); await click(page, ".project-body .note-cards button"); await page.locator(".note-editor").waitFor(); } },
  { name: "Automatyzacje", setup: async (page) => { await openAutomations(page); await page.locator(".auto-week").waitFor(); } },
  { name: "Automatyzacje / nieudany start", setup: async (page) => { await openAutomations(page, firstTask(`failure: "ENOENT: /Users/someone/Desktop/Projects/Sprint/bardzo-dluga-sciezka-bez-spacji"`)); await page.getByRole("button", { name: tr("Uruchom teraz", "Run now") }).waitFor(); } },
  { name: "Automatyzacje / nic nie ruszy samo", setup: async (page) => { await openAutomations(page, firstTask("nextAt: null, schedule: { ...first.schedule, enabled: false }")); await page.getByText(tr("Nic nie ruszy samo", "Nothing will start by itself")).waitFor(); } },
  { name: "Automatyzacje / brak zadań", setup: async (page) => { await openAutomations(page, `handlers["automations.list"] = () => [];`); await page.getByText(tr("Nie ma zaplanowanych zadań", "There are no scheduled tasks")).waitFor(); } },
  { name: "Automatyzacje / wczytywanie", setup: async (page) => { await openAutomations(page, `handlers["automations.list"] = () => new Promise(() => {});`); await page.locator(".view[data-view='automations']").getByText(tr("Czytam zadania", "Loading tasks")).waitFor(); } },
  { name: "Automatyzacje / błędy odczytu", setup: async (page) => { await openAutomations(page, `handlers["automations.list"] = handlers["projects.list"] = () => { throw new Error("Nie można odczytać katalogu"); };`); await page.getByText(tr("Nie udało się odczytać zadań", "The tasks could not be read")).waitFor(); } },
  {
    name: "Automatyzacje / zadanie",
    setup: async (page) => {
      await openTask(page, "Morning briefing");
      await page.locator(".page .md").waitFor();
      await page.locator(".autos summary").click();
      await page.getByLabel(tr("Instrukcja zadania", "Task instructions")).fill("Prepare the briefing.");
    },
  },
  {
    name: "Automatyzacje / dni niewybrane",
    setup: async (page) => { await openTask(page, "Monday status"); await page.locator(".schedule-when select").first().selectOption("month"); await page.getByText(tr("wybierz dni", "choose the days")).waitFor(); },
  },
  { name: "Automatyzacje / bez repozytorium", setup: async (page) => { await openTask(page, "Monday status", `handlers["repositories.list"] = () => [];`); await page.getByText(tr("podłącz najpierw repozytorium", "first connect a repository")).waitFor(); } },
  { name: "Automatyzacje / puste archiwum", setup: async (page) => { await openTask(page, "Morning briefing", `handlers["notes.search"] = () => [];`); await page.getByText(tr("Nie ma jeszcze zapisanych", "There are no saved briefings yet")).waitFor(); } },
  { name: "Automatyzacje / błąd archiwum", setup: async (page) => { await openTask(page, "Morning briefing", `handlers["notes.search"] = () => { throw new Error("Nie można odczytać archiwum"); };`); await page.locator(".page .error").waitFor(); } },
  { name: "Automatyzacje / zlecenie", setup: async (page) => { await openAutomations(page); await page.locator(".note-cards button", { hasText: "Sprzątanie atlasu" }).click(); await page.locator(".autos summary").click(); } },
  { name: "Sesje", setup: async (page) => { await page.getByRole("button", { name: tr("Sesje", "Sessions"), exact: true }).click(); await page.locator(".view[data-view='sessions'] .transcript li").first().waitFor(); } },
  { name: "Sesje / filtr bez wyniku", setup: async (page) => { await openSessions(page); await page.getByLabel(tr("Szukaj sesji", "Search sessions")).fill("nie ma takiej"); await page.getByText(tr("Nic nie pasuje.", "Nothing matches.")).waitFor(); await page.getByRole("heading", { name: "Naprawa koszyka" }).waitFor(); } },
  { name: "Sesje / długi tytuł", setup: async (page) => { await openSessions(page); await page.locator(".sessions .note-cards button", { hasText: "Bardzo długi tytuł" }).click(); await page.locator(".sessions .transcript li").first().waitFor(); } },
  { name: "Sesje / bez tytułu i folderu", setup: async (page) => { await openSessions(page); await page.locator(".sessions .note-cards button", { hasText: tr("Bez tytułu", "Untitled") }).click(); await page.getByRole("heading", { name: tr("Bez tytułu", "Untitled") }).waitFor(); } },
  { name: "Sesje / bez wiadomości", setup: async (page) => { await openSessions(page, `handlers["sessions.read"] = () => ({ messages: [], earlier: false });`); await page.getByText(tr("nie ma wiadomości do pokazania", "has no messages to show")).waitFor(); } },
  { name: "Sesje / brak sesji", setup: async (page) => { await openSessions(page, `handlers["sessions.list"] = () => [];`); await page.getByText(tr("Od 14 dni nie było żadnej sesji", "No sessions in the last 14 days")).waitFor(); } },
  { name: "Sesje / wczytywanie listy", setup: async (page) => { await openSessions(page, `handlers["sessions.list"] = () => new Promise(() => {});`); await page.getByText(tr("Czytam sesje…", "Loading sessions…")).waitFor(); } },
  { name: "Sesje / wczytywanie rozmowy", setup: async (page) => { await openSessions(page, `handlers["sessions.read"] = () => new Promise(() => {});`); await page.getByText(tr("Czytam rozmowę…", "Loading the conversation…")).waitFor(); } },
  { name: "Sesje / błąd listy", setup: async (page) => { await openSessions(page, `handlers["sessions.list"] = () => { throw new Error("Nie można odczytać katalogu"); };`); await page.getByText(tr("Nie udało się odczytać sesji", "The sessions could not be read")).waitFor(); } },
  { name: "Sesje / błąd rozmowy", setup: async (page) => { await openSessions(page, `handlers["sessions.read"] = () => { throw new Error("Nie można odczytać pliku"); };`); await page.getByText(tr("Nie udało się odczytać rozmowy", "The conversation could not be read")).waitFor(); } },
  { name: "Sesje / błędy przy starszych danych", setup: async (page) => { await openSessions(page, failsLater("sessions.list") + failsLater("sessions.read")); await page.locator(".sessions .transcript li").first().waitFor(); await comeBack(page); await page.getByText(tr("Lista może być nieaktualna", "The list may be out of date")).waitFor(); await page.getByText(tr("Rozmowa może być nieaktualna", "The conversation may be out of date")).waitFor(); } },
  {
    name: "Sesje / czytana wiadomość zostaje na miejscu",
    setup: async (page) => {
      // The conversation is the last 8 messages: later two come at the end and two drop off the start.
      await openSessions(page, `{ const list = handlers["sessions.list"]; handlers["sessions.list"] = () => list().map((s, i) => i || !window.later ? s : { ...s, changedAt: s.changedAt + 1000 });
        handlers["sessions.read"] = () => { const from = window.later ? 2 : 0; return { earlier: true, messages: Array.from({ length: 8 }, (_, i) => ({ role: (from + i) % 2 ? "assistant" : "user", text: ("Wiadomość " + (from + i) + ". ").repeat((from + i) % 2 ? 90 : 3) })) }; }; }`);
      const top = (text: string) => page.locator(".sessions .transcript li", { hasText: text }).evaluate((li) => li.getBoundingClientRect().top - li.closest(".page")!.getBoundingClientRect().top);
      await page.locator(".sessions .transcript li").first().waitFor();
      if (await page.getByRole("button", { name: tr("Ostatnia wiadomość", "Latest message") }).count()) throw new Error("The conversation does not open on its last message.");
      await page.locator(".sessions .page").evaluate((box) => { box.scrollTop -= 500; });
      await page.waitForTimeout(100);
      const before = await top("Wiadomość 5.");
      await comeBack(page);
      await page.locator(".sessions .transcript li", { hasText: "Wiadomość 9." }).waitFor();
      if (Math.abs((await top("Wiadomość 5.")) - before) > 2) throw new Error("The message being read moved when the session was read again.");
      await page.getByRole("button", { name: tr("Ostatnia wiadomość", "Latest message") }).click();
      await page.getByRole("button", { name: tr("Ostatnia wiadomość", "Latest message") }).waitFor({ state: "detached" });
    },
  },
  { name: "Workflow", setup: async (page) => { await page.getByRole("button", { name: "Workflow", exact: true }).click(); } },
  {
    name: "Workflow / rozpoznanie",
    setup: async (page) => {
      await page.getByRole("button", { name: "Workflow", exact: true }).click();
      await page.locator("#wf-recognize").click();
      await page.getByRole("button", { name: tr("Usuń „dokończ”", "Remove “dokończ”") }).first().click();
      await page.locator(".wf-panel button:visible", { hasText: tr("Wypróbuj", "Try it") }).click();
      await page.locator(".trials summary").click();
    },
  },
  { name: "Workflow / sprawdzenie wyłączone", setup: async (page) => { await page.getByRole("button", { name: "Workflow", exact: true }).click(); await page.locator("#wf-check").click(); await page.locator(".wf-panel [role='switch']:visible").first().click(); } },
  { name: "Workflow / łączniki", setup: async (page) => { await page.getByRole("button", { name: "Workflow", exact: true }).click(); await page.locator("#wf-plugins").click(); await page.locator(".wf-connectors label").first().waitFor(); } },
  { name: "Workflow / historia", setup: async (page) => { await page.getByRole("button", { name: "Workflow", exact: true }).click(); await page.locator("#wf-history").click(); } },
  {
    name: "Workflow / przepływ aplikacji",
    setup: async (page) => {
      await page.getByRole("button", { name: "Workflow", exact: true }).click();
      await page.getByRole("radio", { name: tr("Aplikacje", "Apps") }).click();
      await page.locator("#fl-check").waitFor();
    },
  },
  {
    name: "Workflow / kółko myszy",
    setup: async (page) => {
      await page.getByRole("button", { name: "Workflow", exact: true }).click();
      await page.getByRole("radio", { name: tr("Aplikacje", "Apps") }).click();
      const tile = page.locator("#fl-form");
      const before = (await tile.boundingBox())!;
      await page.mouse.move(before.x + 40, before.y + 40);
      await page.mouse.wheel(0, -100);
      await page.waitForTimeout(100);
      if ((await tile.boundingBox())!.width <= before.width) throw new Error("The wheel does not zoom the canvas.");
    },
  },
  { name: "Workflow / krok przepływu", setup: async (page) => { await page.getByRole("button", { name: "Workflow", exact: true }).click(); await page.getByRole("radio", { name: tr("Aplikacje", "Apps") }).click(); await page.locator("#fl-check").click(); } },
  { name: "Workflow / nowy przepływ", setup: async (page) => { await page.getByRole("button", { name: "Workflow", exact: true }).click(); await page.getByRole("radio", { name: tr("Aplikacje", "Apps") }).click(); await page.getByRole("button", { name: tr("Nowy przepływ", "New flow") }).click(); } },
  {
    name: "Workflow / niezapisane zmiany",
    setup: async (page) => {
      await page.getByRole("button", { name: "Workflow", exact: true }).click();
      await page.locator("#wf-check").click();
      await page.locator(".wf-panel [role='switch']:visible").first().click();
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: tr("Wróć do zmian", "Back to changes") }).waitFor();
    },
  },
  { name: "Workflow / ustawienia projektu", setup: async (page) => { await page.getByRole("button", { name: "Workflow", exact: true }).click(); await page.getByLabel(tr("Ustawienia dla", "Settings for")).selectOption("Fiszki"); await page.locator("#wf-title [data-tone='changed']").waitFor(); } },
  { name: "Workflow / nieczytelny przepływ", setup: async (page) => { await page.getByRole("button", { name: "Workflow", exact: true }).click(); await page.getByRole("radio", { name: tr("Aplikacje", "Apps") }).click(); await page.locator(".wf-bar select:visible").nth(1).selectOption("zakup"); await page.getByRole("heading", { name: tr("Nie da się pokazać", "can't be shown") }).waitFor(); } },
  { name: "Workflow / projekt bez przepływów", setup: async (page) => { await openFlows(page, `handlers["projects.flows"] = () => ({ folder: "/x", flows: [] });`); await page.getByRole("heading", { name: tr("Ten projekt nie ma jeszcze przepływów", "This project has no flows yet") }).waitFor(); } },
  { name: "Workflow / praca nad tym przepływem czeka", setup: async (page) => { await openFlows(page, `runs.push(run("f1", "Przepływ: Logowanie", "awaiting_approval", "sonnet", 3, { repositoryName: "fiszki" }));`); await page.locator(".wf-head .lead", { has: page.getByRole("heading", { name: tr("Logowanie", "Sign-in"), exact: true }) }).getByRole("button", { name: tr("Otwórz pracę", "Open task") }).waitFor(); } },
  { name: "Workflow / praca nad innym przepływem czeka", setup: async (page) => { await openFlows(page, `runs.push(run("f1", "Przepływ: Zakup abonamentu z kodem rabatowym i potwierdzeniem w banku", "awaiting_approval", "sonnet", 3, { repositoryName: "fiszki" }));`); await page.locator(".wf-others").getByRole("button", { name: /Zakup abonamentu/ }).waitFor(); await page.getByRole("heading", { name: tr("Logowanie", "Sign-in"), exact: true }).waitFor(); } },
  { name: "Ustawienia", setup: async (page) => { await page.getByRole("button", { name: tr("Ustawienia", "Settings"), exact: true }).click(); } },
  { name: "Ustawienia / tryb zaufany", setup: async (page) => { await openWith(page, settingsWith(`approvalMode: "trusted"`), tr("Ustawienia", "Settings")); await page.getByRole("heading", { name: tr("Claude robi prawie wszystko sam", "Claude does almost everything on its own") }).waitFor(); await page.getByText(tr("Dokładny opis trybów", "Exact description of the modes")).click(); } },
  { name: "Ustawienia / tryb auto", setup: async (page) => { await openWith(page, settingsWith(`approvalMode: "auto"`), tr("Ustawienia", "Settings")); await page.getByRole("heading", { name: tr("O poleceniach decyduje filtr Claude", "Claude's filter decides about commands") }).waitFor(); } },
  { name: "Ustawienia / czyta", setup: async (page) => { await openWith(page, `for (const m of ["settings.get", "repositories.list", "backups.list", "system.resources"]) handlers[m] = () => new Promise(() => {});`, tr("Ustawienia", "Settings")); await page.getByRole("heading", { name: tr("Czytam ustawienia…", "Loading settings…") }).waitFor(); } },
  { name: "Ustawienia / nie da się odczytać", setup: async (page) => { await openWith(page, `for (const m of ["settings.get", "repositories.list", "backups.list", "system.resources"]) handlers[m] = () => { throw new Error("Usługa nie odpowiada"); };`, tr("Ustawienia", "Settings")); await page.getByRole("heading", { name: tr("Nie udało się odczytać ustawień", "The settings could not be read") }).waitFor(); } },
  { name: "Ustawienia / nic jeszcze nie ma", setup: async (page) => { await openWith(page, `${settingsWith(`allowRules: [], claudePath: null`)} for (const m of ["repositories.list", "backups.list"]) handlers[m] = () => [];`, tr("Ustawienia", "Settings")); await page.getByRole("heading", { name: tr("Nie ma jeszcze żadnej kopii zapasowej", "There is no backup yet") }).waitFor(); } },
  { name: "Ustawienia / Claude niedostępny", setup: async (page) => { await openWith(page, `{ const read = handlers["claude.status"]; handlers["claude.status"] = (p) => { const s = read(p); return { ...s, provider: { ...s.provider, status: "disconnected", version: null, reason: "not_installed" } }; }; }`, tr("Ustawienia", "Settings")); await page.getByRole("heading", { name: tr("Claude Code jest niedostępny", "Claude Code is unavailable") }).waitFor(); } },
  { name: "Ustawienia / dużo i długie nazwy", setup: async (page) => {
    await openWith(page, `{ const long = "/Users/someone/Desktop/Projects/Bardzo dluga nazwa projektu/apps/aplikacja-z-bardzo-dluga-nazwa-katalogu"; ${settingsWith(`claudePath: long + "/bin/claude", allowRules: Array.from({ length: 30 }, (_, i) => ({ key: "k" + i, label: "odczyt " + long + "/" + i })), writeFolders: Array.from({ length: 30 }, (_, i) => long + "/" + i), delivery: { [long + "/0"]: { mode: "merge", branch: "etap/bardzo-dluga-nazwa-galezi-etapu-wydania" } }`)}
      handlers["repositories.list"] = () => Array.from({ length: 12 }, (_, i) => repo("l" + i, "aplikacja-z-bardzo-dluga-nazwa-katalogu-" + i, long + "/" + i));
      handlers["backups.list"] = () => Array.from({ length: 40 }, (_, i) => ({ fileName: "b" + i, kind: i % 3 ? "daily" : "manual", createdAt: ago(i * 1440), sizeBytes: 9e8 })); }`, tr("Ustawienia", "Settings"));
    await page.getByRole("button", { name: tr("Otwórz PR etapu", "Open the stage PR") }).waitFor(); await page.getByText(tr("Przywróć dane z kopii (40)", "Restore data from a backup (40)")).click();
  } },
  { name: "Ustawienia / zapis nieudany i zła ścieżka", setup: async (page) => {
    await openWith(page, `handlers["settings.update"] = () => { throw new Error("Nie można zapisać ustawień"); };`, tr("Ustawienia", "Settings"));
    await page.getByLabel(tr("Ścieżka folderu", "Folder path")).fill("Projekty/zrzuty"); await page.getByText(tr("Podaj pełną ścieżkę", "Enter a full path")).waitFor();
    await page.getByLabel(tr("Ścieżka do programu claude", "Path to the claude program")).fill("/opt/claude"); await page.getByText(tr("Zmiana czeka na zapisanie.", "The change is waiting to be saved.")).waitFor();
    await page.getByRole("button", { name: tr("Zapisz", "Save"), exact: true }).click(); await page.getByText("Nie można zapisać ustawień").waitFor();
    await page.getByRole("radio", { name: tr("Zaufany", "Trusted") }).click(); await page.getByText(tr("Nie udało się zmienić trybu.", "The mode could not be changed.")).waitFor();
  } },
  { name: "Ustawienia / kopie posprzątane i PR etapu", setup: async (page) => {
    await openWith(page, `${settingsWith(`delivery: { "/Users/someone/Desktop/Projects/Sprint": { mode: "merge", branch: "etap-2" } }`)} handlers["worktrees.cleanup"] = () => ({ removed: 4, kept: [{ title: "Eksport listy do PDF", reason: "Ma zmiany, których nie ma nigdzie indziej." }, { title: "Testy kalkulatora", reason: "Praca jeszcze trwa." }] }); handlers["github.openStagePr"] = () => ({ url: "https://github.com/example/sprint/pull/12" });`, tr("Ustawienia", "Settings"));
    await page.getByRole("button", { name: tr("Otwórz PR etapu", "Open the stage PR") }).click(); await page.getByText(tr("PR etapu: https://", "Stage PR: https://")).waitFor();
    await page.getByRole("button", { name: tr("Posprzątaj", "Clean up") }).click(); await page.getByRole("button", { name: tr("Usunąć scalone kopie?", "Delete merged copies?") }).click(); await page.getByText(tr("Zostawione: 2.", "Kept: 2.")).waitFor();
  } },
  { name: "Paleta ⌘K", setup: async (page) => { await page.keyboard.press("Control+K"); } },
];
const viewports = [{ width: 960, height: 600 }, { width: 1280, height: 800 }, { width: 1600, height: 900 }];

/** The pictures for the README: each one shows a thing the app does, on the demo data. */
const pictures: { file: string; setup: (page: Page) => Promise<void> }[] = [
  { file: "today", setup: async () => {} },
  { file: "approval", setup: async (page) => { await page.getByRole("button", { name: tr("Praca", "Work"), exact: true }).click(); await click(page, `.run-item[data-audit='run']:has-text('${tr("Przypomnienia o podlewaniu", "Watering reminders")}')`); } },
  {
    file: "review-gaps",
    setup: async (page) => {
      await page.getByRole("button", { name: tr("Praca", "Work"), exact: true }).click();
      await click(page, `.run-item[data-audit='run']:has-text('${tr("Eksport listy", "Export the plant")}')`);
      await page.getByText(tr("Są braki, więc praca nie jest gotowa:", "There are gaps, so the work is not finished:")).waitFor({ state: "attached" });
      await page.getByRole("tab", { name: tr("Zmiany", "Changes") }).click();
    },
  },
  { file: "workflow", setup: async (page) => { await page.getByRole("button", { name: "Workflow", exact: true }).click(); } },
  { file: "app-flow", setup: async (page) => { await page.getByRole("button", { name: "Workflow", exact: true }).click(); await page.getByRole("radio", { name: tr("Aplikacje", "Apps") }).click(); await page.locator("#fl-check").click(); } },
  { file: "projects", setup: async (page) => { await page.getByRole("button", { name: tr("Projekty", "Projects"), exact: true }).click(); } },
];

const server = await startServer();
let failures = 0;
try {
  const browser = await chromium.launch({ executablePath: findChromium() });
  if (shots) {
    const folder = join(root, "docs/screenshots");
    mkdirSync(folder, { recursive: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
    for (const picture of pictures) {
      const page = await context.newPage();
      await page.goto(url);
      await page.waitForSelector(".activity");
      await picture.setup(page);
      await page.waitForTimeout(600);
      await page.screenshot({ path: join(folder, `${picture.file}.png`) });
      console.log(`docs/screenshots/${picture.file}.png`);
      await page.close();
    }
    await browser.close();
    stop(server);
    process.exit(0);
  }
  // The sizes are measured side by side; each one's report is printed whole.
  await Promise.all(viewports.map(async (viewport) => {
    const report: string[] = [];
    const print = (line: string) => void report.push(line);
    const context = await browser.newContext({ viewport });
    // What one scenario put away must not stay put away for the next one.
    await context.addInitScript(`localStorage.clear(); localStorage.setItem("language", "${language()}")`);
    for (const scenario of scenarios) {
      const page = await context.newPage();
      page.on("pageerror", (error) => print(`  page error: ${error.message}`));
      await page.goto(url);
      await page.waitForSelector(".activity");
      await scenario.setup(page);
      await page.waitForTimeout(350);
      const issues = (await page.evaluate(probe)) as Issues;
      const bad = issues.spill.length + issues.exceeds.length + issues.contrast.length;
      failures += bad;
      print(`\n${viewport.width}x${viewport.height}  ${scenario.name}: ${bad === 0 ? "ok" : `${bad} problemów`}${issues.truncated.length ? `, skróconych wielokropkiem: ${issues.truncated.length}` : ""}`);
      for (const item of issues.spill.slice(0, 8)) print(`  wylewa się  ${item.where} „${item.text}” o ${item.by}px`);
      for (const item of issues.exceeds.slice(0, 8)) print(`  poza ramką  ${item.where} w ${item.inside} „${item.text}” o ${item.by}px`);
      for (const item of issues.contrast.slice(0, 8)) print(`  kontrast ${item.ratio}:1 (trzeba ${item.need})  ${item.where} „${item.text}”`);
      for (const item of issues.truncated.filter((t) => !t.titled).slice(0, 4)) print(`  skrócone bez podpowiedzi  ${item.where} „${item.text}”`);
      await page.close();
    }
    // Behavior, not only geometry: opening runs makes tabs, and the close button removes them.
    const page = await context.newPage();
    await page.goto(url);
    await page.waitForSelector(".activity");
    await page.getByRole("button", { name: tr("Praca", "Work"), exact: true }).click();
    await page.locator(".run-item").nth(1).click();
    await page.locator(".run-item").nth(2).click();
    const before = await page.locator(".tab-item").count();
    await page.locator(".tab-item[data-selected] .tab-close").click();
    const after = await page.locator(".tab-item").count();
    const closed = before >= 3 && after === before - 1;
    if (!closed) failures += 1;
    print(`\n${viewport.width}x${viewport.height}  karty: ${closed ? `ok (${before} → ${after})` : `BŁĄD (${before} → ${after})`}`);
    // The simulator's picture follows the panel, whole and unstretched.
    await page.locator(".run-item").first().click();
    await openTab(page, tr("Symulator", "Simulator"));
    // The menu of the tabs that did not fit opens whole, under its button.
    const more = page.getByRole("button", { name: tr("Więcej zakładek", "More tabs") });
    if (await more.count()) {
      await more.click();
      const [button, menu] = [(await more.boundingBox())!, (await page.locator(".dock-menu:popover-open").boundingBox())!];
      const placed = menu.y >= button.y + button.height && menu.y < button.y + button.height + 12 && menu.x >= 0 && menu.x + menu.width <= viewport.width;
      if (!placed) failures += 1;
      print(`${viewport.width}x${viewport.height}  menu zakładek: ${placed ? "ok" : "BŁĄD"}`);
      await page.keyboard.press("Escape");
    }
    const picture = page.getByAltText(tr("Ekran symulatora", "Simulator screen"));
    const sizes = [];
    for (const height of [viewport.height, viewport.height + 200]) {
      await page.setViewportSize({ width: viewport.width, height });
      await page.waitForTimeout(500);
      sizes.push({ picture: (await picture.boundingBox())!, panel: (await page.locator("[data-dock='side']").boundingBox())! });
    }
    const whole = sizes.every(({ picture: p, panel: b }) => p.x >= b.x && p.x + p.width <= b.x + b.width && p.y + p.height <= b.y + b.height && Math.abs(p.width / p.height - 660 / 1434) < 0.01);
    const filled = sizes.every(({ picture: p, panel: b }) => b.width - p.width < 40 || b.y + b.height - (p.y + p.height) < 24);
    if (!whole || !filled) failures += 1;
    print(`${viewport.width}x${viewport.height}  symulator: ${whole && filled ? "ok" : "BŁĄD"} (${sizes.map(({ picture: p }) => `${Math.round(p.width)}×${Math.round(p.height)}`).join(" → ")})`);
    await page.close();
    await context.close();
    console.log(report.join("\n"));
  }));
  await browser.close();
} finally {
  stop(server);
}
console.log(`\n${failures === 0 ? "Układ w porządku." : `Razem problemów: ${failures}`}`);
process.exit(failures === 0 ? 0 : 1);
