import { locale, tr } from "@command-center/contracts";
import type {
  Approval, Backup, ClaudeModel, ClaudeProviderStatus, HostState, Review, RunFailureCode, RunStatus, RuntimeStatus, Series,
} from "@command-center/contracts";
import { ApiError } from "./api.ts";

const reasons: Record<string, string> = {
  mail_auth: tr("Serwer poczty nie przyjął hasła. Wpisz je ponownie.", "The mail server did not accept the password. Enter it again."),
  mail_unreachable: tr("Nie mogę połączyć się z serwerem poczty. Sprawdź adres serwera i połączenie z siecią.", "Can't connect to the mail server. Check the server address and your connection."),
  mail_failed: tr("Serwer poczty odrzucił tę operację.", "The mail server rejected this operation."),
  mail_keychain: tr("Pęk kluczy nie odpowiedział na czas. Jeśli macOS pyta o dostęp, zezwól i spróbuj ponownie.", "The Keychain did not answer in time. If macOS is asking for access, allow it and try again."),
  mail_scanner_missing: tr("Nie otwieram: brakuje skanera ClamAV, który sprawdza załączniki. Zainstaluj go poleceniem: brew install clamav", "Not opened: the ClamAV scanner, which checks attachments, is missing. Install it with: brew install clamav"),
  mail_signatures: tr("Nie otwieram: nie udało się pobrać aktualnej bazy wirusów. Sprawdź połączenie z siecią i spróbuj ponownie.", "Not opened: the current virus database could not be downloaded. Check your connection and try again."),
  mail_scan_failed: tr("Nie otwieram: skaner nie dokończył sprawdzania pliku.", "Not opened: the scanner did not finish checking the file."),
  mail_open_failed: tr("macOS nie otworzył tego pliku.", "macOS did not open this file."),
  mail_file_too_large: tr("Załącznik jest za duży. Limit to 50 MB.", "The attachment is too large. The limit is 50 MB."),
  analytics_key: tr("Google nie przyjął klucza. Wybierz aktualny plik klucza konta usługi.", "Google did not accept the key. Choose the current service account key file."),
  analytics_unreachable: tr("Nie mogę połączyć się z Google. Sprawdź połączenie z siecią.", "Can't connect to Google. Check your connection."),
  analytics_failed: tr("Źródło analityki odpowiedziało błędem. Spróbuj ponownie.", "The analytics source returned an error. Try again."),
  analytics_refused: tr("Serwer nie przyjął tego konta. Sprawdź, czy konto z klucza jest na liście w ustawieniach serwera i czy adres jest dokładnie taki jak w tych ustawieniach.", "The server did not accept this account. Check that the account from the key is on the list in the server settings and that the address matches those settings exactly."),
  analytics_source_off: tr("Serwer pod tym adresem nie ma jeszcze włączonej analityki. Trzeba ją najpierw wdrożyć po stronie projektu.", "The server at this address does not have analytics turned on yet. It has to be deployed on the project's side first."),
  analytics_source_unreachable: tr("Nie mogę połączyć się z serwerem. Sprawdź adres i połączenie z siecią.", "Can't connect to the server. Check the address and your connection."),
  not_absolute: tr("Podaj pełną ścieżkę, zaczynającą się od „/”.", "Enter a full path, starting with “/”."),
  not_found: tr("Ten katalog nie istnieje.", "This folder does not exist."),
  not_a_directory: tr("To jest plik, a nie katalog.", "This is a file, not a folder."),
  not_a_git_repository: tr("To nie jest repozytorium git. Wybierz główny katalog projektu.", "This is not a git repository. Choose the project's main folder."),
  too_broad: tr("Katalog domowy i katalogi nad nim są zbyt szerokie. Wybierz konkretny projekt.", "Your home folder and the folders above it are too broad. Choose a specific project."),
  workflow_changed: tr("Workflow zmienił się w międzyczasie. Otwórz zakładkę jeszcze raz i powtórz zmianę.", "The workflow changed in the meantime. Open the tab again and repeat the change."),
  workflow_invalid: tr("Tych ustawień nie da się zapisać. Sprawdź puste pola, liczbę poleceń (najwyżej pięć na repozytorium) i to, czy wzór tytułu ma {id} albo {title}.", "These settings can't be saved. Check for empty fields, the number of commands (at most five per repository) and that the title pattern has {id} or {title}."),
  workflow_check_broken: tr("Nie da się odczytać ustawień etapu „Sprawdzenie wyniku”. Zapisz go ponownie w zakładce Workflow.", "The settings of the “Result check” stage can't be read. Save it again in the Workflow tab."),
  access_denied: tr("Brak dostępu do katalogu. Sprawdź Ustawienia systemowe → Prywatność i ochrona → Pliki i katalogi.", "No access to the folder. Check System Settings → Privacy & Security → Files and Folders."),
  file_not_found: tr("Ten plik nie istnieje.", "This file does not exist."),
  not_a_file: tr("To nie jest zwykły plik.", "This is not a regular file."),
  not_text: tr("To nie jest plik tekstowy.", "This is not a text file."),
  too_large: tr("Tekst jest za długi. Limit to milion znaków.", "The text is too long. The limit is one million characters."),
  empty: tr("Plik jest pusty.", "The file is empty."),
  content_purged: tr("Treść tego zadania została już usunięta. Dodaj je od nowa.", "The content of this task has already been deleted. Add it again."),
  git_failed: tr("Nie udało się odczytać zmian z gita w tym repozytorium.", "The git changes in this repository could not be read."),
  not_executable: tr("Pod tą ścieżką nie ma programu, który można uruchomić.", "There is no program at this path that can be run."),
  no_worktree: tr("Ta praca nie ma jeszcze własnej kopii plików. Claude jej jeszcze nie zaczął.", "This task does not have its own copy of the files yet. Claude has not started it."),
  claude_path_missing: tr("Najpierw podaj ścieżkę do Claude Code w ustawieniach.", "Enter the path to Claude Code in Settings first."),
  no_answer: tr("Claude nie odpowiedział na czas. Spróbuj ponownie.", "Claude did not answer in time. Try again."),
  run_busy: tr("Poczekaj, aż praca się skończy.", "Wait until the task finishes."),
  not_merged: tr("Najpierw scal zmiany do swojej gałęzi.", "Merge the changes into your branch first."),
};

