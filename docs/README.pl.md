# Command Center

Osobista aplikacja na macOS, która prowadzi sesje Claude Code na Twojej subskrypcji, a lokalnego modelu używa tylko na Twoje kliknięcie. Gotowe są etapy 2–5, czyli zakres MVP (ADR-024): fundament runtime, pomocnik Ollama z routerem, sesje Claude Code (jeden agent naraz, zgody, worktree, podgląd zmian, wstrzymanie kolejki po limicie) oraz panel z limitami, lokalnymi diagramami.

Architektura i decyzje (ADR) są w prywatnym sejfie Obsidian autora, poza tym repozytorium.

## Wymagania

- macOS 14.5 lub nowszy, narzędzia Xcode
- Node w wersji z `.nvmrc`, z nvm lub nodejs.org. Wersja z Homebrew się nie nadaje, bo zależy od bibliotek z `/opt/homebrew`
- pnpm 11, Rust (rustup)

Do zadań pomocniczych potrzebna jest działająca Ollama z modelem `qwen3.5:9b`. Bez niej aplikacja działa, a zadania czekają. Szukanie notatek po znaczeniu pytania używa modelu `bge-m3` (`ollama pull bge-m3`); bez niego notatki są szukane samymi słowami. Aplikacja nigdy nie pobiera modeli.

Pozostałe zależności instalują się lokalnie w projekcie: `pnpm install`.

## Polecenia

| Polecenie | Co robi |
| --- | --- |
| `pnpm build:app` | Buduje `apps/desktop/src-tauri/target/release/bundle/macos/Command Center.app` z podpisem ad hoc |
| `pnpm install:app` | Buduje i instaluje aplikację w `/Applications`. Poprzednia wersja zostaje w katalogu danych, commit dostaje tag `installed-…`. Odmawia, gdy trwa praca Claude |
| `pnpm rollback:app` | Przywraca poprzednio zainstalowaną wersję |
| `pnpm dev` | Uruchamia aplikację z odświeżaniem interfejsu. Po zmianie runtime trzeba uruchomić ponownie |
| `pnpm check` | Typy, kierunek zależności, testy pakietów, kontraktów, integracyjne i hosta (Rust). Ollama nie jest potrzebna. Uruchamia się też sam przed każdym `git push` (hak `.githooks/pre-push`) |
| `pnpm audit:layout` | Mierzy układ prawdziwego interfejsu na atrapie hosta, w headless Chromium bez okna: tekst wychodzący poza ramki, kontrast, zamykanie kart. Trzy szerokości okna, sześć ekranów. Potrzebuje Chromium z `ms-playwright` albo zmiennej `CC_AUDIT_CHROMIUM` |
| `pnpm test:e2e` | Testy spakowanej aplikacji. Najpierw `pnpm build:app` |
| `pnpm test:live` | 60 próbek ze spike'a S4 na prawdziwym modelu, około 20 minut. `COMMAND_CENTER_LIVE_LIMIT=2` skraca do 2 próbek na zadanie. Test Claude (`tests/live/claude.test.ts`) uruchamia się tylko z `COMMAND_CENTER_LIVE_CLAUDE=1`: dwa małe przebiegi Haiku na Twojej subskrypcji, w tymczasowych katalogach |
| `pnpm record:ollama` | Nagrywa odpowiedzi Ollamy dla testów kontraktów. Po zmianie wersji Ollamy podnieś też `testedVersion` i ścieżkę w `tests/support/fake-ollama.ts` |

Testy integracyjne na spakowanej binarce zamiast na źródłach:

```bash
COMMAND_CENTER_RUNTIME=apps/desktop/src-tauri/binaries/cc-runtime-aarch64-apple-darwin node --test 'tests/integration/*.test.ts'
```

## Budowa

```text
apps/desktop            interfejs React
apps/desktop/src-tauri  host w Ruście: okno, nadzór nad runtime, przekaźnik RPC
apps/runtime            proces Node: serwer JSON-RPC, składa całość
packages/contracts      schematy Zod: RPC, zdarzenia, błędy
packages/core           reguły domeny, bez wejścia/wyjścia
packages/infra          SQLite, kopie zapasowe, procesy potomne
```

Dozwolone zależności: `desktop → contracts` oraz `runtime → infra → core → contracts`. Pilnuje ich `pnpm lint:deps`.

