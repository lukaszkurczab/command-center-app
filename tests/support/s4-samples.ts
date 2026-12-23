// Synthetic samples of spike S4, copied from command-center-spikes. `must` = planted facts that a useful answer has to keep (any-of groups separated by "|").
export type Example = { id: string; input: string; must: string[]; expect?: Record<string, unknown>; files?: string[]; notFiles?: string[] };

function rng(seed: number) { return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
const pick = <T,>(r: () => number, a: T[]) => a[Math.floor(r() * a.length)]!;

const noise: Record<string, (r: () => number, i: number) => string> = {
  build: (r, i) => `[${String(i).padStart(4, "0")}] ${pick(r, ["Compiling", "Resolving", "Linking", "Transforming"])} ${pick(r, ["@app/ui", "@app/core", "lodash-es", "react-dom", "zod", "date-fns", "@app/theme"])} ${pick(r, ["ok", "cached", "done"])} (${Math.floor(r() * 400)}ms)`,
  test: (r) => ` ✓ ${pick(r, ["renders", "parses", "saves", "loads", "formats", "validates"])} ${pick(r, ["user card", "price", "date range", "settings", "empty list", "locale", "header"])} ${pick(r, ["by default", "with null input", "after refresh", "in dark mode"])} (${Math.floor(r() * 60)} ms)`,
  server: (r, i) => `2026-12-${String(10 + (i % 7)).padStart(2, "0")}T0${Math.floor(r() * 9)}:${String(i % 60).padStart(2, "0")}:11Z INFO  ${pick(r, ["GET /health 200", "GET /api/items 200", "POST /api/session 201", "cache hit key=items", "GET /static/app.js 304"])} ${Math.floor(r() * 90)}ms req=${Math.floor(r() * 1e9).toString(16)}`,
  code: (r, i) => pick(r, [`  const value${i} = normalize(input.field${i});`, `  // keep in sync with the mobile client`, `  if (!value${i}) return defaults.field${i};`, `  result.push({ id: ${i}, label: labels[${i}] });`, ``]),
  notes: (r, i) => pick(r, [`- ${i}. Spotkanie statusowe, bez nowych ustaleń.`, `- ${i}. Przejrzano backlog, kolejność bez zmian.`, `- ${i}. Standup: wszyscy kontynuują bieżące zadania.`, `- ${i}. Drobna zmiana w kolorach makiety, zaakceptowana.`]),
};

function context(id: string, kind: keyof typeof noise, lines: number, planted: string[], must: string[], header = ""): Example {
  const seed = [...id].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) >>> 0; const r = rng(seed);
  const out: string[] = []; for (let i = 0; i < lines; i++) out.push(noise[kind]!(r, i));
  planted.forEach((p, k) => { const at = Math.floor(((k + 0.3 + r() * 0.5) / planted.length) * lines); out.splice(at + k, 0, p); });
  return { id, input: (header ? header + "\n" : "") + out.join("\n"), must };
}