const codes: Record<string, string> = {
  CONFLICT: tr("Ta zmiana jest już zapisana albo dane zmieniły się w międzyczasie.", "This change is already saved, or the data changed in the meantime."),
  NOT_FOUND: tr("Nie ma już takiego elementu.", "This item no longer exists."),
  BACKUP_INVALID: tr("Ta kopia zapasowa jest uszkodzona. Wybierz inną.", "This backup is damaged. Choose another one."),
  CHILDREN_RUNNING: tr("Najpierw zatrzymaj działające agenty.", "Stop the running agents first."),
  RECOVERY_REQUIRED: tr("Najpierw napraw bazę danych.", "Repair the database first."),
  RUNTIME_UNAVAILABLE: tr("Usługa w tle nie działa. Spróbuj ponownie za chwilę.", "The background service is not running. Try again in a moment."),
  INVALID_TRANSITION: tr("Stan zmienił się w międzyczasie. Odśwież widok.", "The state changed in the meantime. Refresh the view."),
  VALIDATION: tr("Nieprawidłowe dane. Sprawdź długość tekstu (najwyżej milion znaków).", "Invalid data. Check the length of the text (at most one million characters)."),
  SHUTTING_DOWN: tr("Aplikacja właśnie się zamyka.", "The app is closing."),
  TIMEOUT: tr("Usługa w tle nie odpowiedziała na czas.", "The background service did not answer in time."),
  CLAUDE_UNAVAILABLE: tr("Claude Code jest niedostępny.", "Claude Code is unavailable."),
  BAD_RESPONSE: tr("Nie udało się odczytać tych danych. Uruchom aplikację ponownie.", "This data could not be read. Restart the app."),
};