Interfejs rozmawia z hostem przez Tauri, a host z runtime przez stdin i stdout (JSON-RPC 2.0, jeden obiekt w wierszu). Runtime łączy się tylko z Ollamą pod `127.0.0.1:11434`. Stderr runtime to logi. Aplikacja nie otwiera żadnego portu.

### Zadania pomocnicze

Zadanie przechodzi przez router (stałe reguły według typu, bez udziału modelu), trafia do kolejki w SQLite i czeka na swoją kolej. Naraz działa jedno.

- **Fakty ustala kod, model tylko opisuje.** Linie z błędami, kody wyjścia i lista zmienionych plików (`git status`) nie zależą od modelu. Nie przenoś ich do promptu.
- Wynik modelu sprawdza schemat Zod. Po drugim błędnym wyniku zadanie kończy się niepowodzeniem i powstaje propozycja przekazania Claude.
- Ollama nie zgłasza, że tekst nie zmieścił się w `num_ctx`. Dlatego liczbę tokenów szacuje kod i sam skraca wejście (`packages/core/src/helper/shorten.ts`).
- Zdarzenia nie zawierają treści zadań. Wejście i wynik są tylko w tabeli `ollama_jobs`.
- Po 30 dniach od ostatniego dodania do kolejki znikają tytuł, wejście, fakty i wynik. Zostają typ, stan, czasy, tokeny, decyzje. Zadanie, które wciąż czeka, jest wtedy anulowane. Sprzątanie działa przy otwarciu bazy i co godzinę, a w dzienniku zapisuje `helper.content_purged`.
- Tokeny i czasy lokalne są zmierzone przez Ollamę.

### Kto sprząta procesy

Każdy proces potomny uruchamia `ChildProcesses` z `packages/infra`, zawsze we własnej grupie. Nie używaj `spawn` bezpośrednio, bo taki proces może przeżyć aplikację.

| Co padło | Kto sprząta |
| --- | --- |
| host | runtime: koniec stdin, a gdy jest zablokowany, strażnik w osobnym wątku (co 500 ms) |
| runtime albo przestał odpowiadać | host, który zna grupy procesów z powiadomień |
| host i runtime naraz | następny start, według PID i czasu startu zapisanych w bazie |

Host sprawdza runtime co 5 s. Uruchamia go ponownie najwyżej 3 razy w ciągu 5 minut, potem pokazuje stan awarii.

### Claude Code

Aplikacja steruje Twoim zainstalowanym `claude` przez Agent SDK (ADR-016, ADR-026). Nie loguje, nie dotyka tokenów i nie dołącza własnej kopii Claude Code (`pnpm-workspace.yaml` wyklucza pakiety binarne SDK).

