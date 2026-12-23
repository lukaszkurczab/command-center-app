import type {
  Approval, Backup, ClaudeModel, ClaudeProviderStatus, HelperTask, HostState, JobFailureCode, JobStatus, Review, RoutingDecision, RunFailureCode, RunStatus, RuntimeStatus, Series,
  WorkProvider,
} from "@command-center/contracts";
import { ApiError } from "./api.ts";

const reasons: Record<string, string> = {
  not_absolute: "Podaj pełną ścieżkę, zaczynającą się od „/”.",
  not_found: "Ten katalog nie istnieje.",
  not_a_directory: "To jest plik, a nie katalog.",
  not_a_git_repository: "To nie jest repozytorium git. Wybierz główny katalog projektu.",
  too_broad: "Katalog domowy i katalogi nad nim są zbyt szerokie. Wybierz konkretny projekt.",
  workflow_changed: "Workflow zmienił się w międzyczasie. Otwórz zakładkę jeszcze raz i powtórz zmianę.",
  workflow_invalid: "Tych ustawień nie da się zapisać. Sprawdź puste pola, liczbę poleceń (najwyżej pięć na repozytorium) i to, czy wzór tytułu ma {id} albo {title}.",
  workflow_check_broken: "Nie da się odczytać ustawień etapu „Sprawdzenie wyniku”. Zapisz go ponownie w zakładce Workflow.",
  access_denied: "Brak dostępu do katalogu. Sprawdź Ustawienia systemowe → Prywatność i ochrona → Pliki i katalogi.",
  file_not_found: "Ten plik nie istnieje.",
  not_a_file: "To nie jest zwykły plik.",
  not_text: "To nie jest plik tekstowy.",
  too_large: "Tekst jest za długi. Limit to milion znaków.",
  empty: "Plik jest pusty.",
  content_purged: "Treść tego zadania została już usunięta. Dodaj je od nowa.",
  git_failed: "Nie udało się odczytać zmian z gita w tym repozytorium.",
  not_executable: "Pod tą ścieżką nie ma programu, który można uruchomić.",
  no_worktree: "Ta praca nie ma jeszcze własnej kopii plików. Claude jej jeszcze nie zaczął.",
  claude_path_missing: "Najpierw podaj ścieżkę do Claude Code w ustawieniach.",
  run_busy: "Poczekaj, aż praca się skończy.",
  not_merged: "Najpierw scal zmiany do swojej gałęzi.",
};

const codes: Record<string, string> = {
  CONFLICT: "Ta zmiana jest już zapisana albo dane zmieniły się w międzyczasie.",
  NOT_FOUND: "Nie ma już takiego elementu.",
  BACKUP_INVALID: "Ta kopia zapasowa jest uszkodzona. Wybierz inną.",
  CHILDREN_RUNNING: "Najpierw zatrzymaj działające agenty.",
  RECOVERY_REQUIRED: "Najpierw napraw bazę danych.",
  RUNTIME_UNAVAILABLE: "Usługa w tle nie działa. Spróbuj ponownie za chwilę.",
  INVALID_TRANSITION: "Stan zmienił się w międzyczasie. Odśwież widok.",
  VALIDATION: "Nieprawidłowe dane. Sprawdź długość tekstu (najwyżej milion znaków).",
  SHUTTING_DOWN: "Aplikacja właśnie się zamyka.",
  TIMEOUT: "Usługa w tle nie odpowiedziała na czas.",
  CLAUDE_UNAVAILABLE: "Claude Code jest niedostępny.",
};

export function errorText(error: unknown): string {
  if (!(error instanceof ApiError)) return `Nieoczekiwany błąd: ${String(error)}`;
  if (error.reason === "file_access") return error.message; // already says which file, in Polish
  return (error.reason && reasons[error.reason]) ?? codes[error.code] ?? `Nieoczekiwany błąd: ${error.message}`;
}

const failures: Record<string, string> = {
  RESTART_LIMIT: "Usługa w tle zatrzymała się cztery razy w ciągu 5 minut, więc nie uruchamiam jej dalej automatycznie.",
  ALREADY_RUNNING: "Command Center działa już w innym oknie i korzysta z tych samych danych. Zamknij je i uruchom ponownie.",
  SCHEMA_TOO_NEW: "Baza danych pochodzi z nowszej wersji aplikacji. Zainstaluj nowszą wersję.",
  MIGRATION_FAILED: "Aktualizacja bazy danych się nie powiodła. Poprzednia baza jest nienaruszona.",
};

export const failureText = (host: HostState): string =>
  (host.code && failures[host.code]) ?? "Usługa w tle nie może się uruchomić.";

