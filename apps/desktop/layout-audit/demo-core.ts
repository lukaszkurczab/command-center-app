/** Made-up data for showing the app: two invented projects and nothing from real use. Served by `pnpm demo`. */
import { taskReportMark, tr } from "@command-center/contracts";
import { ago, closest, handlers, invokeWith, language, loginFlow, now, repo, run } from "./mock-core.ts";

type Repository = [id: string, name: string];
const plants = tr("Zielnik", "Herbarium"), trips = tr("Trasa", "Route"), notebook = tr("Notatki", "Notes");
const app: Repository = ["r1", tr("zielnik-app", "herbarium-app")];
const api: Repository = ["r2", tr("zielnik-api", "herbarium-api")];
const web: Repository = ["r3", tr("trasa-web", "route-web")];
const mailbox = tr("kontakt@zielnik.example", "hello@herbarium.example"), reader = tr("odczyt@zielnik-demo.example", "reader@herbarium-demo.example");
const projects = "/Users/demo/Projects";

const work = (id: string, [repositoryId, repositoryName]: Repository, title: string, status: string, model: string, queued: number, extra: object = {}) =>
  run(id, title, status, model, queued, { repositoryId, repositoryName, worktreePath: `/Users/demo/Library/Application Support/command-center/worktrees/${repositoryName}-${id}`, ...extra });

const runs = [
  {
    ...work("d1", app, tr("Przypomnienia o podlewaniu z tygodniowym harmonogramem", "Watering reminders"), "awaiting_approval", "sonnet", 14),
    plan: {
      summary: tr("Aplikacja ma przypominać o podlewaniu w dni wybrane dla każdej rośliny. Gotowe, gdy testy przechodzą, a powiadomienie przychodzi na symulatorze.", "The app should remind about watering on the days chosen for each plant. Done when the tests pass and the notification arrives in the simulator."), plugins: ["expo@expo"], changed: true,
      steps: [{ title: tr("Dodać harmonogram do modelu rośliny", "Add a schedule to the plant model"), status: "done" }, { title: tr("Zaplanować lokalne powiadomienia", "Schedule local notifications"), status: "in_progress" }, { title: tr("Testy i sprawdzenie na symulatorze", "Tests and a check in the simulator"), status: "pending" }],
    },
  },
  { ...work("d20", app, tr("Historia podlewań na ekranie rośliny", "Watering history on the plant screen"), "running", "opus", 12), plan: { summary: "", plugins: [], changed: true, steps: [{ title: tr("Zapisywać każde podlanie", "Store every watering"), status: "done" }, { title: tr("Oś czasu na ekranie rośliny", "Timeline on the plant screen"), status: "in_progress" }] } },
  work("d21", api, tr("Zmniejszaj zdjęcia przy wysyłaniu", "Shrink photos on upload"), "running", "sonnet", 9),
  work("d22", web, tr("Tryb offline dla zapisanych tras", "Offline mode for saved routes"), "running", "sonnet", 7),
  work("d2", web, tr("Dodaj testy do kalkulatora czasu przejazdu", "Add tests to the travel time calculator"), "queued", "haiku", 6),
  {
    ...work("d3", app, tr("Eksport listy roślin do PDF", "Export the plant list to PDF"), "completed", "opus", 190),
    plan: {
      summary: tr("Cała lista roślin ma dać się zapisać jako PDF. Gotowe, gdy testy przechodzą.", "The whole plant list can be saved as a PDF. Done when the tests pass."), plugins: [], changed: true, verification: "passed",
      steps: [{ title: tr("Znaleźć menu listy roślin", "Find the plant list menu"), status: "done" }, { title: tr("Zbudować PDF z nazwą, gatunkiem i datą podlania", "Build a PDF with the name, species and watering date"), status: "done" }, { title: tr("Uruchomić testy", "Run the tests"), status: "done" }],
      review: {
        state: "gaps",
        gaps: [tr("Eksport pomija rośliny z archiwum, a polecenie mówiło o całej liście. `src/features/export/plantsPdf.ts:5` filtruje `plant.archived === false`.", "The export skips archived plants, but the prompt asked for the whole list. `src/features/export/plantsPdf.ts:5` filters by `plant.archived === false`.")],
        owner: [tr("Wygląd wydruku na papierze. Trzeba drukarki.", "How the printout looks on paper. Needs a printer.")],
      },
    },
  },
  { ...work("d19", app, tr("Opis wydania 0.4 z nowym eksportem", "Release note 0.4 with the new export"), "completed", "haiku", 178), plan: { summary: "", plugins: [], steps: [], parent: "d3", reported: true } },
  work("d4", api, tr("Przenieś zdjęcia roślin do nowego magazynu plików", "Move plant photos to the new file storage"), "failed", "sonnet", 410, { failureCode: "EXECUTION_FAILED", failureMessage: tr("exit status 1: brak uprawnień do zasobnika plant-photos-eu", "exit status 1: no permission for the bucket plant-photos-eu") }),
  work("d5", api, tr("Zaktualizuj opis API po zmianie pola waterEveryDays", "Update the API docs after the waterEveryDays change"), "completed", "haiku", 1500),
  {
    ...work("d6", app, tr("popraw ekran rośliny", "fix the plant screen"), "interrupted", "sonnet", 2, { worktreePath: null }),
    plan: {
      summary: "", plugins: [], steps: [],
      ask: {
        question: tr("Czy chodzi o to zadanie z planu?", "Is this the task from the plan?"), model: null, guess: { kind: "task", proposed: 1 },
        tasks: [{ id: "UI-12", title: tr("Ekran rośliny: historia podlewań", "Plant screen: watering history"), status: tr("gotowe do startu", "ready to start") }, { id: "UI-14", title: tr("Ekran rośliny: zdjęcie na całą szerokość", "Plant screen: full-width photo"), status: tr("do zrobienia", "to do") }],
      },
    },
  },
  work("d7", web, tr("Uporządkuj nazwy w kontraktach trasy", "Tidy up names in the route contracts"), "completed", "sonnet", 2200),
];

const said = (kind: string, text: string, minutes: number) => ({ turn: 1, kind, text, toolName: null as string | null, toolUseId: null as string | null, status: null as string | null, createdAt: ago(minutes) });
const used = (id: string, toolName: string, input: object, minutes: number) => [
  { ...said("tool_call", JSON.stringify(input), minutes), toolName, toolUseId: id },
  { ...said("tool_result", "ok", minutes), toolUseId: id, status: "ok" },
];
const numbered = (messages: ReturnType<typeof said>[]) => messages.map((message, index) => ({ position: index + 1, ...message }));