export function errorText(error: unknown): string {
  if (!(error instanceof ApiError)) return tr(`Nieoczekiwany błąd: ${String(error)}`, `Unexpected error: ${String(error)}`);
  if (error.reason === "file_access") return error.message; // already says which file, in Polish
  return (error.reason && reasons[error.reason]) ?? codes[error.code] ?? tr(`Nieoczekiwany błąd: ${error.message}`, `Unexpected error: ${error.message}`);
}

const failures: Record<string, string> = {
  RESTART_LIMIT: tr("Usługa w tle zatrzymała się cztery razy w ciągu 5 minut, więc nie uruchamiam jej dalej automatycznie.", "The background service stopped four times within 5 minutes, so it is no longer restarted automatically."),
  ALREADY_RUNNING: tr("Command Center działa już w innym oknie i korzysta z tych samych danych. Zamknij je i uruchom ponownie.", "Command Center is already running in another window and uses the same data. Close it and start again."),
  SCHEMA_TOO_NEW: tr("Baza danych pochodzi z nowszej wersji aplikacji. Zainstaluj nowszą wersję.", "The database comes from a newer version of the app. Install the newer version."),
  MIGRATION_FAILED: tr("Aktualizacja bazy danych się nie powiodła. Poprzednia baza jest nienaruszona.", "The database update failed. The previous database is untouched."),
};

export const failureText = (host: HostState): string =>
  (host.code && failures[host.code]) ?? tr("Usługa w tle nie może się uruchomić.", "The background service can't start.");

export const hostStateText: Record<HostState["state"], string> = {
  starting: tr("Uruchamiam…", "Starting…"),
  running: tr("Działa", "Running"),
  restarting: tr("Uruchamiam ponownie…", "Restarting…"),
  failed: tr("Nie działa", "Not running"),
  stopped: tr("Zatrzymane", "Stopped"),
};

export const recoveryText: Record<NonNullable<RuntimeStatus["recovery"]>["reason"], string> = {
  database_corrupt: tr("Plik bazy danych jest uszkodzony.", "The database file is damaged."),
  database_missing: tr("Brakuje pliku bazy danych, ale są kopie zapasowe.", "The database file is missing, but there are backups."),
};

export const backupKindText: Record<Backup["kind"], string> = {
  daily: tr("dzienna", "daily"),
  manual: tr("ręczna", "manual"),
  "pre-migration": tr("przed aktualizacją", "before an update"),
};

const dateTime = new Intl.DateTimeFormat(locale(), { dateStyle: "medium", timeStyle: "short" });
export const formatTime = (time: number): string => dateTime.format(time);

const number = new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 });
/** Why the scanner stopped an attachment, by the name it gave the finding. */
export function refusedText(threat: string): string {
  if (threat.startsWith("Heuristics.Encrypted")) return tr("Nie otwieram: plik jest zabezpieczony hasłem, więc nie da się go sprawdzić.", "Not opened: the file is password-protected, so it can't be checked.");
  if (threat.startsWith("Heuristics.Limits")) return tr("Nie otwieram: plik jest zbyt duży lub złożony, żeby sprawdzić go w całości.", "Not opened: the file is too large or too complex to be checked in full.");
  if (threat.includes("ContainsMacros")) return tr("Nie otwieram: dokument zawiera makra, czyli ukryty program.", "Not opened: the document contains macros, that is, a hidden program.");
  return tr(`Nie otwieram: wykryto złośliwe oprogramowanie (${threat}). Pobrana kopia jest usunięta.`, `Not opened: malware was detected (${threat}). The downloaded copy has been deleted.`);
}

export const formatSize = (bytes: number): string =>
  bytes < 1_000_000 ? `${number.format(bytes / 1000)} kB` : `${number.format(bytes / 1_000_000)} MB`;