export const hostStateText: Record<HostState["state"], string> = {
  starting: "Uruchamiam…",
  running: "Działa",
  restarting: "Uruchamiam ponownie…",
  failed: "Nie działa",
  stopped: "Zatrzymane",
};

export const recoveryText: Record<NonNullable<RuntimeStatus["recovery"]>["reason"], string> = {
  database_corrupt: "Plik bazy danych jest uszkodzony.",
  database_missing: "Brakuje pliku bazy danych, ale są kopie zapasowe.",
};

export const backupKindText: Record<Backup["kind"], string> = {
  daily: "dzienna",
  manual: "ręczna",
  "pre-migration": "przed aktualizacją",
};

const dateTime = new Intl.DateTimeFormat("pl-PL", { dateStyle: "medium", timeStyle: "short" });
export const formatTime = (time: number): string => dateTime.format(time);

const number = new Intl.NumberFormat("pl-PL", { maximumFractionDigits: 1 });
export const formatSize = (bytes: number): string =>
  bytes < 1_000_000 ? `${number.format(bytes / 1000)} kB` : `${number.format(bytes / 1_000_000)} MB`;

export function processesText(count: number): string {
  if (count === 1) return "1 proces";
  const few = count % 10 >= 2 && count % 10 <= 4 && (count % 100 < 12 || count % 100 > 14);
  return `${count} ${few ? "procesy" : "procesów"}`;
}

export const formatCount = (value: number): string => number.format(value);

export const taskText: Record<HelperTask, { name: string; hint: string }> = {
  summarize_context: { name: "Streść tekst", hint: "Logi, wynik testów albo plik. Powstaje skrót, który Claude dostanie zamiast całości." },
  classify: { name: "Oceń zadanie", hint: "Podpowiada rodzaj i trudność zadania. O tym, kto je wykona, decydują reguły, a nie model." },
  summarize_run: { name: "Podsumuj przebieg pracy", hint: "Zapis sesji agenta. Listę zmienionych plików bierzemy z gita." },
};

export const providerText: Record<WorkProvider, string> = { ollama: "Qwen na tym Macu", claude_code: "Claude" };

export const ruleText: Record<RoutingDecision["rule"], string> = {
  local_helper_task: "krótkie zadanie pomocnicze, nie zużywa limitu Claude",
  owner_override: "Twoja decyzja",
};

export const jobStatusText: Record<JobStatus, string> = {
  queued: "Czeka",
  running: "W toku",
  completed: "Gotowe",
  failed: "Nie udało się",
  cancelled: "Anulowane",
  skipped: "Pominięte",
  awaiting_claude: "Czeka na Claude",
};

export const jobFailureText: Record<JobFailureCode, string> = {
  INVALID_OUTPUT: "Model dwa razy podał wynik w złym formacie.",
  PROVIDER_UNAVAILABLE: "Ollama przerwała to zadanie trzy razy.",
  EXECUTION_FAILED: "Ollama odrzuciła zadanie.",
  TIMEOUT: "Model nie skończył w 10 minut.",
  INTERRUPTED: "Aplikacja zamknęła się nagle trzy razy podczas tego zadania.",
};

export const severityText = { security: "bezpieczeństwo", error: "błąd", warning: "ostrzeżenie" } as const;
export const fileStatusText: Record<string, string> = { added: "nowy", modified: "zmieniony", deleted: "usunięty", renamed: "nowa nazwa" };
export const outcomeText = { success: "cel osiągnięty", partial: "częściowo", failed: "cel nieosiągnięty", interrupted: "przerwane" } as const;
export const kindText = {
  bugfix: "poprawka błędu", feature: "nowa funkcja", refactor: "porządki w kodzie", tests: "testy", docs: "dokumentacja", research: "badanie",
  ops: "utrzymanie", extraction: "wyciąganie danych z tekstu",
} as const;
export const complexityText = { low: "niska", medium: "średnia", high: "wysoka" } as const;

/** A run that waits before its first turn is stored as interrupted. */
type Shown = { status: RunStatus; plan: { ask?: unknown; review?: Review | undefined } | null };
export const seriesLabel = ({ left, done }: Series) => `Zadanie ${done + 1} z ${done + 1 + left}`;
export const runLabel = ({ status, plan }: Shown) =>
  status === "interrupted" && plan?.ask ? "Czeka na Ciebie" : status === "completed" && plan?.review ? reviewText[plan.review.state] : runStatusText[status];