const reminders = numbered([
  said("user", tr("Dodaj przypomnienia o podlewaniu. Każda roślina ma mieć własne dni tygodnia, a powiadomienie ma przychodzić rano.", "Add watering reminders. Each plant should have its own weekdays, and the notification should arrive in the morning."), 14),
  said("assistant", tr("Czytam model rośliny i miejsce, w którym aplikacja planuje powiadomienia.", "I'm reading the plant model and the place where the app schedules notifications."), 13),
  ...used("t1", "Read", { path: "src/features/plants/plantModel.ts" }, 13),
  ...used("t2", "Edit", { path: "src/features/reminders/schedule.ts" }, 11),
  said("assistant", tr("Harmonogram jest w modelu rośliny, a `scheduleReminders` planuje powiadomienia na 8:00 w wybrane dni.\n\n**Zostało:**\n1. Uruchomić testy.\n2. Sprawdzić powiadomienie na symulatorze.\n\nDo testów potrzebuję Twojej zgody na polecenie.", "The schedule is in the plant model, and `scheduleReminders` plans notifications for 8:00 on the chosen days.\n\n**Left to do:**\n1. Run the tests.\n2. Check the notification in the simulator.\n\nI need your approval of the command to run the tests."), 3),
  { ...said("tool_call", JSON.stringify({ command: "pnpm test && pnpm test:e2e --reporter=dot", description: "Run unit and end-to-end tests" }), 2), toolName: "Bash", toolUseId: "t3" },
]);
const exportToPdf = numbered([
  said("user", tr("Dodaj eksport całej listy roślin do PDF.", "Add an export of the whole plant list to PDF."), 190),
  said("assistant", tr("Szukam menu listy roślin i sprawdzam, czym aplikacja już drukuje.", "I'm looking for the plant list menu and checking what the app already prints with."), 189),
  ...used("t1", "Grep", { pattern: "PlantListMenu", path: "src" }, 189),
  ...used("t2", "Write", { path: "src/features/export/plantsPdf.ts" }, 186),
  ...used("t3", "Edit", { path: "src/features/plants/PlantListMenu.tsx" }, 185),
  said("assistant", tr("Eksport działa: pozycja **Eksport do PDF** w menu listy tworzy plik z nazwą, gatunkiem i datą ostatniego podlania.\n\n- nowy plik `src/features/export/plantsPdf.ts`\n- test `plantsPdf.test.ts`, 4 przypadki", "The export works: **Export to PDF** in the list menu creates a file with the name, species and last watering date.\n\n- new file `src/features/export/plantsPdf.ts`\n- test `plantsPdf.test.ts`, 4 cases"), 182),
  said("system", tr("zielnik-app: uruchamiam pnpm test…", "herbarium-app: running pnpm test…"), 181),
  said("system", tr("zielnik-app: pnpm test: przeszło.", "herbarium-app: pnpm test: passed."), 179),
  said("user", [`${taskReportMark} ${tr("Opis wydania 0.4 z nowym eksportem", "Release note 0.4 with the new export")}`, "The app passes on the reports.", `## ${tr("Opis wydania 0.4 z nowym eksportem", "Release note 0.4 with the new export")} (changed no files)`, tr("Opis wydania jest gotowy w dwóch wersjach. Druga wymienia, co trafia do pliku.", "The release note is ready in two versions. The second lists what goes into the file."), "Use these results in your own work and tell the owner where the whole thing stands."].join("\n"), 172),
  said("assistant", tr("Opis wydania i krótki pokaz eksportu są poniżej. Wybierz wersję opisu, która Ci pasuje.", "The release note and a short walkthrough of the export are below. Pick the version of the note you prefer."), 171),
]);

/** The app's own words for recognizing a task and naming it are Polish; the English demo has its own. */
const englishRules = language() === "en" ? {
  recognize: { taskWords: ["continue", "finish", "do", "start", "implement"], continueWords: ["continue", "finish"], nextPhrases: ["next task"] },
  title: { format: "Task {id}: {title}" },
} : {};
const ci = (status: string, minutes: number) => [{ workflow: "CI", url: tr("https://github.com/demo/zielnik/actions/runs/1", "https://github.com/demo/herbarium/actions/runs/1"), status, sha: "4c1e9a70b2d84f6e9a1c3d5e7f90123456789abc", runId: 1, createdAt: ago(minutes) }];
const commit = (hash: string, hours: number, subject: string) => ({ hash, at: now - hours * 3_600_000, subject });