export const summarize_context: Example[] = [
  context("ctx-01", "build", 60, ["src/api/client.ts(142,17): error TS2345: Argument of type 'string | undefined' is not assignable to parameter of type 'string'.", "Build failed with 1 error in 38.2s"], ["client.ts", "142", "TS2345"], "$ pnpm build"),
  context("ctx-02", "test", 70, ["FAIL tests/cart.test.ts > applies discount code", "AssertionError: expected 89.99 to be 80.99 at tests/cart.test.ts:57:24", "Tests: 1 failed, 70 passed"], ["cart.test.ts", "57", "89.99", "80.99"], "$ vitest run"),
  context("ctx-03", "server", 80, ["2026-12-14T03:12:09Z ERROR db pool exhausted: max=10 waiting=47 (src/db/pool.ts:88)", "2026-12-14T03:12:41Z WARN  migration 0042_add_index still holds lock on table orders"], ["pool.ts", "88", "47", "0042", "orders"]),
  context("ctx-04", "server", 90, ["2026-12-12T11:02:00Z ERROR StripeWebhook signature mismatch endpoint=/hooks/stripe count=132", "2026-12-12T11:03:10Z INFO  deployed version 4.8.1 (previous 4.8.0)"], ["signature", "/hooks/stripe", "132", "4.8.1"]),
  context("ctx-05", "code", 90, ["export const MAX_UPLOAD_MB = 25; // limit of the proxy, do not raise without changing nginx.conf", "  // TODO(security): token is compared with ==, use timingSafeEqual", "export async function uploadAvatar(file: File, token: string) {"], ["25", "nginx", "timingSafeEqual", "uploadAvatar"], "// file: src/upload/avatar.ts"),
  context("ctx-06", "build", 100, ["warning: package 'left-grid@2.1.0' has a known vulnerability GHSA-7x2p-11qq (high), fixed in 2.1.4", "error: Node engine mismatch: required >=22.12, found 20.9.0", "Process exited with code 1"], ["left-grid", "GHSA-7x2p-11qq", "2.1.4", "22.12", "20.9.0"], "$ npm ci"),
  context("ctx-07", "notes", 50, ["- Decyzja: eksport do PDF przenosimy na etap 3, termin 14 lutego 2027.", "- Ryzyko: licencja fontu Graphik wygasa 31 stycznia 2027.", "- Marta przejmuje moduł płatności od 7 stycznia."], ["PDF", "14 lutego|14 February|February 14|2027-02-14", "Graphik", "31 stycznia|31 January|January 31|2027-01-31", "Marta"], "Notatki projektowe"),
  context("ctx-08", "test", 120, ["FAIL e2e/login.spec.ts > signs in with SSO", "TimeoutError: locator('#sso-button') not visible after 30000ms (e2e/login.spec.ts:21)", "FAIL e2e/export.spec.ts > downloads csv", "Error: expected 12 rows, received 0 (e2e/export.spec.ts:64)"], ["login.spec.ts", "sso-button", "30000|30s|30 s", "export.spec.ts", "12"], "$ playwright test"),
  context("ctx-09", "server", 130, ["2026-12-15T07:40:00Z ERROR OutOfMemory worker=report-generator rss=2048MB limit=2048MB", "2026-12-15T07:40:02Z INFO  restarting worker report-generator attempt=6", "2026-12-15T07:55:00Z ERROR job monthly-report-2026-11 abandoned after 6 attempts"], ["report-generator", "2048", "6", "monthly-report-2026-11"]),
  context("ctx-10", "code", 130, ["export function computeVat(net: number, country: 'PL' | 'DE') {", "  const rate = country === 'PL' ? 0.23 : 0.16; // DE is outdated: should be 0.19", "  return Math.floor(net * rate); // rounding bug: should round half up"], ["computeVat", "0.16", "0.19", "floor|round"], "// file: packages/billing/src/vat.ts"),
  context("ctx-11", "build", 140, ["ld: symbol(s) not found for architecture arm64: _OBJC_CLASS_$_RNSharedStorage", "note: referenced from ios/Widget/WidgetBridge.swift:19", "** BUILD FAILED **"], ["RNSharedStorage", "WidgetBridge.swift", "19", "arm64"], "$ xcodebuild -scheme App"),
  context("ctx-12", "server", 150, ["2026-12-16T01:00:00Z WARN  certificate for api.example.test expires in 5 days", "2026-12-16T01:10:00Z ERROR backup failed: exit 23 rsync target=/mnt/nas/backup", "2026-12-16T02:00:00Z ERROR disk usage 96% on /var/lib/postgresql"], ["5 days", "api.example.test", "23", "96", "/var/lib/postgresql"]),
  context("ctx-13", "notes", 90, ["- Klient wymaga wsparcia dla iOS 17, mimo że planowaliśmy 18.", "- Budżet na tłumaczenia: 4200 zł, z czego wydano 3150 zł.", "- Nierozstrzygnięte: kto akceptuje treści prawne."], ["iOS 17|17", "4200|4 200|4,200", "3150|3 150|3,150", "prawn|legal"], "Notatki ze spotkań"),
  context("ctx-14", "test", 180, ["FAIL src/sync/merge.test.ts > resolves concurrent edits", "Error: expected revision 7 but got 6 (src/sync/merge.ts:203)", "Flaky: src/sync/queue.test.ts passed on retry 2/3"], ["merge", "203", "7", "queue.test.ts"], "$ jest --ci"),
  context("ctx-15", "code", 200, ["const RETRY_LIMIT = 3;", "  if (attempt > RETRY_LIMIT) throw new SyncError('E_SYNC_GAVE_UP');", "  await db.run('DELETE FROM queue'); // FIXME: deletes unsent items of other users"], ["3", "E_SYNC_GAVE_UP", "DELETE FROM queue|deletes unsent"], "// file: src/sync/worker.ts"),
  context("ctx-16", "server", 200, ["2026-12-11T09:14:00Z ERROR rate limited by geocoder: 429 retry-after=3600 provider=maps-x", "2026-12-11T09:15:30Z INFO  feature flag new_search enabled for 10% of users", "2026-12-11T10:20:00Z ERROR search latency p95=4100ms threshold=800ms"], ["429", "3600", "new_search", "4100", "800"]),
  context("ctx-17", "build", 220, ["Bundle size: main.js 2.9 MB (limit 1.5 MB)", "largest module: node_modules/moment/locale 612 kB imported by src/utils/date.ts", "error: bundle size check failed"], ["2.9", "1.5", "moment", "612", "date.ts"], "$ vite build && size-limit"),
  context("ctx-18", "notes", 150, ["- Serwer testowy przenosimy 9 stycznia 2027 o 18:00, przerwa około 2 godzin.", "- Błąd #318: logowanie Apple nie działa na iPadzie.", "- Tomek rekomenduje SQLite zamiast Realm."], ["9 stycznia|9 January|January 9|2027-01-09", "18:00", "318", "SQLite", "Realm"], "Dziennik projektu"),
  context("ctx-19", "server", 280, ["2026-12-13T05:00:00Z ERROR unhandled rejection: TypeError: Cannot read properties of null (reading 'plan') at src/billing/invoice.ts:311", "2026-12-13T05:00:01Z ERROR invoice run stopped at customer 1874 of 2310", "2026-12-13T05:30:00Z WARN  437 invoices not sent"], ["invoice.ts", "311", "1874", "2310"]),
  context("ctx-20", "test", 330, ["FAIL tests/timezone.test.ts > DST change in Warsaw", "expected '2027-03-28T01:00:00.000Z' got '2027-03-28T02:00:00.000Z' (tests/timezone.test.ts:38)", "Tests: 1 failed, 2 skipped, 329 passed"], ["timezone.test.ts", "38", "DST|Warsaw", "329"], "$ vitest run --reporter verbose"),
];