/** Finished is not done: the check of the result has the last word (ADR-084). */
const reviewText = { running: "Sprawdzam wynik", passed: "Gotowe", gaps: "Są braki", error: "Niesprawdzone" } as const;
export const runTone = ({ status, plan }: Shown) =>
  status === "completed" && plan?.review ? ({ running: "wait", passed: "good", gaps: "bad", error: "wait" } as const)[plan.review.state] : runTones[status];
export const runStatusText: Record<RunStatus, string> = {
  queued: "Czeka w kolejce",
  starting: "Uruchamiam…",
  running: "Claude pracuje",
  awaiting_approval: "Czeka na Twoją zgodę",
  completed: "Gotowe",
  failed: "Nie udało się",
  interrupted: "Przerwane",
  cancelled: "Anulowane",
};
const runTones: Partial<Record<RunStatus, "good" | "wait" | "bad">> = {
  starting: "wait", running: "wait", awaiting_approval: "wait", completed: "good", failed: "bad", interrupted: "wait",
};
export const runFailureText: Record<RunFailureCode, string> = {
  SUBSCRIPTION_REQUIRED: "Claude Code nie jest zalogowany kontem z subskrypcją, więc nic nie wysłałem. Zaloguj się w terminalu (polecenie claude, potem /login).",
  AUTHENTICATION_REQUIRED: "Claude Code odrzucił logowanie. Zaloguj się w terminalu (polecenie claude, potem /login).",
  PROVIDER_UNAVAILABLE: "Nie znalazłem działającego Claude Code. Sprawdź ścieżkę w ustawieniach.",
  WORKTREE_FAILED: "Nie udało się przygotować kopii plików do pracy (git worktree).",
  EXECUTION_FAILED: "Claude Code zakończył pracę błędem.",
  MAX_TURNS: "Claude kilka razy z rzędu doszedł do limitu kroków w jednej turze. Sprawdź, czy idzie w dobrą stronę, i każ mu kontynuować.",
  INTERRUPTED: "Aplikacja zamknęła się nagle trzy razy podczas tej pracy.",
};
export const modelText: Record<ClaudeModel, { name: string; hint: string }> = {
  haiku: { name: "Haiku", hint: "najtańszy i najszybszy, do prostych poprawek" },
  sonnet: { name: "Sonnet", hint: "do codziennej pracy" },
  opus: { name: "Opus", hint: "najmocniejszy, zużywa limit najszybciej" },
};
export const riskText: Record<Approval["risk"], string> = { low: "niskie ryzyko", medium: "średnie ryzyko", high: "wysokie ryzyko", critical: "krytyczne ryzyko" };
export const providerReasonText: Record<NonNullable<ClaudeProviderStatus["reason"]>, string> = {
  not_installed: "Nie znaleziono programu claude pod podaną ścieżką.",
  not_signed_in: "Claude Code odrzucił logowanie.",
  no_subscription: "Claude Code nie jest zalogowany kontem z subskrypcją. Zaloguj się w terminalu (polecenie claude, potem /login).",
  check_failed: "Claude Code nie odpowiedział na sprawdzenie.",
};
export const limitTypeText: Record<string, string> = { five_hour: "limit 5-godzinny", seven_day: "limit tygodniowy" };

const time = new Intl.DateTimeFormat("pl-PL", { timeStyle: "short" });
export const formatClock = (at: number): string => time.format(at);
export function formatRemaining(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 1) return "mniej niż minutę";
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ${String(seconds % 60).padStart(2, "0")} s`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`;
}

/** "teraz", "12 min", "3 godz.", then the date. For lists where the exact time is in a tooltip. */
export function formatAgo(at: number, now: number): string {
  const minutes = Math.round((now - at) / 60_000);
  if (minutes < 1) return "teraz";
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} godz.`;
  return new Intl.DateTimeFormat("pl-PL", { day: "numeric", month: "short" }).format(at);
}

const compact = new Intl.NumberFormat("pl-PL", { notation: "compact", maximumFractionDigits: 1 });
/** "7,5 mln" for big counts in tight places. The full number belongs in a tooltip. */
export const formatCompact = (value: number): string => (Math.abs(value) < 10_000 ? number.format(value) : compact.format(value));

/** A plugin (`expo@claude-app`) or a connector (`connector:Expo`) of a run. */
export const pluginLabel = (key: string) => (key.startsWith("connector:") ? `łącznik ${key.slice(10)}` : key.split("@")[0]);

/** A folder or vault name as the owner reads it: "command-center" and "CommandCenter" are both "Command Center". Names with spaces stay. */
export const projectLabel = (name: string) =>
  name.includes(" ") ? name : name.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2").split(/[-_]+/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