// An invented mailbox, kept for the visit, so that reading, moving and sending show up.
const letter = (uid: number, from: string, subject: string, hours: number, seen: boolean, text: string, extra: object = {}) => ({
  uid, from, to: mailbox, subject, date: now - hours * 3_600_000, seen, answered: false, attachments: 0,
  replyTo: `${from.toLowerCase().replace(/[^a-z]+/g, ".")}@example.com`, recipients: [mailbox], cc: [], text, truncated: false, files: [], ...extra,
});
const mailFolders = [
  { path: "INBOX", name: "INBOX", role: "inbox" }, { path: "Drafts", name: "Drafts", role: "drafts" }, { path: "Sent", name: "Sent", role: "sent" },
  { path: "Archive", name: "Archive", role: "archive" }, { path: "Junk", name: "Junk", role: "junk" }, { path: "Trash", name: "Trash", role: "trash" }, { path: tr("Faktury", "Invoices"), name: tr("Faktury", "Invoices"), role: null },
];
const mail: Record<string, ReturnType<typeof letter>[]> = {
  INBOX: [
    letter(41, tr("Anna Nowak", "Emma Clarke"), tr("Eksport listy roślin do PDF", "Export the plant list to PDF"), 1, false, tr("Dzień dobry,\n\nczy eksport do PDF obejmie też rośliny z archiwum? Potrzebuję pełnej listy do ubezpieczenia ogrodu.\n\nPozdrawiam\nAnna Nowak", "Hello,\n\nwill the PDF export include archived plants too? I need the full list for my garden insurance.\n\nBest regards,\nEmma Clarke")),
    letter(40, tr("Sklep z aplikacjami", "App store"), tr("Wersja 1.4.0 jest gotowa do sprzedaży", "Version 1.4.0 is ready for sale"), 5, false, tr("Twoja aplikacja Zielnik 1.4.0 przeszła weryfikację i jest dostępna w sklepie.", "Your app Herbarium 1.4.0 has passed review and is available in the store.")),
    letter(38, tr("Piotr Zielony", "Peter Green"), tr("Błąd przy dodawaniu zdjęcia", "Error when adding a photo"), 26, true, tr("Cześć,\n\npo dodaniu zdjęcia z galerii aplikacja wraca do listy bez zapisu. Telefon i zrzut ekranu w załączniku.\n\nPiotr", "Hi,\n\nafter I add a photo from the gallery, the app goes back to the list without saving. Phone model and screenshot attached.\n\nPeter"), { answered: true, attachments: 1, files: [{ name: tr("zrzut-ekranu.png", "screenshot.png"), size: 412_000 }] }),
    letter(35, tr("Biuro rachunkowe Liść", "Leaf Accounting"), tr("Faktura za listopad", "Invoice for November"), 190, true, tr("W załączniku faktura za usługi księgowe za listopad. Termin płatności: 14 dni.", "Attached is the invoice for accounting services in November. Payment due in 14 days."), { attachments: 1, files: [{ name: tr("faktura-11.pdf", "invoice-11.pdf"), size: 88_000 }] }),
  ],
  Sent: [letter(12, plants, tr("Re: Błąd przy dodawaniu zdjęcia", "Re: Error when adding a photo"), 20, true, tr("Dziękuję za zgłoszenie, poprawka będzie w wersji 1.4.1.", "Thank you for the report. The fix will be in version 1.4.1."), { to: tr("Piotr Zielony", "Peter Green") })],
};
// Invented visits: a slow rise with a weekly dip, the same on every visit.
const visits = (days: number, scale = 1) => {
  const daily = Array.from({ length: days }, (_, i) => {
    const visits = Math.round(1.35 * scale * (70 + 30 * Math.sin(i / 2.3) + (40 * i) / days - (i % 7 === 5 ? 25 : 0)));
    return { date: new Date(now - (days - 1 - i) * 86_400_000).toISOString().slice(0, 10), visits, views: Math.round(visits * 2.7), demoAnswers: Math.round(visits * 0.2) };
  });
  const sum = (key: "visits" | "views" | "demoAnswers") => daily.reduce((total, day) => total + day[key], 0);
  return { daily, figures: { visits: sum("visits"), views: sum("views"), demoAnswers: sum("demoAnswers") } };
};
const appActivity = (days: number, scale = 1) => {
  const daily = visits(days, scale * 0.3).daily.map(({ date, visits: devices }) => ({
    date, activeDevices: devices, firstSessions: Math.round(devices * 0.12), returns: Math.round(devices * 0.07), sessionsStarted: Math.round(devices * 1.6), sessionsCompleted: Math.round(devices * 1.2), premiumOpens: Math.round(devices * 0.09),
  }));
  const sum = (key: Exclude<keyof (typeof daily)[number], "date">) => daily.reduce((total, day) => total + day[key], 0);
  return { daily, figures: { activeDevices: sum("activeDevices"), firstSessions: sum("firstSessions"), returns: sum("returns"), sessionsStarted: sum("sessionsStarted"), sessionsCompleted: sum("sessionsCompleted"), premiumOpens: sum("premiumOpens") } };
};
const analyticsReport = (days: number) => {
  const app = appActivity(days);
  const sessions = [[tr("podlewanie", "watering"), tr("szybka-lekcja", "quick-lesson"), 0.5], [tr("podlewanie", "watering"), tr("powtórka", "review"), 0.2], [tr("przesadzanie", "repotting"), tr("szybka-lekcja", "quick-lesson"), 0.3]] as const;
  const { daily, figures } = visits(days);
  const share = (parts: [string, number][], total: number) => parts.map(([name, part]) => ({ name, value: Math.round(total * part) }));
  return {
    now: figures, before: visits(days, 0.82).figures, days: daily,
    channels: share([["Organic Search", 0.41], ["Direct", 0.27], ["Organic Social", 0.16], ["Referral", 0.11], ["Email", 0.05]], figures.visits),
    pages: share([["/", 0.31], [tr("/rosliny", "/plants"), 0.22], [tr("/kalendarz-podlewania", "/watering-calendar"), 0.14], [tr("/cennik", "/pricing"), 0.09], [tr("/blog/jak-przesadzac-monstere", "/blog/how-to-repot-a-monstera"), 0.08], [tr("/kontakt", "/contact"), 0.04]], figures.views),
    app: {
      now: app.figures, before: appActivity(days, 0.82).figures, days: app.daily,
      sessions: sessions.map(([trackId, modeId, part]) => ({ trackId, modeId, started: Math.round(app.figures.sessionsStarted * part), completed: Math.round(app.figures.sessionsCompleted * part) })),
    },
  };
};
const settings = { claudePath: "/Users/demo/.local/bin/claude", approvalMode: "careful", autoMerge: true, dayLimitHours: 8, writeFolders: [`${projects}/${plants}/${tr("zrzuty-ekranu", "screenshots")}`, `${projects}/${trips}/${tr("mapy", "maps")}`], allowRules: [{ key: "sh:pnpm test", label: tr("polecenie „pnpm test”", "the “pnpm test” command") }, { key: "sh:pnpm lint", label: tr("polecenie „pnpm lint”", "the “pnpm lint” command") }, { key: "web:docs.expo.dev", label: tr("strony z docs.expo.dev", "pages from docs.expo.dev") }],
  delivery: { [`${projects}/${plants}/${app[1]}`]: { mode: "merge", branch: tr("etap-0.5", "stage-0.5") }, [`${projects}/${trips}/${web[1]}`]: { mode: "pr", branch: null } }, mailboxes: { [plants]: { address: mailbox, imapHost: "imap.example.com", smtpHost: "smtp.example.com" } } as Record<string, unknown>, analytics: { [plants]: { origin: tr("https://api.zielnik.example", "https://api.herbarium.example"), account: reader }, [trips]: { origin: tr("https://api.trasa.example", "https://api.route.example"), account: tr("odczyt@trasa-demo.example", "reader@route-demo.example") } } as Record<string, Record<string, string>> };
const fold = (text: string) => text.toLowerCase();
/** Made-up notes, the last changed first. */
const notes = [
  { path: tr("Zielnik/Stan.md", "Herbarium/State.md"), title: tr("Stan", "State"), vault: plants, snippet: tr("Wersja 0.4 jest na telefonach testowych, przypomnienia działają", "Version 0.4 is on the test phones, reminders work"), text: tr("Wersja 0.4 jest na telefonach testowych.\n\n## Co dalej\n\n1. Zebrać uwagi testerów\n2. Poprawić ekran rośliny\n3. Wysłać do sklepu", "Version 0.4 is on the test phones.\n\n## What's next\n\n1. Collect the testers' comments\n2. Fix the plant screen\n3. Submit to the store") },
  { path: tr("Zielnik/Decyzje.md", "Herbarium/Decisions.md"), title: tr("Decyzje", "Decisions"), vault: plants, snippet: tr("Przypomnienia działają lokalnie, bez konta", "Reminders work locally, without an account"), text: tr("## Przypomnienia\n\nPrzypomnienia o podlewaniu działają **lokalnie na telefonie**, bez konta. Dzięki temu aplikacja pomaga także na działce, gdzie nie ma zasięgu.\n\n- godzina jest wspólna dla wszystkich roślin\n- roślina podlana wcześniej znika z dzisiejszej listy\n\n| Wariant | Wybrany | Powód |\n|---|---|---|\n| lokalnie | tak | działa bez sieci |\n| z serwera | nie | wymaga konta |\n\n## Zdjęcia\n\nZdjęcia zostają na telefonie. Kopia powstaje dopiero, gdy właściciel sam ją włączy w ustawieniach.\n\n### Rozmiar\n\nAplikacja zmniejsza zdjęcie do `1600 px`, zanim je zapisze.", "## Reminders\n\nWatering reminders work **locally on the phone**, without an account. That way the app also helps in the garden, where there is no signal.\n\n- the time is the same for all plants\n- a plant watered earlier disappears from today's list\n\n| Option | Chosen | Reason |\n|---|---|---|\n| local | yes | works offline |\n| from the server | no | needs an account |\n\n## Photos\n\nPhotos stay on the phone. A backup is made only when the owner turns it on in the settings.\n\n### Size\n\nThe app scales a photo down to `1600 px` before saving it.") },
  { path: tr("Notatki/Plany/Wydanie Zielnika.md", "Notes/Plans/Herbarium release.md"), title: tr("Wydanie Zielnika", "Herbarium release"), vault: notebook, snippet: tr("Kolejność: sklep, testerzy, strona, przypomnienia w opisie", "Order: store, testers, website, reminders in the description"), text: tr("Kolejność: sklep, testerzy, strona.", "Order: store, testers, website.") },
  { path: tr("Trasa/Ogólne/Mapa bez sieci.md", "Route/General/Offline map.md"), title: tr("Mapa bez sieci", "Offline map"), vault: trips, snippet: tr("Kafelki mapy pobierane przed wyjazdem", "Map tiles downloaded before the trip"), text: tr("Kafelki mapy są pobierane przed wyjazdem.", "Map tiles are downloaded before the trip.") },
  { path: tr("Notatki/Zadania.md", "Notes/Tasks.md"), title: tr("Zadania", "Tasks"), vault: notebook, snippet: tr("Umówić testerów wersji 0.4", "Arrange testers for version 0.4"), text: tr("- Umówić testerów wersji 0.4", "- Arrange testers for version 0.4") },
  { path: tr("Trasa/Decyzje.md", "Route/Decisions.md"), title: tr("Decyzje", "Decisions"), vault: trips, snippet: tr("Przypomnienia o wyjeździe idą przez kalendarz", "Trip reminders go through the calendar"), text: tr("Przypomnienia o wyjeździe idą przez kalendarz.", "Trip reminders go through the calendar.") },
  { path: tr("Zielnik/Badania/Rozmowy z testerami.md", "Herbarium/Research/Tester interviews.md"), title: tr("Rozmowy z testerami", "Tester interviews"), vault: plants, snippet: tr("Trzy osoby prosiły o wspólną godzinę", "Three people asked for one shared time"), text: tr("Trzy osoby prosiły o wspólną godzinę.", "Three people asked for one shared time.") },
];