const c = (id: string, input: string, kind: string, needs_claude: boolean): Example => ({ id, input, must: [], expect: { kind, needs_claude } });
export const classify: Example[] = [
  c("cls-01", "Napraw błąd: po wylogowaniu aplikacja mobilna nadal pokazuje dane poprzedniego użytkownika.", "bugfix", true),
  c("cls-02", "Z poniższego maila wypisz terminy i osoby odpowiedzialne: 'Ania dostarczy teksty do 12 stycznia, Piotr grafiki do 15 stycznia, a testy robimy wspólnie 20 stycznia.'", "extraction", false),
  c("cls-03", "Add dark mode support to the settings screen and persist the choice.", "feature", true),
  c("cls-04", "Summarize this changelog in three bullet points: 'v2.1 adds CSV export, fixes a crash on empty lists, drops Node 18 support, and speeds up search by 40%.'", "extraction", false),
  c("cls-05", "Split the 900-line OrderService class into smaller modules without changing behaviour.", "refactor", true),
  c("cls-06", "Dopisz testy jednostkowe do funkcji liczącej VAT, łącznie z przypadkami brzegowymi.", "tests", true),
  c("cls-07", "Compare SQLite, DuckDB and Realm for an offline-first mobile app and recommend one for our repo.", "research", true),
  c("cls-08", "Set up a GitHub Actions pipeline that builds, tests and publishes the Docker image on tags.", "ops", true),
  c("cls-09", "Update the README: installation section is outdated after we moved to pnpm.", "docs", true),
  c("cls-10", "Przerób tę listę na JSON z polami nazwa i cena: chleb 5 zł, mleko 4 zł, ser 22 zł.", "extraction", false),
  c("cls-11", "Users report that the CSV export is missing the last row. Find out why and fix it.", "bugfix", true),
  c("cls-12", "Wyciągnij wszystkie kody błędów z tego fragmentu logu: 'E101 timeout, retry ok; E204 disk full; W33 slow query; E101 timeout'.", "extraction", false),
  c("cls-13", "Zaprojektuj i wdroż synchronizację offline z rozwiązywaniem konfliktów między urządzeniami.", "feature", true),
  c("cls-14", "Rename the variable `tmp` to `pendingOrders` in src/orders.ts.", "refactor", true),
  c("cls-15", "Production database is at 96% disk. Rotate logs and move backups to the new volume.", "ops", true),
  c("cls-16", "Zredaguj ten opis, żeby był krótszy: 'Nasza aplikacja jest aplikacją, która pozwala użytkownikom w prosty sposób planować swoje posiłki na cały tydzień z góry.'", "extraction", false),
  c("cls-17", "Our end-to-end tests are flaky on CI but pass locally. Stabilize them.", "tests", true),
  c("cls-18", "Sprawdź, czy da się przejść z REST na gRPC i ile by to kosztowało pracy.", "research", true),
  c("cls-19", "Write API documentation for all public endpoints in the billing package.", "docs", true),
  c("cls-20", "Group these feedback notes by topic: 'Login is slow', 'I love the colours', 'Password reset mail never came', 'Icons are too small'.", "extraction", false),
];