export function processesText(count: number): string {
  if (count === 1) return tr("1 proces", "1 process");
  const few = count % 10 >= 2 && count % 10 <= 4 && (count % 100 < 12 || count % 100 > 14);
  return `${count} ${few ? tr("procesy", "processes") : tr("procesów", "processes")}`;
}

export const formatCount = (value: number): string => number.format(value);

export const fileStatusText: Record<string, string> = { added: tr("nowy", "new"), modified: tr("zmieniony", "changed"), deleted: tr("usunięty", "deleted"), renamed: tr("nowa nazwa", "renamed") };
/** A run that waits before its first turn is stored as interrupted. */
type Shown = { status: RunStatus; plan: { ask?: unknown; review?: Review | undefined; question?: string | undefined; verification?: "passed" | "failed" | undefined; changed?: boolean | undefined; delivery?: string | undefined; design?: string | undefined } | null };
export const seriesLabel = ({ left, done }: Series) => tr(`Zadanie ${done + 1} z ${done + 1 + left}`, `Task ${done + 1} of ${done + 1 + left}`);
/** The run stands until the owner answers, whatever its status says. */
export const awaitsOwner = ({ status, plan }: Shown) => (status === "interrupted" && plan?.ask != null) || (status === "completed" && plan?.question != null && plan.review?.state !== "running");
export const runLabel = ({ status, plan }: Shown) =>
  status === "interrupted" && plan?.ask ? tr("Czeka na Ciebie", "Waiting for you") : awaitsOwner({ status, plan }) ? tr("Czeka na odpowiedź", "Waiting for an answer") : status === "completed" && plan?.review ? reviewText[plan.review.state] : runStatusText[status];
export interface Stage { label: string; state: "done" | "now" | "wait" | "bad" | "todo" }
/** The way of a run from the order to the merge, as steps; the label next to it says the same in words. */
export function runStages({ status, plan }: Shown): Stage[] {
  const asked = status === "interrupted" && plan?.ask != null;
  const done = status === "completed";
  const stages: Stage[] = [
    { label: tr("Polecenie", "Prompt"), state: status === "queued" ? "now" : asked ? "wait" : "done" },
    { label: tr("Praca", "Work"), state: status === "queued" || asked || status === "cancelled" ? "todo" : status === "failed" ? "bad" : status === "starting" || status === "running" ? "now" : !done || awaitsOwner({ status, plan }) ? "wait" : "done" },
  ];
  // An answer that changed no file has nothing to test, check or merge.
  if (done && !plan?.changed && !plan?.delivery && !plan?.review && !plan?.verification) return stages;
  const review = done ? plan?.review?.state : undefined;
  const ready = done && plan?.changed && plan.verification !== "failed" && (review ?? "passed") === "passed";
  return [...stages,
    { label: tr("Testy", "Tests"), state: !done || !plan?.verification ? "todo" : plan.verification === "passed" ? "done" : "bad" },
    { label: tr("Kontrola", "Check"), state: review ? ({ running: "now", passed: "done", gaps: "bad", error: "wait" } as const)[review] : "todo" },
    { label: plan?.delivery === "pr" ? "PR" : tr("Scalenie", "Merge"), state: done && plan?.delivery ? "done" : ready ? "wait" : "todo" },
  ];
}
/** A design stage is ready: its rules or mock-ups wait for a yes before the code. */
export const awaitsStage = ({ status, plan }: Shown) => status === "completed" && plan?.design != null && plan.design !== "code";
/** What the owner reads over the actions on finished work. "Ready" is said only when nothing else is waited for. */
export function verdictOf(run: Shown, { delivered, testing, failed, refused }: { delivered?: "merged" | "pushed" | undefined; testing: boolean; failed: boolean; refused: boolean }): string {
  if (delivered) return delivered === "pushed" ? tr("Scalone i wypchnięte", "Merged and pushed") : tr("Scalone, jeszcze niewypchnięte", "Merged, not pushed yet");
  if (run.plan?.delivery === "pr") return tr("PR otwarty", "PR open");
  if (testing) return tr("Testy trwają", "Tests are running");
  if (failed) return tr("Testy nie przeszły", "Tests failed");
  if (refused) return tr("Nie scalone", "Not merged");
  if (run.status !== "completed") return tr("Zmiany z niedokończonej pracy", "Changes from an unfinished task");
  if (awaitsOwner(run) || (run.plan?.review && run.plan.review.state !== "passed")) return runLabel(run);
  return awaitsStage(run) ? tr("Czeka na Twoją zgodę", "Waiting for your approval") : tr("Gotowe do scalenia", "Ready to merge");
}
/** The light of the work screen: amber when the next step is the owner's, cyan while work or its check goes on. */
export function runMood(run: Shown): "wait" | "live" | "calm" {
  const stages = runStages(run);
  if (awaitsStage(run) || stages.some((s) => s.state === "wait")) return "wait";
  return run.status !== "queued" && stages.some((s) => s.state === "now") ? "live" : "calm";
}
/** Finished is not done: the check of the result has the last word (ADR-084). */
const reviewText = { running: tr("Sprawdzam wynik", "Checking the result"), passed: tr("Gotowe", "Done"), gaps: tr("Są braki", "Gaps found"), error: tr("Niesprawdzone", "Not checked") } as const;
/** Amber means that something waits for the owner; what is under way is cyan. */
export const reviewTones = { running: "info", passed: "good", gaps: "bad", error: "wait" } as const;
export const runTone = ({ status, plan }: Shown) =>
  awaitsOwner({ status, plan }) ? "wait" : status === "completed" && plan?.review ? reviewTones[plan.review.state] : runTones[status];