/** Sessions from outside the app, newest first. Only the first ones have a conversation worth a picture. */
const asked = (question: string, answer: string) => [{ role: "user", text: question }, { role: "assistant", text: answer }];
const sessions = [
  {
    id: "s1", title: tr("Dlaczego zdjęcia roślin ładują się wolno", "Why plant photos load slowly"), cwd: `${projects}/${app[1]}`, changedAt: ago(12),
    messages: [
      ...asked(tr("Lista roślin przycina się przy przewijaniu. Sprawdź, co ją spowalnia.", "The plant list stutters when scrolling. Find out what slows it down."), tr("Winne są zdjęcia: lista pobiera je w pełnym rozmiarze, a pokazuje jako miniatury.\n\n| Ekran | Rozmiar zdjęcia | Czas |\n|---|---|---|\n| Lista roślin | 4032 × 3024 | 1,8 s |\n| Karta rośliny | 1200 × 900 | 0,4 s |", "The photos are to blame: the list downloads them in full size but shows them as thumbnails.\n\n| Screen | Photo size | Time |\n|---|---|---|\n| Plant list | 4032 × 3024 | 1.8 s |\n| Plant card | 1200 × 900 | 0.4 s |")),
      ...asked(tr("A miniatury nie są już gdzieś zapisane?", "Aren't thumbnails already saved somewhere?"), tr("Są. `api/photos.ts` tworzy je przy wysyłaniu, ale lista prosi o oryginał.\n\n```ts\nconst photo = plant.photos[0]?.url;      // oryginał\nconst photo = plant.photos[0]?.thumbUrl; // miniatura, 40 kB\n```", "They are. `api/photos.ts` creates them on upload, but the list asks for the original.\n\n```ts\nconst photo = plant.photos[0]?.url;      // original\nconst photo = plant.photos[0]?.thumbUrl; // thumbnail, 40 kB\n```")),
      ...asked(tr("Zmień to i zmierz jeszcze raz.", "Change that and measure again."), tr("Lista pobiera teraz miniatury. Pierwszy ekran pokazuje się po **0,3 s** zamiast 1,8 s, a przewijanie nie gubi klatek.\n\n- `PlantList.tsx` bierze `thumbUrl`, a gdy go brak, oryginał\n- test sprawdza roślinę bez miniatury\n\nZdjęcia sprzed marca nie mają miniatur. Jest ich 38 i nadal ładują się wolno.", "The list now downloads thumbnails. The first screen appears after **0.3 s** instead of 1.8 s, and scrolling drops no frames.\n\n- `PlantList.tsx` uses `thumbUrl`, or the original when it is missing\n- a test covers a plant without a thumbnail\n\nPhotos from before March have no thumbnails. There are 38 of them and they still load slowly.")),
    ],
  },
  { id: "s2", title: tr("Kolejność postojów na mapie", "Order of stops on the map"), cwd: `${projects}/${web[1]}`, changedAt: ago(26 * 60), messages: asked(tr("Postoje mają być w kolejności jazdy, a nie dodania.", "Stops should follow the driving order, not the order they were added."), tr("Postoje układają się teraz według czasu przyjazdu.", "Stops are now sorted by arrival time.")) },
  { id: "s3", title: tr("Opis wydania 0.4 do sklepu", "Release notes 0.4 for the store"), cwd: `${projects}/${app[1]}`, changedAt: ago(28 * 60), messages: asked(tr("Napisz opis wydania 0.4.", "Write the release notes for 0.4."), tr("Nowe: przypomnienia o podlewaniu i eksport listy roślin do PDF.", "New: watering reminders and exporting the plant list to PDF.")) },
  { id: "s4", title: tr("Kopia zapasowa bazy przed zmianą pola waterEveryDays", "Database backup before the waterEveryDays change"), cwd: `${projects}/${api[1]}`, changedAt: ago(75 * 60), messages: asked(tr("Jak zrobić kopię bazy przed zmianą?", "How do I back up the database before the change?"), tr("Uruchom `pnpm db:backup`. Kopia trafi do folderu `backups`.", "Run `pnpm db:backup`. The copy goes to the `backups` folder.")) },
  { id: "s5", title: null, cwd: `${projects}/${web[1]}`, changedAt: ago(98 * 60), messages: asked(tr("cześć", "hi"), tr("Cześć! W czym pomóc?", "Hi! How can I help?")) },
  { id: "s6", title: tr("Porządki w notatkach o nawozach", "Tidying up the fertiliser notes"), cwd: `/Users/demo/${notebook}`, changedAt: ago(170 * 60), messages: asked(tr("Połącz notatki o nawozach w jedną.", "Merge the fertiliser notes into one."), tr("Trzy notatki są teraz jedną: Nawozy.md.", "The three notes are now one: Fertilisers.md.")) },
];