- **Przed każdą pracą** runtime pyta Claude Code o konto bez wysyłania polecenia. Bez logowania subskrypcją (`subscription_type`, `rate_limits_available`) nic nie jest wysyłane, bo Claude Code po wygaśnięciu logowania sam przechodzi na płatne konto Console.
- **Izolacja sesji:** konektory konta wyłączone (`strictMcpConfig`), prywatny `~/.claude/CLAUDE.md` wykluczony, środowisko potomka to jawna lista (bez kluczy i tokenów), proces startuje przez `ChildProcesses`, więc sprząta go ten sam mechanizm co git.
- **Jedna praca = jedna sesja w osobnym worktree** (`<dane>/worktrees/<repo>-<id>`, gałąź `command-center/<id>`, z ostatniego commitu). Twój katalog nie jest ruszany; zmiany oglądasz w „Pokaż zmiany” i scalasz sam. Każda tura (polecenie lub dalsze polecenie) to krótki proces z `resume` tej samej sesji, więc kontynuacja działa także po restarcie aplikacji.
- **Polityka narzędzi** (`packages/infra/src/claude/policy.ts`) działa w haku przed każdym narzędziem, więc ustawienia projektu jej nie poszerzą: odczyt i zapis tylko w worktree (symlinki i `..` sprawdzane), zmiany `.git`, `.claude/settings*` i `.mcp.json`, pobranie strony, nieznane narzędzie oraz polecenia Bash inne niż proste odczyty i proste zmiany plików w worktree wymagają Twojej zgody (wygasa po 30 minutach, bez odpowiedzi akcja się nie wykona), konektory i harmonogramy są odrzucane. Bez zgody idą tylko pojedyncze, prosto zapisane `pwd`, `ls`, `cat`, `head`, `tail`, `wc`, `rg`, `git status|diff|log|show|ls-files|rev-parse` oraz `mkdir`, `touch`, `cp`, `mv`, `rm` ze ścieżkami ściśle w worktree (bez `.git`, `.claude/settings*`, `.mcp.json`); łańcuch połączony przez ` && ` idzie bez zgody, gdy każdy jego człon przechodzi osobno; wszystko ze znakami powłoki (`;`, `||`, `|`, `$`, `*`, cudzysłowy) pyta jak dotąd (ADR-028).
- **Powiadomienia (ADR-034):** nowa zgoda i koniec pracy dają powiadomienie macOS, gdy okno nie jest na wierzchu (od Command Center, kliknięcie otwiera aplikację; w razie braku: Ustawienia systemowe → Powiadomienia → Command Center).
- **Zużycie (ADR-032):** przerwane i nieudane tury też liczą się w pracy i w limicie (zużycie z odpowiedzi modelu, gdy wynik go nie podaje). **Wskazówka dla agenta (ADR-033):** Read/Grep/Glob zamiast powłoki, bez commita i pusha.
- **Pomiar modelu lokalnego (ADR-065):** każde wywołanie Qwena zapisuje czas ładowania, odpowiedzi i poprawność formatu; 7 dni widać przy zadaniu lokalnym.
- **Scalanie w aplikacji (ADR-031):** „Zatwierdź i scal” robi jeden commit i przewija bieżącą gałąź Twojego katalogu (odmawia, gdy mogłoby coś zgubić), a „Wypchnij” wysyła ją na serwer (gdy gałąź ma też inne niewypchnięte commity, najpierw je pokazuje i czeka na „Wypchnij wszystko”). Kopia dostaje też klon Twojego `node_modules` (APFS, prawie bez miejsca na dysku), żeby agent mógł uruchamiać testy i build.
- **Qwen tylko na kliknięcie (ADR-076):** praca Claude nie wywołuje lokalnego modelu. Tytuł to pierwsza linia polecenia albo nazwa zadania z planu, wynik opisują raport Claude, lista plików z gita i testy. Qwen streszcza długi tekst przed wysłaniem, poprawia notatki, proponuje bloki dnia i robi zadania lokalne.
- **Zgody (Ustawienia → Zgody agenta):** domyślnie tryb ostrożny (ADR-028). Tryb zaufany (ADR-029) puszcza prawie wszystko: polecenia powłoki, odczyt dysku i sieć, a pyta tylko o `sudo`, `git push`, publikację, `gh` zmieniający coś na GitHubie, `ssh`, `brew`, usuwanie i zmiany poza kopią oraz odczyt sekretów. Zapis plików przez agenta jest zawsze tylko w worktree. Trzeci tryb, „Auto” (ADR-073), oddaje polecenia, które nie są oczywiście bezpieczne, filtrowi Claude Code; obejmuje też zadania z logiem z CI. Polecenie jest zgodą (ADR-072): odczyty `gh` nie pytają, ponowne uruchomienie CI nie pyta, gdy zlecenie mówi o CI, a „wypchnij” w zleceniu sprawia, że aplikacja po scaleniu sama wypycha.
- **Limit:** gdy Claude Code zgłosi osiągnięcie limitu (`usage_limit` lub `rate_limit_event`), kolejka czeka do resetu, a przerwana praca sama wznowi się po resecie. „Wznów teraz” kończy pauzę wcześniej. Procent limitu pochodzi z eksperymentalnego API SDK, a panel działa też bez niego: pokazuje własny licznik z raportów Claude Code.
- **Awaria w trakcie pracy:** praca oznaczona jako przerwana (`interrupted`), zgody anulowane. Nic nie rusza samo bez Twojego kliknięcia, bo kosztuje limit.
- **Diagramy:** Mermaid i SVG z odpowiedzi Claude (blok ```mermaid albo `<svg>`) rysowane lokalnie. SVG przechodzi przez DOMPurify, potem jest pokazywany w `<img>` (nic w nim nie wykona skryptu ani nie pobierze danych), źródło jest obok. Test z wrogim SVG: `apps/desktop/test/diagrams.test.ts`. CSP musi zezwalać na `style-src 'unsafe-inline'` (Mermaid wstrzykuje style); niezaufana treść trafia do strony wyłącznie przez `<img>`.

### Projekty, sprzątanie i rozmowa

- **GitHub w Projektach:** PR-y i ostatni wynik CI na gałęzi domyślnej czyta zainstalowany `gh` z Twoim logowaniem. „Stan z dowodów” to stałe reguły z gita, planu i GitHuba, bez udziału modelu.
- **Co wymaga mnie (Dziś):** zgody, pytania, błędy, czerwone CI (znika po wypchnięciu poprawki z „Napraw z Claude”, wraca po nowszym czerwonym przebiegu), zmiany do odbioru i wypchnięcia, PR-y i bliskie wydarzenia; najwyżej 7, wyliczane z istniejącego stanu. GitHub jest czytany co 10 minut przy otwartej aplikacji. Z Projektów: „Napraw z Claude” (zadanie w trybie ostrożnym), ponowienie CI i scalenie PR po potwierdzeniu.
- **Plan i skrzynka:** zadania można odhaczać i edytować w Planie; ⌘⇧J z dowolnej aplikacji dopisuje do `Knowledge/Inbox.md`.
- **Nauka:** `pnpm learning:install` sprawdza i publikuje zadania z `content/learning`; rozwiązania działają w QuickJS w osobnym procesie.
- **Workflow:** etapy pracy Claude (rozpoznanie zadania, model, instrukcje, pluginy, tytuł, sprawdzenie wyniku) zmieniasz w zakładce Workflow na schemacie przebiegu, wspólnie lub dla projektu, bez przebudowywania aplikacji (ADR-077).
- **Kontrola wyniku (ADR-084):** gdy praca zmieniła kod, osobny Claude (Opus, tylko odczyt) porównuje ją z poleceniem i kartą zadania oraz szuka tej samej przyczyny błędu w innych miejscach. Braki wracają do poprawy najwyżej dwa razy, potem praca ma stan „Są braki” i sama się nie scala. Zużywa limit Claude; wyłącznik jest w kroku „Sprawdzenie wyniku” w zakładce Workflow.
- **Sprawdzenie przed scaleniem:** własne polecenia dla repozytorium w zakładce Workflow (domyślnie `check`/`test`). **Komentarze do linii** w podglądzie zmian idą do Claude jednym poleceniem. **Podgląd** pokazuje ostatnie zrzuty agenta. **Odrzuć zmiany** usuwa kopię i gałąź bezpowrotnie.
- **Kopie robocze:** po dobie od końca pracy aplikacja sama usuwa kopie, w których nie ma nic własnego; „Ustawienia → Posprzątaj” usuwa kopie zakończonych prac tylko wtedy, gdy wszystko z nich masz w swojej gałęzi. Pliki ignorowane przez git w tych kopiach znikają razem z nimi.
- **Zlecenie:** polecenie, które zaczyna się od zadania z planu („UI-70”, „kontynuuj UI-70”), dostaje jego kartę. Resztę czyta Haiku 5.5 na subskrypcji (ADR-078): rozpoznaje literówki i proponuje do 5 zadań, ale zadanie wskazane przez Haiku zawsze czeka na Twoje kliknięcie albo „Wykonaj tak, jak napisałem”. Haiku nadaje też tytuł własnym poleceniom i dobiera pluginy oraz łączniki, bez limitu liczby. Czyta też każdą kolejną wiadomość razem z ostatnią rozmową (ADR-079): może coś dołożyć, a gdy zmieniasz temat, pyta, czy zacząć nową sesję. Bez odpowiedzi w 10 s decydują same reguły z zakładki Workflow. Pluginy pochodzą z terminalowego Claude Code i z aplikacji Claude.
- **Łączniki konta Claude:** zaznaczasz je w zakładce Workflow, wspólnie lub dla projektu; domyślnie żaden. Odczyt idzie bez pytania (w trybie ostrożnym za zgodą), a każda zmiana pyta za każdym razem, bez „Pozwalaj zawsze”.
- **Pozwalaj zawsze:** przy zgodzie na polecenie, sieć albo zapis w sejfie można wyłączyć dalsze pytania (lista w Ustawieniach). Nie dotyczy to sekretów, `rm`, `git push`, `sudo`, interpreterów ani programów wysyłających dane.
- **Zmiany w sejfie:** przy pracy na projekcie „Zmiany” pokazują też, co zmieniło się w sejfie od startu do końca pracy (także cudze zmiany z tego czasu). Pliki są już na dysku.
- **Scal po zakończeniu:** przełącznik w nowym zadaniu. Udana praca trafia sama do Twojej gałęzi, tylko przewinięciem i bez wypychania. Gdy się nie da, powód jest w przebiegu.
- **Testy i CI:** „Uruchom testy”, „Zatwierdź i scal” i automatyczne scalanie uruchamiają skrypt `check` albo `test` repozytorium w kopii pracy. Scalenie następuje po przejściu testów; po porażce zostaje „Scal mimo to” (ADR-057). Po wypchnięciu aplikacja pilnuje CI przez 30 minut.
- **Podgląd UI dla agenta:** przeglądarka w tle (osobny profil Chrome, port DevTools tylko na 127.0.0.1) i symulator iOS. W symulatorze agent klika, pisze (tylko ASCII) i przewija przez `idb` (`idb_companion` i klient `fb-idb` w `~/.local/bin`); bez nich tylko ogląda.
- **Rozmowa:** przycisk „Rozmowa” przy pracy czyta odpowiedź, słucha do pauzy i sam wysyła. Każda wypowiedź to tura Claude, więc zużywa limit.

## Dane na dysku

| Ścieżka | Zawartość |
| --- | --- |
| `~/Library/Application Support/dev.commandcenter.desktop/data` | baza SQLite, harmonogram automatyzacji i opcjonalne pliki właściciela: `project-folders.json`, `project-jobs.json` |
| `…/worktrees` | kopie plików prac Claude (worktree). Scalone usuniesz przyciskiem w Ustawieniach |
| `…/backups` | kopie: 7 dziennych, 4 tygodniowe, 5 sprzed migracji, ręczne bez limitu |
| `…/quarantine` | bazy zastąpione przy odtwarzaniu. Aplikacja ich nie kasuje |
| `~/Library/Logs/dev.commandcenter.desktop` | `host.log` i `runtime.log`, po 3 pliki do 5 MB |

Projekt to sejf i folder z kodem o tej samej nazwie. Gdy nazwy się różnią, wpisz parę do `data/project-folders.json`, na przykład `{ "Zielnik": "GardenApp" }`. Gotowe zlecenia projektu (widać je w Automatyzacjach) wpisz do `data/project-jobs.json`: `{ "Zielnik": [{ "title": "…", "about": "…", "prompt": "…" }] }`. Nazwy Twoich projektów i ich polecenia są tylko w tych plikach i w sejfach, nigdy w kodzie.

Po nieprawidłowym zamknięciu runtime sprawdza spójność bazy. Uszkodzonej ani brakującej nie zastępuje sam: ekran proponuje wybór kopii.

Nowa migracja to kolejny wpis w `packages/infra/src/sqlite/schema.ts`. Wydanych migracji nie wolno zmieniać, bo suma kontrolna jest sprawdzana przy każdym starcie.

## Zmienne środowiskowe

| Zmienna | Znaczenie |
| --- | --- |
| `COMMAND_CENTER_DATA_DIR` | inny katalog danych i logów |
| `COMMAND_CENTER_LOG_LEVEL` | `debug`, `info`, `warn`, `error` |
| `COMMAND_CENTER_TEST_HOOKS`, `COMMAND_CENTER_TEST_SCRIPT` | tylko dla testów: metody `test.*` i skrypt wywołań |
| `COMMAND_CENTER_TEST_OLLAMA_PORT` | tylko dla testów: port udawanej Ollamy |
| `COMMAND_CENTER_TEST_CLAUDE`, `COMMAND_CENTER_TEST_APPROVAL_MS` | tylko dla testów (z `TEST_HOOKS=1`): moduł udający Claude Code (`tests/support/fake-claude.ts`) i krótki czas wygaśnięcia zgód |

## Znane ograniczenia

- Treść rozmów usuwa się po 90 dniach od końca pracy. Własne transkrypty Claude Code w `~/.claude` i starsze kopie zapasowe zostają.
- Claude widzi ostatni commit, nie niezatwierdzone zmiany z Twojego katalogu.
- Eksport diagramu do Excalidraw (opcjonalny w ADR-025) nie jest zrobiony. Źródło można skopiować.
- Licznik zużycia Claude obejmuje tylko prace uruchomione z tej aplikacji.
- Treść usunięta po 30 dniach może jeszcze być w starszych kopiach zapasowych: w dziennych i tygodniowych około miesiąca, w ręcznych, sprzed migracji i w `quarantine` dłużej.
- Podpis jest ad hoc, bez notaryzacji. Na innym Macu system zablokuje aplikację.
- Po każdym nowym buildzie macOS może ponownie zapytać o dostęp do folderów, bo podpis ad hoc się zmienia.
- `project_id` nie ma jeszcze klucza obcego. Doda go migracja, która utworzy tabelę `projects`.