export const runStatusText: Record<RunStatus, string> = {
  queued: tr("Czeka w kolejce", "Queued"),
  starting: tr("Uruchamiam…", "Starting…"),
  running: tr("Claude pracuje", "Claude is working"),
  awaiting_approval: tr("Czeka na Twoją zgodę", "Waiting for your approval"),
  completed: tr("Gotowe", "Done"),
  failed: tr("Nie udało się", "Failed"),
  interrupted: tr("Przerwane", "Interrupted"),
  cancelled: tr("Anulowane", "Cancelled"),
};
const runTones: Partial<Record<RunStatus, "good" | "wait" | "bad" | "info">> = {
  starting: "info", running: "info", awaiting_approval: "wait", completed: "good", failed: "bad", interrupted: "wait",
};
export const runFailureText: Record<RunFailureCode, string> = {
  SUBSCRIPTION_REQUIRED: tr("Claude Code nie jest zalogowany kontem z subskrypcją, więc nic nie wysłałem. Zaloguj się w terminalu (polecenie claude, potem /login).", "Claude Code is not signed in with a subscription account, so nothing was sent. Sign in from the terminal (run claude, then /login)."),
  AUTHENTICATION_REQUIRED: tr("Claude Code odrzucił logowanie. Zaloguj się w terminalu (polecenie claude, potem /login).", "Claude Code rejected the sign-in. Sign in from the terminal (run claude, then /login)."),
  PROVIDER_UNAVAILABLE: tr("Nie znalazłem działającego Claude Code. Sprawdź ścieżkę w ustawieniach.", "No working Claude Code found. Check the path in Settings."),
  WORKTREE_FAILED: tr("Nie udało się przygotować kopii plików do pracy (git worktree).", "The copy of the files for this task (git worktree) could not be prepared."),
  EXECUTION_FAILED: tr("Claude Code zakończył pracę błędem.", "Claude Code ended with an error."),
  MAX_TURNS: tr("Claude kilka razy z rzędu doszedł do limitu kroków w jednej turze. Sprawdź, czy idzie w dobrą stronę, i każ mu kontynuować.", "Claude hit the step limit of a single turn several times in a row. Check that it is going the right way and tell it to continue."),
  INTERRUPTED: tr("Aplikacja zamknęła się nagle trzy razy podczas tej pracy.", "The app closed suddenly three times during this task."),
};
export const modelText: Record<ClaudeModel, { name: string; hint: string }> = {
  haiku: { name: "Haiku", hint: tr("najtańszy i najszybszy, do prostych poprawek", "cheapest and fastest, for simple fixes") },
  sonnet: { name: "Sonnet", hint: tr("do codziennej pracy", "for everyday work") },
  opus: { name: "Opus", hint: tr("najmocniejszy, zużywa limit najszybciej", "the strongest, uses up the limit fastest") },
};
export const riskText: Record<Approval["risk"], string> = { low: tr("niskie ryzyko", "low risk"), medium: tr("średnie ryzyko", "medium risk"), high: tr("wysokie ryzyko", "high risk"), critical: tr("krytyczne ryzyko", "critical risk") };
export const providerReasonText: Record<NonNullable<ClaudeProviderStatus["reason"]>, string> = {
  not_installed: tr("Nie znaleziono programu claude pod podaną ścieżką.", "The claude program was not found at this path."),
  not_signed_in: tr("Claude Code odrzucił logowanie.", "Claude Code rejected the sign-in."),
  no_subscription: tr("Claude Code nie jest zalogowany kontem z subskrypcją. Zaloguj się w terminalu (polecenie claude, potem /login).", "Claude Code is not signed in with a subscription account. Sign in from the terminal (run claude, then /login)."),
  check_failed: tr("Claude Code nie odpowiedział na sprawdzenie.", "Claude Code did not answer the check."),
};
export const limitTypeText: Record<string, string> = { five_hour: tr("limit 5-godzinny", "5-hour limit"), seven_day: tr("limit tygodniowy", "weekly limit") };