/** A two-second drawn film and two versions of a short text: what a task shows the owner besides its changes. */
const sampleFilm = "AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAPkbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAB9AAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAw90cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAB9AAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAKAAAABaAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAfQAAAQAAABAAAAAAKHbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAABAAAAAgABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAACMm1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAfJzdGJsAAAAsnN0c2QAAAAAAAAAAQAAAKJhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAKAAWgBIAAAASAAAAAAAAAABFUxhdmM2MS4xOS4xMDAgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAAOGF2Y0MBZAAM/+EAGmdkAAyscgRCjfkhAAADAAEAAAMAEA8UKYRgAQAHaOhDghLIsP34+AAAAAAUYnRydAAAAAAAABKQAAASkAAAABhzdHRzAAAAAAAAAAEAAAAQAAAIAAAAABRzdHNzAAAAAAAAAAEAAAABAAAAiGN0dHMAAAAAAAAADwAAAAEAABAAAAAAAQAAGAAAAAABAAAIAAAAAAEAABgAAAAAAQAACAAAAAABAAAYAAAAAAEAAAgAAAAAAQAAGAAAAAABAAAIAAAAAAEAABgAAAAAAQAACAAAAAABAAAYAAAAAAEAAAgAAAAAAQAAIAAAAAACAAAIAAAAABxzdHNjAAAAAAAAAAEAAAABAAAAEAAAAAEAAABUc3RzegAAAAAAAAAAAAAAEAAAAy0AAAAeAAAAFAAAAB8AAAAQAAAAIQAAABAAAAAhAAAAEAAAACEAAAAQAAAAJgAAABAAAAAmAAAAFAAAABMAAAAUc3RjbwAAAAAAAAABAAAEFAAAAGF1ZHRhAAAAWW1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAG1kaXJhcHBsAAAAAAAAAAAAAAAALGlsc3QAAAAkqXRvbwAAABxkYXRhAAAAAQAAAABMYXZmNjEuNy4xMDAAAAAIZnJlZQAABKxtZGF0AAACrwYF//+r3EXpvebZSLeWLNgg2SPu73gyNjQgLSBjb3JlIDE2NSByMzIyMiBiMzU2MDVhIC0gSC4yNjQvTVBFRy00IEFWQyBjb2RlYyAtIENvcHlsZWZ0IDIwMDMtMjAyNSAtIGh0dHA6Ly93d3cudmlkZW9sYW4ub3JnL3gyNjQuaHRtbCAtIG9wdGlvbnM6IGNhYmFjPTEgcmVmPTE2IGRlYmxvY2s9MTowOjAgYW5hbHlzZT0weDM6MHgxMzMgbWU9dW1oIHN1Ym1lPTEwIHBzeT0xIHBzeV9yZD0xLjAwOjAuMDAgbWl4ZWRfcmVmPTEgbWVfcmFuZ2U9MjQgY2hyb21hX21lPTEgdHJlbGxpcz0yIDh4OGRjdD0xIGNxbT0wIGRlYWR6b25lPTIxLDExIGZhc3RfcHNraXA9MSBjaHJvbWFfcXBfb2Zmc2V0PS0yIHRocmVhZHM9MyBsb29rYWhlYWRfdGhyZWFkcz0xIHNsaWNlZF90aHJlYWRzPTAgbnI9MCBkZWNpbWF0ZT0xIGludGVybGFjZWQ9MCBibHVyYXlfY29tcGF0PTAgY29uc3RyYWluZWRfaW50cmE9MCBiZnJhbWVzPTggYl9weXJhbWlkPTIgYl9hZGFwdD0yIGJfYmlhcz0wIGRpcmVjdD0zIHdlaWdodGI9MSBvcGVuX2dvcD0wIHdlaWdodHA9MiBrZXlpbnQ9MjUwIGtleWludF9taW49OCBzY2VuZWN1dD00MCBpbnRyYV9yZWZyZXNoPTAgcmNfbG9va2FoZWFkPTYwIHJjPWNyZiBtYnRyZWU9MSBjcmY9MzQuMCBxY29tcD0wLjYwIHFwbWluPTAgcXBtYXg9NjkgcXBzdGVwPTQgaXBfcmF0aW89MS40MCBhcT0xOjEuMDAAgAAAAHZliIEAB3/+hB/ApjRWQKqWAS3H//Akd1HETrqvPDjnUgCU9QIPkVDgBq3tPI77wRJ45OOwEwUXxu2cMeW3bugiBtwfcCYKx6KdxDgATT+xoUFlCYRsoHhCyg3hDaKYjoyV1Tk+gAAHWqYzkUFelaTbEv1QXxThAAAAGkGaCE2Id//kRLWsB7rbz/ofFRGcQWZgPMMqAAAAEAGeECch3xraWfs9sgvMtsEAAAAbQZoQi/AgZMphBH/6WM21u4ZC0sxj80fn9io9AAAADAGeGGVId/8ZP/ODwQAAAB1BmhjJPAgeTKYEEf/6WJ/MLcMhaWYx+aPy+6T2cQAAAAwBniClyHf/F8+7uCcAAAAdQZohCXwIH5MpgEEf+lh7Wt3DIWlmOaXBI4KwyYEAAAAMAZ4o5JId/xZu77zAAAAAHUGaKUm8CB/kymAEEP/6WGNFsvMiMVGbqkhquZUSAAAADAGeMSSyHf8VPu+/QQAAACJBmjGJ/Agf+TKYAEEP+lhPkzomCC8K/ChxtFvLc7vWWA2gAAAADAGeOWTSHf8UKFR3IAAAACJBmjnojwIH/5MpgAEO/+RBWUQehzNB1zHoPMxchxVrpXHBAAAAEEGeQaTxDv8TJMyueI6uYwkAAAAPAZ5JzESHfxHmVKDxybMf";
const releaseNote = (version: number) => version === 1
  ? tr("# Zielnik 0.4\n\nNowe: eksport listy roślin do PDF.", "# Herbarium 0.4\n\nNew: export the plant list to PDF.")
  : tr("# Zielnik 0.4\n\nCała lista roślin w jednym pliku PDF: nazwa, gatunek i data podlania.\n\n- Menu listy, pozycja **Eksport do PDF**\n- Plik trafia do Plików", "# Herbarium 0.4\n\nThe whole plant list in one PDF: name, species and watering date.\n\n- List menu, **Export to PDF**\n- The file goes to Files");
const base64 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));
const results = [
  { at: ago(170), title: tr("Opis wydania", "Release note"), name: "release-note.md", kind: "text", type: "text/markdown", size: 190 },
  { at: ago(176), title: tr("Pokaz eksportu", "Export walkthrough"), name: "export.mp4", kind: "video", type: "video/mp4", size: 2232 },
  { at: ago(181), title: tr("Opis wydania", "Release note"), name: "release-note.md", kind: "text", type: "text/markdown", size: 70 },
];