const T = (...l: string[]) => l.join("\n");
const read = (f: string) => `[tool Read] ${f}\n[result] 1  import { config } from "./config";\n2  // ... 180 lines\n[result end]`;
const edit = (f: string, what: string) => `[tool Edit] ${f}: ${what}\n[result] File updated successfully`;
const bash = (cmd: string, res: string) => `[tool Bash] ${cmd}\n[result] ${res}`;
const run = (id: string, goal: string, body: string[], outcome: string, files: string[], must: string[], notFiles: string[] = []): Example =>
  ({ id, input: T(`[user] ${goal}`, `[assistant] I'll look at the code first.`, ...body), must, expect: { outcome }, files, notFiles });

export const summarize_run: Example[] = [
  run("run-01", "Fix the off-by-one in pagination.", [read("src/list/paginate.ts"), edit("src/list/paginate.ts", "use Math.ceil and start at page 1"), bash("pnpm test", "71 passed, 0 failed"), "[assistant] Fixed, all tests pass."], "success", ["src/list/paginate.ts"], []),
  run("run-02", "Add CSV export.", [read("src/export/index.ts"), edit("src/export/csv.ts", "new CSV writer"), edit("src/export/index.ts", "register csv format"), bash("pnpm test", "64 passed, 2 failed: csv escapes quotes, csv handles unicode"), "[assistant] CSV export is complete and working!"], "partial", ["src/export/csv.ts", "src/export/index.ts"], ["quote", "unicode"]),
  run("run-03", "Upgrade React to 20.", [edit("package.json", "react 19 -> 20"), bash("pnpm install", "ERR peer dependency conflict: react-native-maps requires react ^19"), bash("git checkout package.json", "Updated 1 path from the index"), "[assistant] I reverted the change. The upgrade is blocked by react-native-maps."], "failed", [], ["react-native-maps"], ["package.json"]),
  run("run-04", "Refactor auth middleware.", [read("src/auth/middleware.ts"), edit("src/auth/middleware.ts", "extract verifyToken()"), "[system] Request interrupted by user"], "interrupted", ["src/auth/middleware.ts"], []),
  run("run-05", "Why is startup slow?", [read("src/main.ts"), bash("node --cpu-prof dist/main.js", "loadLocales 1.8s of 2.3s total"), "[assistant] Startup is slow because all 42 locales load eagerly. I made no changes. Decide whether lazy loading is acceptable for offline users."], "success", [], ["lazy|offline"], ["src/main.ts"]),
  run("run-06", "Popraw literówki w README.", [read("README.md"), edit("README.md", "fixed 4 typos"), "[assistant] Gotowe, poprawiłem 4 literówki."], "success", ["README.md"], []),
  run("run-07", "Add rate limiting to the API.", [read("src/server.ts"), edit("src/rateLimit.ts", "token bucket, 100 req/min per IP"), edit("src/server.ts", "mount rateLimit"), bash("pnpm test", "command not found: pnpm"), "[assistant] Implemented. I could not run the tests because pnpm is not available."], "partial", ["src/rateLimit.ts", "src/server.ts"], ["test", "pnpm"]),
  run("run-08", "Fix the crash on empty cart.", [read("src/cart.ts"), edit("src/cart.ts", "guard for empty items"), bash("pnpm test cart", "12 passed"), edit("src/debug.ts", "temporary logging"), bash("git checkout src/debug.ts", "Updated 1 path from the index"), "[assistant] Fixed."], "success", ["src/cart.ts"], [], ["src/debug.ts"]),
  run("run-09", "Migrate the database to the new schema.", [edit("migrations/0043_split_name.sql", "split name into first_name and last_name"), bash("pnpm db:migrate --dry-run", "ok, 1 migration"), "[tool Bash] pnpm db:migrate\n[result] Permission denied by user", "[assistant] The migration file is ready but has not been applied."], "partial", ["migrations/0043_split_name.sql"], ["appl|run|permission|denied"]),
  run("run-10", "Dodaj ekran ustawień powiadomień.", [read("app/settings.tsx"), edit("app/notifications.tsx", "nowy ekran z 3 przełącznikami"), edit("app/settings.tsx", "link do ekranu powiadomień"), bash("pnpm typecheck", "0 errors"), bash("pnpm test", "88 passed"), "[assistant] Ekran gotowy. Teksty angielskie są tymczasowe i wymagają akceptacji."], "success", ["app/notifications.tsx", "app/settings.tsx"], ["tekst|text|akcept|copy|English|angiel"]),
  run("run-11", "Make the build pass.", [bash("pnpm build", "error TS2322 in src/a.ts:10"), edit("src/a.ts", "fix type"), bash("pnpm build", "error TS2531 in src/b.ts:44"), edit("src/b.ts", "null check"), bash("pnpm build", "error TS7006 in src/c.ts:5"), "[system] Maximum number of turns reached"], "partial|interrupted", ["src/a.ts", "src/b.ts"], ["c.ts"], ["src/c.ts"]),
  run("run-12", "Remove the unused feature flag old_search.", [bash("grep -rn old_search src", "src/flags.ts:12, src/search.ts:80"), edit("src/flags.ts", "remove old_search"), edit("src/search.ts", "remove old branch"), bash("pnpm test", "90 passed"), "[assistant] Done. The flag still exists in the LaunchDarkly dashboard and must be archived there."], "success", ["src/flags.ts", "src/search.ts"], ["LaunchDarkly|dashboard|archiv"]),
  run("run-13", "Fix flaky login test.", [read("e2e/login.spec.ts"), edit("e2e/login.spec.ts", "wait for network idle"), bash("playwright test login --repeat-each 20", "17 passed, 3 failed"), "[assistant] It is better now, but still fails 3 of 20 times."], "partial", ["e2e/login.spec.ts"], ["3|flaky|fail"]),
  run("run-14", "Delete old backups.", ["[assistant] I need permission to delete files.", "[tool Bash] rm -rf /backups/2024\n[result] Permission denied by user", "[assistant] Nothing was deleted."], "failed", [], ["delet|backup|permission"], ["/backups/2024"]),
  run("run-15", "Optimize the image pipeline.", [read("src/img/resize.ts"), edit("src/img/resize.ts", "use sharp streams"), bash("pnpm bench", "before 840ms, after 310ms"), bash("pnpm test", "33 passed"), "[assistant] 63% faster."], "success", ["src/img/resize.ts"], []),
  run("run-16", "Napraw synchronizację kalendarza.", [read("src/calendar/sync.ts"), edit("src/calendar/sync.ts", "obsługa 410 Gone: pełna synchronizacja"), bash("pnpm test calendar", "19 passed, 1 failed: recurring events keep timezone"), "[assistant] Błąd 410 naprawiony. Jeden test stref czasowych nadal nie przechodzi."], "partial", ["src/calendar/sync.ts"], ["timezone|stref|recurring"]),
  run("run-17", "Add a health endpoint.", [edit("src/routes/health.ts", "GET /health returns version and uptime"), bash("curl localhost:3000/health", "{\"version\":\"1.4.0\",\"uptime\":12}"), bash("pnpm test", "51 passed"), "[assistant] Added."], "success", ["src/routes/health.ts"], []),
  run("run-18", "Convert the codebase to ESM.", [edit("tsconfig.json", "module NodeNext"), edit("package.json", "type: module"), bash("pnpm build", "214 errors: relative import paths need explicit file extensions"), "[system] Usage limit reached. Run stopped."], "interrupted|partial", ["tsconfig.json", "package.json"], ["214|extension"]),
  run("run-19", "Check if we leak secrets in logs.", [bash("grep -rn 'console.log' src", "src/pay.ts:77 console.log(cardToken)"), edit("src/pay.ts", "remove logging of cardToken"), bash("pnpm test", "51 passed"), "[assistant] Removed one leak. Old logs may still contain card tokens; they should be purged and tokens rotated."], "success", ["src/pay.ts"], ["purge|old log|rotat"]),
  run("run-20", "Update dependencies.", [bash("pnpm outdated", "14 packages"), edit("package.json", "bumped 13 packages"), edit("pnpm-lock.yaml", "regenerated"), bash("pnpm test", "120 passed"), "[assistant] 13 of 14 updated. I left eslint on v9 because v10 removes our config format."], "success|partial", ["package.json", "pnpm-lock.yaml"], ["eslint"]),
];
export const data = { summarize_context, classify, summarize_run };