const time = new Intl.DateTimeFormat(locale(), { timeStyle: "short" });
export const formatClock = (at: number): string => time.format(at);
export function formatRemaining(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 1) return tr("mniej niż minutę", "less than a minute");
  if (minutes < 60) return tr(`${minutes} min`, `${minutes} min`);
  return tr(`${Math.floor(minutes / 60)} h ${minutes % 60} min`, `${Math.floor(minutes / 60)} h ${minutes % 60} min`);
}

export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return tr(`${minutes} min ${String(seconds % 60).padStart(2, "0")} s`, `${minutes} min ${String(seconds % 60).padStart(2, "0")} s`);
  return tr(`${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`, `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`);
}

/** "teraz", "12 min", "3 godz.", then the date. For lists where the exact time is in a tooltip. */
export function formatAgo(at: number, now: number): string {
  const minutes = Math.round((now - at) / 60_000);
  if (minutes < 1) return tr("teraz", "now");
  if (minutes < 60) return tr(`${minutes} min`, `${minutes} min`);
  if (minutes < 24 * 60) return tr(`${Math.floor(minutes / 60)} godz.`, `${Math.floor(minutes / 60)} h`);
  return new Intl.DateTimeFormat(locale(), { day: "numeric", month: "short" }).format(at);
}

const compact = new Intl.NumberFormat(locale(), { notation: "compact", maximumFractionDigits: 1 });
/** "7,5 mln" for big counts in tight places. The full number belongs in a tooltip. */
export const formatCompact = (value: number): string => (Math.abs(value) < 10_000 ? number.format(value) : compact.format(value));

/** A plugin (`expo@claude-app`) or a connector (`connector:Expo`) of a run. */
export const pluginLabel = (key: string) => (key.startsWith("connector:") ? tr(`łącznik ${key.slice(10)}`, `${key.slice(10)} connector`) : key.split("@")[0]);

/** A folder or vault name as the owner reads it: "command-center" and "CommandCenter" are both "Command Center". Names with spaces stay. */
export const projectLabel = (name: string) =>
  name.includes(" ") ? name : name.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2").split(/[-_]+/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