const demo: typeof handlers = {
  "runs.results": ({ id }) => id === "d3" ? results : [],
  "runs.result": ({ at }) => ({ data: at === results[1]!.at ? sampleFilm : base64(releaseNote(at === results[0]!.at ? 2 : 1)), next: null }),
  "runs.list": () => runs,
  "runs.get": ({ id }) => ({ ...runs.find((r) => r.id === id)!, messagesOmitted: 0, approvals: [], messages: id === "d1" ? reminders : exportToPdf }),
  "runs.diff": () => ({
    files: [{ path: "src/features/export/plantsPdf.ts", status: "added", additions: 7, deletions: 0 }, { path: "src/features/plants/PlantListMenu.tsx", status: "modified", additions: 1, deletions: 0 }],
    baseCommit: "4c1e9a7", truncated: false,
    vault: { truncated: false, files: [{ path: tr("Stan.md", "State.md"), status: "modified", additions: 1, deletions: 1 }], patch: tr("diff --git a/Stan.md b/Stan.md\n@@ -12,2 +12,2 @@\n-- eksport do PDF: do zrobienia\n+- eksport do PDF: gotowy, czeka na kontrolę wyniku\n \n", "diff --git a/State.md b/State.md\n@@ -12,2 +12,2 @@\n-- PDF export: to do\n+- PDF export: ready, waiting for the result check\n \n") },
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
      tr("   <MenuItem title=\"Sortuj\" onPress={onSort} />", "   <MenuItem title=\"Sort\" onPress={onSort} />"),
      tr("+  <MenuItem title=\"Eksport do PDF\" onPress={() => exportPlants(plants)} />", "+  <MenuItem title=\"Export to PDF\" onPress={() => exportPlants(plants)} />"),
      tr("   <MenuItem title=\"Archiwum\" onPress={onArchive} />", "   <MenuItem title=\"Archive\" onPress={onArchive} />"),
      "",
    ].join("\n"),
  }),
  "approvals.list": () => [{
    id: "ap1", runId: "d1", toolName: "Bash", description: tr("Uruchomienie polecenia w powłoce", "Run a shell command"), inputPreview: "{\"command\":\"pnpm test && pnpm test:e2e --reporter=dot\"}",
    risk: "medium", resources: ["pnpm test && pnpm test:e2e --reporter=dot"], requestedAt: ago(2), expiresAt: now + 28 * 60_000, status: "pending", decidedAt: null,
  }],
  // A daily copy for a week, a weekly one before that, and two made by hand.
  "backups.list": () => [[600, "daily"], [2040, "daily"], [3480, "daily"], [3900, "manual"], [4920, "daily"], [6360, "daily"], [7800, "daily"], [9240, "daily"], [17880, "daily"], [21000, "manual"], [27960, "daily"], [36600, "pre-migration"]]
    .map(([minutes, kind], i) => ({ fileName: `${tr("kopia", "backup")}-${i}`, kind, createdAt: ago(minutes as number), sizeBytes: 48_200_000 - i * 610_000 })),
  "repositories.list": () => [repo(...app, `${projects}/${plants}/${app[1]}`), repo(...api, `${projects}/${plants}/${api[1]}`), repo(...web, `${projects}/${trips}/${web[1]}`)],
  "settings.get": () => ({ ...settings, language: language() }),
  "settings.update": (change) => {
    // The choice lives in the address, so that it survives the reload it causes.
    if (change.language) history.replaceState(null, "", `?lang=${change.language}`);
    return { language: language(), ...Object.assign(settings, change) };
  },
  "analytics.connect": ({ project, origin }) => { settings.analytics[project] = { origin, account: reader }; return {}; },
  "analytics.disconnect": ({ project }) => { delete settings.analytics[project]; return {}; },
  "analytics.report": ({ days }) => analyticsReport(days),
  "mail.connect": ({ project, mailbox }) => { settings.mailboxes[project] = mailbox; return {}; },
  "mail.disconnect": ({ project }) => { delete settings.mailboxes[project]; return {}; },
  "mail.folders": () => mailFolders.map((f) => ({ ...f, unread: (mail[f.path] ?? []).filter((m) => !m.seen).length, total: (mail[f.path] ?? []).length })),
  "mail.list": ({ folder }) => ({ messages: mail[folder] ?? [], more: false }),
  "mail.read": ({ folder, uid }) => Object.assign(mail[folder]!.find((m) => m.uid === uid)!, { seen: true }),
  "mail.openFile": () => ({ state: "opened" }),
  "mail.flag": ({ folder, uid, seen }) => { mail[folder]!.find((m) => m.uid === uid)!.seen = seen; return {}; },
  "mail.move": ({ folder, uid, to }) => { (mail[to] ??= []).unshift(...mail[folder]!.splice(mail[folder]!.findIndex((m) => m.uid === uid), 1)); return {}; },
  "mail.send": ({ draft }) => { (mail["Sent"] ??= []).unshift(letter(Date.now() % 100_000, plants, draft.subject, 0, true, draft.text, { to: draft.to[0] })); return {}; },
  "usage.daily": () => [612_000, 148_000, 0, 874_000, 431_000, 902_000, 424_000].map((tokens, i) => ({ day: new Date(now - (6 - i) * 86_400_000).toLocaleDateString("sv"), tokens })).filter((d) => d.tokens > 0),
  "usage.summary": () => [
    { project: app[1], model: "sonnet", turns: 31, inputTokens: 2_184_000, outputTokens: 212_000, workMs: 5 * 3_600_000 },
    { project: api[1], model: "haiku", turns: 12, inputTokens: 384_000, outputTokens: 41_000, workMs: 3_600_000 },
    { project: web[1], model: "sonnet", turns: 9, inputTokens: 512_000, outputTokens: 58_000, workMs: 2 * 3_600_000 },
  ],
  "projects.builds": () => ({ problem: null, builds: [] }),
  "projects.list": () => [
    {
      name: plants, vaultPath: `/Users/demo/Vaults/${plants}`, waiting: [], jobs: [{ title: tr("Aktualizacja opisu w sklepie", "Update the store description"), about: tr("Claude porównuje opis aplikacji z tym, co naprawdę umie, i proponuje poprawki.", "Claude compares the app's description with what it really does and suggests corrections."), prompt: tr("Porównaj opis aplikacji w sklepie z obecnymi funkcjami.\n\nZaproponuj poprawki, niczego nie publikuj.", "Compare the store description with the app's current features.\n\nSuggest corrections, publish nothing.") }, { title: tr("Przegląd tłumaczeń", "Translation review"), about: tr("Claude szuka brakujących i niespójnych tekstów w obu językach.", "Claude looks for missing and inconsistent texts in both languages."), prompt: tr("Sprawdź pliki tłumaczeń: brakujące klucze i niespójne nazwy.", "Check the translation files for missing keys and inconsistent names.") }], deviceChecks: [tr("UI-09 — powiadomienie o podlewaniu na prawdziwym telefonie", "UI-09 — watering notification on a real phone")], problems: [],
      state: { heading: tr("Stan bieżący", "Current state"), text: tr("**Wersja 0.4** jest na telefonach testowych.\n- przypomnienia o podlewaniu w toku\n- eksport do PDF czeka na poprawkę po kontroli wyniku", "**Version 0.4** is on the test phones.\n- watering reminders in progress\n- PDF export waits for a fix after the result check"), source: tr("Stan.md", "State.md") },
      plan: {
        updated: "2026-12-21",
        stages: [{ id: "S1", name: tr("Podstawy: lista i karta rośliny", "Basics: plant list and card"), done: 18, total: 18, active: 0 }, { id: "S2", name: tr("Przypomnienia i eksport", "Reminders and export"), done: 7, total: 12, active: 2 }, { id: "S3", name: tr("Wydanie w sklepach", "Store release"), done: 1, total: 9, active: 0 }],
        decisions: [{ id: "O1", question: tr("Czy przypomnienia mają działać bez konta?", "Should reminders work without an account?"), recommendation: tr("Tak, lokalnie na telefonie (opcja A)", "Yes, locally on the phone (option A)"), blocks: "UI-15 … UI-17" }],
        blockers: [{ id: "B1", text: tr("Konto w sklepie czeka na weryfikację.", "The store account is waiting for verification."), who: tr("właściciel", "owner") }],
        active: [{ id: "UI-11", title: tr("Przypomnienia o podlewaniu z tygodniowym harmonogramem", "Watering reminders"), stage: tr("Przypomnienia i eksport", "Reminders and export"), note: "", details: null }],
        next: [{ id: "UI-12", title: tr("Ekran rośliny: historia podlewań", "Plant screen: watering history"), stage: tr("Przypomnienia i eksport", "Reminders and export"), note: "", details: null }],
      },
      repos: [
        { name: app[1], path: `${projects}/${plants}/${app[1]}`, branch: "main", uncommitted: 0, unpushed: 1, commits: [commit("4c1e9a70", 3, "UI-10: the plant card shows the last watering date")] },
        { name: api[1], path: `${projects}/${plants}/${api[1]}`, branch: "main", uncommitted: 0, unpushed: 0, commits: [commit("b81f02d3", 26, "API-7: rename waterEveryDays and keep the old field for one release")] },
      ],
    },
    {
      name: trips, vaultPath: `/Users/demo/Vaults/${trips}`, jobs: [{ title: tr("Pomiar szybkości strony", "Measure page speed"), about: tr("Claude mierzy czas wczytania najważniejszych stron i wskazuje najwolniejsze miejsca.", "Claude measures how fast the main pages load and points out the slowest places."), prompt: tr("Zmierz czas wczytania strony głównej i kalkulatora.", "Measure the load time of the home page and the calculator.") }], waiting: [tr("Wybrać dostawcę map: koszty i limity są w notatce „Mapy — porównanie”.", "Choose a map provider: costs and limits are in the note “Maps — comparison”.")], deviceChecks: [], problems: [], plan: null,
      state: { heading: tr("Stan w skrócie", "State in brief"), text: tr("Prototyp liczy czas przejazdu dla trzech środków transportu.", "The prototype calculates travel time for three means of transport."), source: "Start.md" },
      repos: [{ name: web[1], path: `${projects}/${trips}/${web[1]}`, branch: "main", uncommitted: 2, unpushed: 0, commits: [commit("0d9a6e15", 50, "Travel time: count transfers between lines")] }],
    },
  ],
  "projects.flows": ({ name }) => ({
    folder: `/Users/demo/Vaults/${plants}/${tr("Przepływy", "Flows")}`,
    flows: name !== plants ? [] : [{ id: tr("logowanie", "sign-in"), savedAt: ago(4000), problem: null, changed: [`${app[1]}/src/services/auth/sessionRecoveryCoordinator.ts`], flow: loginFlow(app[1], api[1]) }],
  }),
  "projects.github": ({ name }) => name !== plants ? [] : [
    { name: app[1], problem: null, fetchedAt: ago(2), ci: ci("ok", 180), prs: [{ number: 12, title: tr("Przypomnienia o podlewaniu", "Watering reminders"), url: tr("https://github.com/demo/zielnik/pull/12", "https://github.com/demo/herbarium/pull/12"), draft: true, review: "waiting", checks: "running", headSha: "4c1e9a70b2d84f6e9a1c3d5e7f90123456789abc" }] },
    { name: api[1], problem: null, fetchedAt: ago(2), ci: ci("failed", 40), prs: [] },
  ],
  "github.overview": () => ({ readAt: ago(3), projects: [{ name: plants, repos: [{ name: api[1], path: `${projects}/${plants}/${api[1]}`, problem: null, fetchedAt: ago(3), ci: ci("failed", 40), prs: [] }] }] }),
  "workflow.get": () => ({
    version: 3,
    config: { common: { ...englishRules, check: { commands: { [`${projects}/${plants}/${app[1]}`]: ["pnpm check"] } } }, projects: { [plants]: { title: { format: "{id} {title}" } } } },
    versions: [{ version: 3, savedAt: ago(5), note: tr("Tytuł (Zielnik): zmiana", "Title (Herbarium): change") }, { version: 2, savedAt: ago(900), note: tr("Sprawdzenie wyniku: włączone", "Result check: on") }, { version: 1, savedAt: ago(4000), note: tr("Pierwsza wersja", "First version") }],
    guesses: { task: { accepted: 19, total: 21 }, choose: { accepted: 12, total: 20 } },
  }),
  "workflow.connectors": () => [{ name: "Expo", connected: true, tools: 57, readOnly: 41 }, { name: "GitHub", connected: true, tools: 34, readOnly: 20 }, { name: "Google Drive", connected: false, tools: 0, readOnly: 0 }],
  "workflow.try": () => [{ order: tr("dokończ przypomnienia i uruchom testy", "finish the reminders and run the tests"), project: plants, now: tr("zadanie UI-11", "task UI-11"), tried: tr("zadanie UI-11", "task UI-11") }, { order: tr("popraw ekran rośliny", "fix the plant screen"), project: plants, now: tr("idzie tak, jak napisane", "goes as written"), tried: tr("lista do wyboru (2)", "a list to choose from (2)") }],
  "notes.vaults": () => [notebook, trips, plants],
  "notes.meaning": () => ({ indexed: 7, total: 7, state: "idle" }),
  "notes.agenda": () => ({
    sections: [
      { title: tr("Otwarte", "Open"), status: "aktywny", tasks: [
        { text: tr("Odnowić domenę aplikacji — przypomnienie: **2027-03-01**", "Renew the app's domain — reminder: **2027-03-01**"), due: "2027-03-01", path: tr("Notatki/Zadania.md", "Notes/Tasks.md"), line: 3, raw: tr("- [ ] Odnowić domenę aplikacji", "- [ ] Renew the app's domain") },
        { text: tr("Umówić testerów wersji 0.4", "Arrange testers for version 0.4"), due: null, path: tr("Notatki/Zadania.md", "Notes/Tasks.md"), line: 4, raw: tr("- [ ] Umówić testerów wersji 0.4", "- [ ] Arrange testers for version 0.4") },
      ] },
      { title: tr("Oczekujące", "Waiting"), status: "odroczony", tasks: [{ text: tr("Odpowiedź drukarni w sprawie próbnego wydruku", "Reply from the print shop about the test print"), due: null, path: tr("Notatki/Zadania.md", "Notes/Tasks.md"), line: 8, raw: tr("- [ ] Odpowiedź drukarni", "- [ ] Reply from the print shop") }] },
    ],
    plans: [{ path: tr("Notatki/Plany/Wydanie Zielnika.md", "Notes/Plans/Herbarium release.md"), title: tr("Wydanie Zielnika", "Herbarium release"), updated: "2026-12-18", status: "aktywny" }],
  }),
  // As the runtime does: a snippet only for a question, and nothing for words no note holds.
  "notes.search": ({ query, vault, limit }) => vault === "Poranny briefing" ? [] : notes.filter((n) => (!vault || n.vault === vault) && fold(`${n.title} ${n.snippet} ${n.text}`).includes(fold(String(query ?? "").trim()))).slice(0, Number(limit)).map(({ path, title, vault, snippet }) => ({ path, title, vault, snippet: String(query ?? "").trim() ? snippet : "" })),
  // One written answer: the demo has no Claude to ask.
  "notes.ask": ({ question }) => fold(String(question)).includes(tr("przypomn", "remind"))
    ? { answer: tr("Przypomnienia działają lokalnie na telefonie, bez konta, więc aplikacja pomaga także tam, gdzie nie ma zasięgu.", "Reminders work locally on the phone, without an account, so the app also helps where there is no signal."), sources: [notes[1]!].map(({ path, title, vault }) => ({ path, title, vault })) }
    : { answer: null, sources: [] },
  "notes.read": ({ path }) => { const { title, text } = notes.find((n) => n.path === path) ?? notes[1]!; return { path, title, text, truncated: false }; },
  "notes.raw": ({ path }) => { const { title, text } = notes.find((n) => n.path === path) ?? notes[1]!; return { path, text: `---\ntype: ${tr("notatka", "note")}\n---\n# ${title}\n\n${text}`, hash: "h" }; },
  "calendar.reminders": () => [{ id: "m1", title: tr("Podlać kaktusy w biurze", "Water the cacti at the office"), category: "private", startAt: new Date().setHours(8, 0, 0, 0), endAt: new Date().setHours(8, 0, 0, 0) + 900_000, tz: "Europe/Warsaw", published: null, conflict: null, reminder: { doneAt: null, notifiedAt: null } }],
  "calendar.range": ({ from, to }) => {
    const at = (day: number, hour: number) => new Date().setHours(0, 0, 0, 0) + day * 86_400_000 + hour * 3_600_000;
    return {
      blocks: [
        { id: "m1", title: tr("Podlać kaktusy w biurze", "Water the cacti at the office"), category: "private", startAt: at(0, 8), endAt: at(0, 8) + 900_000, tz: "Europe/Warsaw", published: null, conflict: null, reminder: { doneAt: null, notifiedAt: null } },
        { id: "b1", title: tr("Zielnik: przypomnienia", "Herbarium: reminders"), category: "work", startAt: at(0, 9), endAt: at(0, 12), tz: "Europe/Warsaw", published: null, conflict: null, reminder: null },
        { id: "b2", title: tr("Siłownia", "Gym"), category: "private", startAt: at(0, 17), endAt: at(0, 18.5), tz: "Europe/Warsaw", published: null, conflict: null, reminder: null },
        // The rest of the week, on whatever day the demo runs.
        ...([[-6, 9, 11, tr("Zielnik: ekran rośliny", "Herbarium: plant screen"), "work"], [-5, 10, 12.5, tr("Trasa: mapa postojów", "Route: map of stops"), "work"], [-5, 18, 19, tr("Basen", "Swimming pool"), "private"], [-4, 9, 12, tr("Zielnik: wydanie 0.4", "Herbarium: release 0.4"), "work"], [-3, 14, 16, tr("Trasa: kalkulator", "Route: calculator"), "work"], [-2, 9, 10.5, tr("Porządki w notatkach", "Tidy up notes"), "private"], [-1, 11, 13, tr("Targ kwiatowy", "Flower market"), "private"], [2, 10, 12, tr("Zielnik: opis sklepu", "Herbarium: store description"), "work"], [3, 17, 18.5, tr("Siłownia", "Gym"), "private"], [4, 9, 11, tr("Trasa: mapa postojów", "Route: map of stops"), "work"], [5, 13, 15, tr("Zielnik: zdjęcia", "Herbarium: photos"), "work"]] as const)
          .map(([day, start, end, title, category], i) => ({ id: `w${i}`, title, category, startAt: at(day, start), endAt: at(day, end), tz: "Europe/Warsaw", published: null, conflict: null, reminder: null })),
        { id: "b3", title: tr("Trasa: testy kalkulatora", "Route: calculator tests"), category: "work", startAt: at(1, 9), endAt: at(1, 11), tz: "Europe/Warsaw", published: null, conflict: null, reminder: null },
      ].filter((block) => block.startAt < to && block.endAt > from),
      events: [{ calendarId: "c", eventId: "e1", title: tr("Przegląd tygodnia", "Weekly review"), category: "work", startAt: at(0, 13), endAt: at(0, 13.5), startDate: null, endDate: null }].filter((event) => event.startAt < to && event.endAt > from),
      state: { access: "granted", error: null, calendars: [{ id: "c", account: "demo@example.com", name: tr("Praca", "Work"), category: "work", selected: true, writable: true, syncedAt: 1 }] },
    };
  },
  "sessions.list": () => sessions.map(({ messages: _, ...session }) => session),
  "sessions.read": ({ id }) => ({ earlier: id === "s1", messages: sessions.find((s) => s.id === id)!.messages }),
  "automations.list": () => [
    { id: tr("poranne-podsumowanie", "morning-summary"), description: tr("Codzienny przegląd: co wymaga decyzji, co Claude skończył od wczoraj i stan CI w projektach.", "Daily overview: what needs a decision, what Claude has finished since yesterday and the CI state of the projects."), prompt: tr("Przygotuj poranny przegląd.\n\n1. Przeczytaj stan projektów w sejfach.\n2. Sprawdź CI i otwarte PR-y.\n3. Zapisz przegląd w sejfie Notatki.", "Prepare the morning overview.\n\n1. Read the state of the projects in the vaults.\n2. Check CI and open PRs.\n3. Save the overview in the Notes vault."), changedAt: "2026-12-20T07:00:00.000Z", schedule: { enabled: true, time: "06:30", repeat: "week", days: [1, 2, 3, 4, 5], repositoryId: "r1" }, nextAt: closest("06:30", [1, 2, 3, 4, 5], 1), lastAt: closest("06:30", [1, 2, 3, 4, 5], -1), failure: null },
    { id: tr("tygodniowy-raport", "weekly-report"), description: tr("W poniedziałek: co zostało zrobione w zeszłym tygodniu i co jest następne.", "On Monday: what was done last week and what comes next."), prompt: tr("Napisz raport z tygodnia na podstawie planów projektów i historii gita.", "Write a weekly report from the project plans and the git history."), changedAt: "2026-12-15T07:00:00.000Z", schedule: { enabled: true, time: "08:00", repeat: "week", days: [1], repositoryId: "r1" }, nextAt: closest("08:00", [1], 1), lastAt: closest("08:00", [1], -1), failure: null },
    { id: tr("nowe-wersje-bibliotek", "new-library-versions"), description: tr("Sprawdza, które biblioteki mają nowe wersje, i opisuje, co zmienią.", "Checks which libraries have new versions and describes what they change."), prompt: tr("Sprawdź wersje bibliotek w projektach i opisz zmiany.", "Check the library versions in the projects and describe the changes."), changedAt: "2026-12-12T07:00:00.000Z", schedule: { enabled: true, time: "18:30", repeat: "week", days: [3, 6], repositoryId: "r3" }, nextAt: closest("18:30", [3, 6], 1), lastAt: closest("18:30", [3, 6], -1), failure: null },
    { id: tr("nieaktualne-notatki", "outdated-notes"), description: tr("Szuka w notatkach zdublowanych i nieaktualnych wpisów.", "Looks for duplicate and outdated entries in the notes."), prompt: tr("Znajdź w notatkach wpisy zdublowane i nieaktualne. Niczego nie usuwaj.", "Find duplicate and outdated entries in the notes. Delete nothing."), changedAt: "2026-12-08T07:00:00.000Z", schedule: { enabled: false, time: "20:00", repeat: "week", days: [7], repositoryId: "r1" }, nextAt: null, lastAt: null, failure: null },
  ],
};

export const invoke = invokeWith({ ...handlers, ...demo });
