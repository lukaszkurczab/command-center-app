import { type Language, languages, locale, type ApprovalMode, approvalModes, type Backup, type Repository, type RpcResult, type Settings, tr } from "@command-center/contracts";
import { open } from "@tauri-apps/plugin-dialog";
import { Fragment, type ReactNode, useRef, useState } from "react";
import { call } from "./api.ts";
import { useVisit } from "./Areas.tsx";
import { whenText } from "./automation-lead.ts";
import type { ClaudeStatusHandle } from "./ClaudeStatus.tsx";
import { Icon, type IconName } from "./Icons.tsx";
import { showLanguage } from "./lang.ts";
import { backupDays, settingsLead } from "./settings-lead.ts";
import { backupKindText, formatSize, formatTime, providerReasonText } from "./texts.ts";
import { ConfirmButton, ErrorLine, IconButton, Screen, Section, useAction } from "./ui.tsx";

type Visit<T> = ReturnType<typeof useVisit<T>>;
/** The settings, and a way to change some of them that throws when it fails. */
interface SettingsPart { settings: Visit<Settings>; update: (change: Partial<Settings>) => Promise<void> }

export function SettingsView({ lastSeq, lastBackupAt, claude }: { lastSeq: number; lastBackupAt: number | null; claude: ClaudeStatusHandle }) {
  const settings = useVisit(true, () => call("settings.get", {}));
  const repositories = useVisit(true, () => call("repositories.list", {}), lastSeq);
  const backups = useVisit(true, () => call("backups.list", {}), lastBackupAt);
  const memory = useVisit(true, () => call("system.resources", {}));
  const creating = useAction();

  const update = async (change: Partial<Settings>) => settings.set(await call("settings.update", change));
  const createBackup = () => void creating.run(async () => { await call("backups.create", {}); backups.reload(); });
  const lastBackup = backups.data ? backups.data[0]?.createdAt ?? null : lastBackupAt;
  const provider = claude.status?.provider;
  const mode = settings.data?.approvalMode;
  const lead = settingsLead({ mode, unread: !settings.data && settings.error !== null, provider: provider?.status, lastBackupAt: lastBackup });
  const fault = lead === "unread" || lead === "claude" || lead === "backup";
  const part = { settings, update };

  return (
    <Screen mood={fault ? "wait" : "calm"} scene={<Stones />}>
      <header className="screen-head">
        <h1>{tr("Ustawienia", "Settings")}</h1>
        <nav aria-label={tr("Części ustawień", "Parts of the settings")}>
          {[["set-allow", tr("Zgody", "Approvals")], ["set-place", tr("Katalogi i dostawa", "Folders and delivery")], ["set-app", tr("Aplikacja", "App")]].map(([id, name]) => <button key={id} type="button" onClick={() => goTo(id!)}>{name}</button>)}
        </nav>
      </header>

      <div className="hero">
        <div className="lead">
          {lead === "unread" ? (
            <>
              <h2 className="headline">{tr("Nie udało się odczytać ustawień", "The settings could not be read")}</h2>
              <p>{tr("Zapisane wartości się nie zmieniły. Claude dalej pracuje według nich.", "The saved values have not changed. Claude still works by them.")}</p>
              <ErrorLine text={settings.error} />
              <div className="buttons"><button type="button" className="primary" onClick={settings.reload}>{tr("Spróbuj ponownie", "Try again")}</button></div>
            </>
          ) : lead === "claude" ? (
            <>
              <h2 className="headline">{provider!.status === "degraded" ? tr("Claude Code nie odpowiada", "Claude Code is not responding") : tr("Claude Code jest niedostępny", "Claude Code is unavailable")}</h2>
              <p>{provider!.reason ? providerReasonText[provider!.reason] : tr("Prace nie ruszą, dopóki nie zadziała.", "Tasks won't start until it works.")}</p>
              <ErrorLine text={claude.error} />
              <div className="buttons">
                <button type="button" className="primary" disabled={claude.busy} onClick={() => void claude.refresh()}>{tr("Sprawdź ponownie", "Check again")}</button>
                <button type="button" onClick={() => goTo("claude-path")}>{tr("Pokaż ścieżkę", "Show the path")}</button>
              </div>
            </>
          ) : lead === "backup" ? (
            <>
              <h2 className="headline">{tr("Nie ma jeszcze żadnej kopii zapasowej", "There is no backup yet")}</h2>
              <p>{tr("Aplikacja robi kopię raz dziennie. Pierwszą możesz zrobić od razu.", "The app makes a backup once a day. You can make the first one right away.")}</p>
              <ErrorLine text={creating.error} />
              <div className="buttons"><button type="button" className="primary" disabled={creating.busy} onClick={createBackup}>{tr("Zrób kopię teraz", "Back up now")}</button></div>
            </>
          ) : lead === "loading" ? <h2 className="headline" aria-live="polite">{tr("Czytam ustawienia…", "Loading settings…")}</h2> : (
            <>
              <p className="lead-kind"><Icon name="settings" />{tr("Zgody agenta: tryb ", "Agent approvals: mode ")}{modes[lead].name}</p>
              <h2 className="headline">{modes[lead].headline}</h2>
              <p>{modes[lead].note}</p>
            </>
          )}
        </div>
        <section className="lift" aria-label={tr("Stan aplikacji", "App status")}>
          <header><h2>{tr("Stan", "Status")}</h2><IconButton icon="refresh" label={tr("Odśwież stan", "Refresh the status")} disabled={claude.busy} onClick={() => { memory.reload(); void claude.refresh(); }} /></header>
          <dl className="gauges">
            <Gauge icon="claude" name="Claude Code" tone={provider?.status === "connected" ? "good" : lead === "claude" ? "bad" : undefined}>
              {provider ? provider.status === "connected" ? provider.version ?? tr("połączony", "connected") : provider.status === "unknown" ? tr("niesprawdzony", "not checked") : tr("niedostępny", "unavailable") : unread(claude.error)}
            </Gauge>
            <Gauge icon="archive" name={tr("Ostatnia kopia", "Last backup")} tone={lastBackup === null ? "bad" : undefined}>{lastBackup === null ? tr("brak", "none") : whenText(new Date(lastBackup).toISOString(), Date.now())}</Gauge>
            <Gauge icon="projects" name={tr("Katalogi", "Folders")}>{repositories.data ? repositories.data.length : unread(repositories.error)}</Gauge>
            <Gauge icon="chart" name={tr("Wolna pamięć", "Free memory")}>{memory.data && !memory.error ? memory.data.freePercent === null ? tr("nieznana", "unknown") : `${memory.data.freePercent}%` : unread(memory.error)}</Gauge>
          </dl>
          {typeof memory.data?.freePercent === "number" && !memory.error && <span className="meter" aria-hidden="true"><span style={{ width: `${memory.data.freePercent}%` }} /></span>}
        </section>
      </div>

      <ApprovalModes {...part} noted={lead === mode} />
      <div className="set-pair">
        <AllowRules {...part} />
        <WriteFolders {...part} />
      </div>

      <GroupHead id="set-place" title={tr("Katalogi i dostawa", "Folders and delivery")} />
      <Directories {...part} repositories={repositories} />

      <GroupHead id="set-app" title={tr("Aplikacja", "App")} />
      <div className="set-pair">
        <Backups backups={backups} creating={creating} onCreate={createBackup} />
        <div>
          <LanguageChoice {...part} />
          <ClaudePath {...part} />
          <Copies />
        </div>
      </div>
    </Screen>
  );
}

const unread = (error: string | null) => (error ? tr("nie odczytano", "not read") : "…");
const goTo = (id: string) => {
  const target = document.getElementById(id);
  target?.scrollIntoView({ block: id === "claude-path" ? "center" : "start" });
  target?.focus({ preventScroll: true });
};

const GroupHead = ({ id, title }: { id: string; title: string }) => <div className="cards-head"><h2 id={id} tabIndex={-1}>{title}</h2></div>;

const Gauge = ({ icon, name, tone, children }: { icon: IconName; name: string; tone?: "good" | "bad" | undefined; children: ReactNode }) => (
  <div data-tone={tone}><dt><Icon name={icon} />{name}</dt><dd>{children}</dd></div>
);

/** A part that is still being read or that could not be read says so, so it never looks like a part with nothing in it. */
function ReadState({ visit }: { visit: Pick<Visit<unknown>, "data" | "error" | "reload"> }) {
  if (visit.error) return <div className="unread"><ErrorLine text={tr(`Nie udało się odczytać. ${visit.error}`, `Could not be read. ${visit.error}`)} /><button type="button" onClick={visit.reload}>{tr("Spróbuj ponownie", "Try again")}</button></div>;
  return visit.data === undefined ? <p className="empty" role="status">{tr("Czytam…", "Loading…")}</p> : null;
}

type Answer = "alone" | "filter" | "asks" | "never";
const answers: Record<Answer, { icon: IconName; text: string }> = {
  alone: { icon: "check", text: tr("sam", "on its own") }, filter: { icon: "claude", text: tr("filtr", "filter") }, asks: { icon: "question", text: tr("pyta", "asks") }, never: { icon: "close", text: tr("nie może", "can't") },
};
/** What each mode does with a kind of step, in the order of `approvalModes`. The rules themselves live in `policy.ts`. */
const steps: [string, Answer, Answer, Answer][] = [
  [tr("Proste odczyty i zmiany plików w kopii", "Plain reads and file changes in the copy"), "alone", "alone", "alone"],
  [tr("Zapis notatek w sejfie projektu", "Writing notes in the project's vault"), "asks", "alone", "alone"],
  [tr("Pozostałe polecenia powłoki", "Other shell commands"), "asks", "alone", "filter"],
  [tr("Sieć", "Network"), "asks", "alone", "filter"],
  [tr("Odczyt plików systemu i narzędzi, bez powłoki", "Reading system and tool files, without the shell"), "never", "alone", "alone"],
  [tr("Odczyt Twoich folderów spoza projektu", "Reading your folders outside the project"), "asks", "asks", "asks"],
  [tr("Polecenia, które usuwają lub zmieniają coś poza kopią i folderami do zapisu", "Commands that delete or change something outside the copy and the writable folders"), "asks", "asks", "filter"],
  [tr("brew, ssh i polecenia gh, które coś zmieniają", "brew, ssh and gh commands that change something"), "asks", "asks", "filter"],
  [tr("Push i publikacja, sudo, rm -rf na katalogu domowym", "Push and publishing, sudo, rm -rf on the home folder"), "asks", "asks", "asks"],
  [tr("Zmiana konfiguracji agenta i gita, bez powłoki", "Changing the agent and git configuration, without the shell"), "asks", "asks", "asks"],
  [tr("Odczyt sekretów (.ssh, .aws) poza kopią, bez powłoki", "Reading secrets (.ssh, .aws) outside the copy, without the shell"), "never", "asks", "asks"],
  [tr("Zapis poza kopią, sejfem projektu i folderami do zapisu, bez powłoki", "Writing outside the copy, the project's vault and the writable folders, without the shell"), "never", "never", "never"],
];
const modes: Record<ApprovalMode, { name: string; tag: string; headline: string; note: string; text: string }> = {
  careful: {
    name: tr("Ostrożny", "Careful"), tag: tr("domyślny", "default"), headline: tr("Claude pyta prawie o wszystko", "Claude asks about almost everything"),
    note: tr("Bez pytania zmienia pliki tylko w kopii repozytorium i w folderach do zapisu, a czyta też folder i sejf projektu.", "Without asking, it changes files only in the copy of the repository and in the writable folders, and also reads the project's folder and vault."),
    text: tr("Bez pytania idą proste odczyty i proste zmiany plików w kopii repozytorium, odczyt folderu i sejfu projektu oraz zapis w folderach do zapisu. Pozostałe polecenia powłoki, sieć, zapis w sejfie i odczyt Twoich folderów spoza projektu pytają. Pliki systemu i narzędzi oraz sekrety (.ssh, .aws) agent może czytać tylko poleceniem powłoki, za Twoją zgodą.", "These go through without asking: plain reads and plain file changes in the copy of the repository, reading the project's folder and vault, and writing in the writable folders. Other shell commands, the network, writing in the vault and reading your folders outside the project ask first. The agent can read system and tool files and secrets (.ssh, .aws) only with a shell command, with your approval."),
  },
  trusted: {
    name: tr("Zaufany", "Trusted"), tag: tr("Twoje uprawnienia", "your permissions"), headline: tr("Claude robi prawie wszystko sam", "Claude does almost everything on its own"),
    note: tr("Polecenia powłoki działają z Twoimi uprawnieniami. Kopia repozytorium chroni Twoje pliki projektu, ale nie chroni reszty dysku przed błędnym poleceniem, którego lista pytań nie zatrzyma.", "Shell commands run with your permissions. The copy of the repository protects your project files, but it does not protect the rest of the disk from a wrong command that the list of questions does not stop."),
    text: tr("Agent robi prawie wszystko sam: polecenia powłoki, odczyt plików systemu i narzędzi, zapis w sejfie projektu i sieć. Pytam tylko o push i publikację, sudo, brew, ssh, polecenia gh, które coś zmieniają, podobne polecenia zmieniające system, usuwanie i zmiany poza kopią, odczyt Twoich folderów spoza projektu, zmiany przez łączniki, zmianę konfiguracji agenta i gita oraz odczyt miejsc z sekretami (.ssh, .aws, .env poza kopią). Tych dwóch ostatnich pilnuję, gdy agent używa narzędzi do plików: polecenie powłoki może tam przejść bez pytania. Zapis narzędziem do plików nadal tylko w kopii, w sejfie projektu i w folderach do zapisu. W trybach ostrożnym i zaufanym o to, co zleciłeś (ponowne CI), nie pytam drugi raz.", "The agent does almost everything on its own: shell commands, reading system and tool files, writing in the project's vault and the network. You are asked only about push and publishing, sudo, brew, ssh, gh commands that change something, similar commands that change the system, deleting and changing things outside the copy, reading your folders outside the project, changes through connectors, changing the agent and git configuration, and reading places with secrets (.ssh, .aws, .env outside the copy). The last two are guarded when the agent uses file tools: a shell command can get there without asking. Writing with a file tool is still limited to the copy, the project's vault and the writable folders. In the careful and trusted modes you are not asked again about what you ordered yourself (re-running CI)."),
  },
  auto: {
    name: "Auto", tag: tr("zużywa więcej limitu", "uses more of the limit"), headline: tr("O poleceniach decyduje filtr Claude", "Claude's filter decides about commands"),
    note: tr("Filtr zamiast Ciebie puszcza albo blokuje. Każda ocena to dodatkowe zapytanie, więc limit może schodzić szybciej.", "The filter allows or blocks instead of you. Each check is an extra request, so the limit may go down faster."),
    text: tr("Polecenia, które nie są oczywiście bezpieczne, ocenia filtr Claude Code zamiast Ciebie: puszcza albo blokuje. Obejmuje też zadania z logiem z CI. Pytam tylko o push i publikację, sudo, wymuszony push, rm -rf na katalogu domowym i podobne, odczyt Twoich folderów spoza projektu, zmiany przez łączniki oraz sekrety i konfigurację agenta i gita, gdy agent używa narzędzi do plików. Te same miejsca w poleceniu powłoki i usuwanie poza kopią też ocenia filtr. Zapis w sejfie projektu idzie bez pytania. Każda ocena to dodatkowe zapytanie, więc limit może schodzić szybciej.", "Commands that are not obviously safe are judged by Claude Code's filter instead of you: it allows or blocks them. This includes tasks with a CI log. You are asked only about push and publishing, sudo, force push, rm -rf on the home folder and the like, reading your folders outside the project, changes through connectors, and secrets and the agent and git configuration when the agent uses file tools. The same places in a shell command, and deleting outside the copy, are also judged by the filter. Writing in the project's vault goes through without asking. Each check is an extra request, so the limit may go down faster."),
  },
};

/** The three modes side by side: a column is a mode, a row is a kind of step. `noted`: the warning of the mode already stands in front. */
function ApprovalModes({ settings, update, noted }: SettingsPart & { noted: boolean }) {
  const { busy, error, run } = useAction();
  const mode = settings.data?.approvalMode;
  const choose = (next: ApprovalMode) => { if (!busy) void run(() => update({ approvalMode: next })); };
  return (
    <section className="modes" aria-labelledby="set-allow">
      <header>
        <h2 id="set-allow" tabIndex={-1}>{tr("Co Claude robi sam, a o co pyta", "What Claude does on its own and what it asks about")}</h2>
        <small role="status">{busy ? tr("Zapisuję…", "Saving…") : ""}</small>
      </header>
      <ReadState visit={settings} />
      <ErrorLine text={error && tr(`Nie udało się zmienić trybu. ${error}`, `The mode could not be changed. ${error}`)} />
      {/* The table stays while nothing is chosen: what the modes mean does not depend on the read. */}
      <table>
        <thead>
          <tr>
            <td />
            {approvalModes.map((m) => (
              <th key={m} scope="col" data-on={m === mode ? "" : undefined}>
                <label>
                  <input type="radio" name="approval-mode" checked={m === mode} disabled={!mode} aria-describedby={`mode-${m}`} onChange={() => choose(m)} />
                  <span>{modes[m].name}<small>{modes[m].tag}</small></span>
                </label>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {steps.map(([name, ...cells]) => (
            <tr key={name}>
              <th scope="row">{name}</th>
              {cells.map((answer, i) => <td key={i} data-on={approvalModes[i] === mode ? "" : undefined}><span data-answer={answer}><Icon name={answers[answer].icon} />{answers[answer].text}</span></td>)}
            </tr>
          ))}
        </tbody>
      </table>
      {mode && mode !== "careful" && !noted && <p>{modes[mode].note}</p>}
      <p className="hint">{tr("„Bez powłoki” to narzędzia agenta do plików. To samo zrobione poleceniem podlega wierszom o poleceniach. Dotyczy prac Claude uruchamianych w tej aplikacji. Zmiana działa od następnej pracy.", "“Without the shell” means the agent's file tools. The same thing done with a command falls under the rows about commands. This applies to Claude's tasks started in this app. A change takes effect from the next task.")}</p>
      <details>
        <summary>{tr("Dokładny opis trybów", "Exact description of the modes")}</summary>
        <dl>{approvalModes.map((m) => <div key={m}><dt>{modes[m].name}</dt><dd id={`mode-${m}`}>{modes[m].text}</dd></div>)}</dl>
      </details>
    </section>
  );
}

/** Rows with one quiet button each. After a removal the focus goes to the list, because the button is gone. */
function Removable({ label, items, busy, onRemove }: { label: string; items: { key: string; label: string }[]; busy: boolean; onRemove: (key: string) => Promise<void> }) {
  const list = useRef<HTMLUListElement>(null);
  return (
    <ul ref={list} className="scroll" aria-label={label} tabIndex={-1}>
      {items.map((item) => (
        <li key={item.key} className="row">
          <span>{item.label}</span>
          <button type="button" aria-label={tr(`Usuń: ${item.label}`, `Remove: ${item.label}`)} disabled={busy} onClick={() => void onRemove(item.key).then(() => list.current?.focus())}>{tr("Usuń", "Remove")}</button>
        </li>
      ))}
    </ul>
  );
}

function AllowRules({ settings, update }: SettingsPart) {
  const { busy, error, run } = useAction();
  const rules = settings.data?.allowRules;
  return (
    <Section title={tr("Dozwolone zawsze", "Always allowed")} hint={tr("O to agent już nie pyta, we wszystkich projektach.", "The agent no longer asks about these, in any project.")}>
      <ReadState visit={settings} />
      <ErrorLine text={error} />
      {rules?.length === 0 && <p className="empty">{tr("Nic jeszcze nie dodałeś.", "You have not added anything yet.")}</p>}
      {rules && <Removable label={tr("Dozwolone zawsze", "Always allowed")} items={rules} busy={busy} onRemove={(key) => run(() => update({ allowRules: rules.filter((r) => r.key !== key) }))} />}
    </Section>
  );
}

function WriteFolders({ settings, update }: SettingsPart) {
  const [value, setValue] = useState("");
  const { busy, error, run } = useAction();
  const folders = settings.data?.writeFolders;
  const path = value.trim();
  const valid = /^(\/|~\/).+/.test(path);
  return (
    <Section title={tr("Foldery do zapisu", "Writable folders")} hint={tr("Foldery projektu poza Gitem, w których praca tego projektu może tworzyć i zmieniać pliki. Usuwanie i przenoszenie dalej wymaga zgody.", "Project folders outside Git where this project's tasks can create and change files. Deleting and moving still needs an approval.")}>
      <ReadState visit={settings} />
      <ErrorLine text={error} />
      {folders?.length === 0 && <p className="empty">{tr("Nic jeszcze nie dodałeś. Prace czytają folder projektu, ale w nim nie zapisują.", "You have not added anything yet. Tasks read the project's folder but do not write to it.")}</p>}
      {folders && <Removable label={tr("Foldery do zapisu", "Writable folders")} items={folders.map((f) => ({ key: f, label: f }))} busy={busy} onRemove={(key) => run(() => update({ writeFolders: folders.filter((f) => f !== key) }))} />}
      <form
        className="set-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (folders && valid) void run(async () => { await update({ writeFolders: [...folders.filter((f) => f !== path), path] }); setValue(""); });
        }}
      >
        <input aria-label={tr("Ścieżka folderu", "Folder path")} aria-describedby="folder-rule" aria-invalid={path !== "" && !valid} placeholder={tr("~/Desktop/Projects/Projekt/folder", "~/Desktop/Projects/Project/folder")} spellCheck={false} value={value} onChange={(event) => setValue(event.target.value)} />
        <button type="submit" disabled={busy || !folders || !valid}>{tr("Dodaj", "Add")}</button>
      </form>
      <p id="folder-rule" className="hint" role="status">{path !== "" && !valid && tr("Podaj pełną ścieżkę: od / albo od ~/.", "Enter a full path, starting with / or ~/.")}</p>
    </Section>
  );
}

/** Where Claude works and where finished work of each repository goes (ADR-096). No rule: merged into the branch the owner is on. */
type Delivery = Settings["delivery"][string]["mode"];

function Directories({ settings, update, repositories }: SettingsPart & { repositories: Visit<Repository[]> }) {
  const [opened, setOpened] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const list = useRef<HTMLUListElement>(null);
  const rules = settings.data?.delivery;
  const reread = async () => repositories.set(await call("repositories.list", {}));

  const add = async () => {
    const path = await open({ directory: true, title: tr("Wybierz repozytorium", "Choose a repository") });
    if (!path) return;
    await call("repositories.connect", { path });
    await reread();
  };
  const save = (path: string, mode: Delivery, branch: string) => run(async () => {
    const { [path]: _, ...rest } = rules!;
    await update({ delivery: mode === "merge" && branch.trim() === "" ? rest : { ...rest, [path]: { mode, branch: branch.trim() || null } } });
  });
  return (
    <Section
      title={tr("Katalogi robocze", "Working folders")} hint={tr("Claude będzie mógł pracować tylko w tych repozytoriach.", "Claude will be able to work only in these repositories.")}
      action={<button type="button" disabled={busy} onClick={() => void run(add)}><Icon name="plus" />{tr("Dodaj katalog…", "Add a folder…")}</button>}
    >
      <ReadState visit={repositories} />
      {repositories.data && !rules && <ReadState visit={settings} />}
      <ErrorLine text={error} />
      {opened && <p className="status" data-tone="good" role="status">{tr("PR etapu: ", "Stage PR: ")}{opened}</p>}
      {repositories.data?.length === 0 && <p className="empty">{tr("Nie ma jeszcze żadnego katalogu.", "There are no folders yet.")}</p>}
      <ul ref={list} className="repo-list" aria-label={tr("Katalogi robocze", "Working folders")} tabIndex={-1}>
        {repositories.data?.map((repo) => {
          const path = repo.localPath;
          const rule = (path && rules?.[path]) || { mode: "merge" as const, branch: null };
          return (
            <li key={repo.id} className="row">
              <div><strong title={repo.name}>{repo.name}</strong><code title={path ?? undefined}>{path}</code></div>
              {path && rules && (
                <div className="delivery">
                  <Icon name={rule.mode === "merge" ? "merge" : "upload"} />
                  <select aria-label={tr(`Sposób dostawy: ${repo.name}`, `Delivery method: ${repo.name}`)} disabled={busy} value={rule.mode} onChange={(event) => void save(path, event.target.value as Delivery, rule.branch ?? "")}>
                    <option value="merge">{tr("Scal do gałęzi", "Merge into a branch")}</option>
                    <option value="pr">{tr("Otwórz PR", "Open a PR")}</option>
                    <option value="pr_merge">{tr("PR i scalenie", "PR, then merge")}</option>
                  </select>
                  <input aria-label={tr(`Gałąź etapu: ${repo.name}`, `Stage branch: ${repo.name}`)} placeholder={tr("bieżąca gałąź", "current branch")} title={rule.branch ?? undefined} spellCheck={false} defaultValue={rule.branch ?? ""} onBlur={(event) => event.target.value.trim() !== (rule.branch ?? "") && void save(path, rule.mode, event.target.value)} />
                  {rule.mode === "merge" && rule.branch && <button type="button" disabled={busy} onClick={() => void run(async () => setOpened((await call("github.openStagePr", { path })).url))}>{tr("Otwórz PR etapu", "Open the stage PR")}</button>}
                </div>
              )}
              <ConfirmButton
                label={tr("Odłącz", "Disconnect")} confirm={tr("Na pewno odłączyć?", "Really disconnect?")} disabled={busy}
                onConfirm={() => void run(async () => { await call("repositories.disconnect", { id: repo.id }); await reread(); list.current?.focus(); })}
              />
            </li>
          );
        })}
      </ul>
      {repositories.data && repositories.data.length > 0 && (
        <dl className="set-legend">
          <div><dt><Icon name="merge" />{tr("Gałąź etapu", "Stage branch")}</dt><dd>{tr("prace startują z niej i do niej są scalane", "tasks start from it and are merged into it")}</dd></div>
          <div><dt><Icon name="upload" />PR</dt><dd>{tr("aplikacja wypycha gałąź pracy i otwiera PR, niczego nie scala", "the app pushes the task's branch and opens a PR, it merges nothing")}</dd></div>
          <div><dt><Icon name="upload" /><Icon name="merge" />{tr("PR i scalenie", "PR, then merge")}</dt><dd>{tr("aplikacja otwiera PR i scala go, gdy przejdą sprawdzenia na GitHubie", "the app opens a PR and merges it once the checks on GitHub pass")}</dd></div>
        </dl>
      )}
    </Section>
  );
}

const languageNames: Record<Language, string> = { pl: "Polski", en: "English" };

function LanguageChoice({ settings, update }: SettingsPart) {
  const { busy, error, run } = useAction();
  return (
    <Section title={tr("Język", "Language")} hint={tr("Język aplikacji. Zmiana odświeża okno, więc najpierw zapisz to, co wpisujesz.", "The language of the app. Changing it reloads the window, so save what you are typing first.")}>
      <ReadState visit={settings} />
      <div className="switch" role="radiogroup" aria-label={tr("Język", "Language")}>
        {languages.map((id) => (
          <button
            key={id} type="button" role="radio" lang={id} aria-checked={settings.data?.language === id} disabled={busy || !settings.data}
            onClick={() => void run(async () => { await update({ language: id }); showLanguage(id); })}
          >{languageNames[id]}</button>
        ))}
      </div>
      <ErrorLine text={error} />
    </Section>
  );
}

function ClaudePath({ settings, update }: SettingsPart) {
  const [typed, setTyped] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const { busy, error, run } = useAction();
  const saved = settings.data?.claudePath ?? "";
  const value = typed ?? saved;
  const changed = value.trim() !== saved;
  const type = (next: string | null) => { setTyped(next); setMissing(false); };
  const detect = async () => {
    const [found] = (await call("settings.detectClaude", {})).candidates;
    if (found) type(found);
    else setMissing(true);
  };
  return (
    <Section title="Claude Code" hint={tr("Ścieżka do zainstalowanego programu claude. Aplikacja go nie zmienia ani nie loguje.", "The path to the installed claude program. The app does not change it or sign it in.")}>
      <ReadState visit={settings} />
      <form className="set-form" onSubmit={(event) => { event.preventDefault(); void run(async () => { await update({ claudePath: value.trim() || null }); type(null); }); }}>
        <input
          id="claude-path" type="text" aria-label={tr("Ścieżka do programu claude", "Path to the claude program")} placeholder="/Users/…/.local/bin/claude" spellCheck={false}
          disabled={!settings.data} title={value} value={value} onChange={(event) => type(event.target.value)}
        />
        <button type="button" disabled={busy || !settings.data} onClick={() => void run(detect)}>{tr("Wykryj", "Detect")}</button>
        <button type="submit" disabled={busy || !settings.data || !changed}>{tr("Zapisz", "Save")}</button>
      </form>
      <p className="hint" role="status">{busy ? tr("Chwila…", "One moment…") : missing ? tr("Nie znalazłem programu claude. Wpisz ścieżkę ręcznie.", "The claude program was not found. Enter the path by hand.") : settings.data && changed ? tr("Zmiana czeka na zapisanie.", "The change is waiting to be saved.") : ""}</p>
      <ErrorLine text={error} />
    </Section>
  );
}

function Copies() {
  const [result, setResult] = useState<RpcResult<"worktrees.cleanup"> | null>(null);
  const { busy, error, run } = useAction();
  return (
    <Section
      title={tr("Kopie robocze", "Working copies")}
      hint={tr("Usuwa kopie zakończonych prac, w których nie ma niczego, czego nie masz już u siebie. Pliki ignorowane przez git w tych kopiach też znikają. Treść rozmów usuwa się sama po 90 dniach.", "Deletes the copies of finished tasks that hold nothing you don't already have. Files ignored by git in those copies go too. The content of conversations is deleted by itself after 90 days.")}
      action={<ConfirmButton label={tr("Posprzątaj", "Clean up")} confirm={tr("Usunąć scalone kopie?", "Delete merged copies?")} disabled={busy} onConfirm={() => void run(async () => setResult(await call("worktrees.cleanup", {})))} />}
    >
      <ErrorLine text={error} />
      {busy && <p className="empty" role="status">{tr("Sprzątam…", "Cleaning up…")}</p>}
      {result && !busy && <p role="status">{tr("Usunięte kopie: ", "Copies deleted: ")}{result.removed}{tr(". Zostawione: ", ". Kept: ")}{result.kept.length}.</p>}
      {result && result.kept.length > 0 && <ul className="scroll">{result.kept.map((k, i) => <li key={i}><strong>{k.title}</strong><small>{k.reason}</small></li>)}</ul>}
    </Section>
  );
}

const shownDays = 28;
function Backups({ backups, creating, onCreate }: { backups: Visit<Backup[]>; creating: ReturnType<typeof useAction>; onCreate: () => void }) {
  const days = backups.data && backupDays(backups.data, Date.now(), shownDays);
  return (
    <Section
      title={tr("Kopie zapasowe", "Backups")} hint={tr("Aplikacja robi kopię raz dziennie. Zachowuje 7 dziennych i 4 tygodniowe, a ręcznych nie usuwa.", "The app makes a backup once a day. It keeps 7 daily and 4 weekly ones and never deletes manual ones.")}
      action={<button type="button" disabled={creating.busy} onClick={onCreate}>{tr("Zrób kopię teraz", "Back up now")}</button>}
    >
      <ErrorLine text={creating.error} />
      <ReadState visit={backups} />
      {backups.data?.length === 0 && <p className="empty">{tr("Nie ma jeszcze żadnej kopii.", "There are no backups yet.")}</p>}
      {backups.data && backups.data.length > 0 && (
        <>
          <div className="copy-days" role="img" aria-label={tr(`Dni z kopią w ostatnich ${shownDays} dniach: ${days!.filter((d) => d.backups.length > 0).length}`, `Days with a backup in the last ${shownDays} days: ${days!.filter((d) => d.backups.length > 0).length}`)}>
            {days!.map(({ date, backups: made }) => (
              <i key={date.getTime()} data-kind={made.some((b) => b.kind === "manual") ? "manual" : made.length > 0 ? "made" : undefined}
                title={`${date.toLocaleDateString(locale(), { day: "numeric", month: "long" })}: ${made.length > 0 ? made.map((b) => backupKindText[b.kind]).join(", ") : tr("bez kopii", "no backup")}`} />
            ))}
            <small>{tr("4 tygodnie temu", "4 weeks ago")}</small><small>{tr("dziś", "today")}</small>
          </div>
          <p className="copy-key"><span data-kind="made">{tr("kopia", "backup")}</span><span data-kind="manual">{tr("kopia ręczna", "manual backup")}</span></p>
          <details>
            <summary>{tr("Przywróć dane z kopii (", "Restore data from a backup (")}{backups.data.length})</summary>
            <BackupRows backups={backups.data} />
          </details>
        </>
      )}
    </Section>
  );
}

function BackupRows({ backups }: { backups: Backup[] }) {
  const { busy, error, run } = useAction();
  return (
    <>
      <ErrorLine text={error} />
      <ul className="scroll">
        {backups.map((backup) => (
          <li key={backup.fileName} className="row">
            <div>
              <strong>{formatTime(backup.createdAt)}</strong>
              <span className="hint">{backupKindText[backup.kind]}, {formatSize(backup.sizeBytes)}</span>
            </div>
            <ConfirmButton
              label={tr("Przywróć", "Restore")} confirm={tr("Zastąpić obecne dane?", "Replace the current data?")} disabled={busy}
              onConfirm={() => void run(() => call("backups.restore", { fileName: backup.fileName }))}
            />
          </li>
        ))}
      </ul>
    </>
  );
}

/** The copies to choose from while the database is being repaired. */
export function BackupList({ reloadKey }: { reloadKey: number | null }) {
  const { data, error } = useVisit(true, () => call("backups.list", {}), reloadKey);
  return (
    <>
      <ErrorLine text={error} />
      {data?.length === 0 && <p className="empty">{tr("Nie ma jeszcze żadnej kopii.", "There are no backups yet.")}</p>}
      <BackupRows backups={data ?? []} />
    </>
  );
}

/** Smooth stones resting on one another: things put in their place, lit from the upper right. */
const stones = [
  { d: "M1180 430 C1160 330 1290 270 1420 280 C1560 290 1680 350 1670 440 C1660 520 1200 530 1180 430 Z", light: 0.5, blur: 9 },
  { d: "M960 470 C940 390 1050 340 1170 346 C1300 352 1390 400 1380 470 C1370 540 975 545 960 470 Z", light: 0.7, blur: 6 },
  { d: "M1050 316 C1046 264 1120 232 1200 236 C1284 240 1338 274 1332 318 C1326 362 1056 366 1050 316 Z", light: 0.85, blur: 4 },
];
function Stones() {
  return (
    <>
      <defs>
        <radialGradient id="stones-light" cx="1470" cy="30" r="620" gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="currentColor" stopOpacity="0.55" /><stop offset="0.45" stopColor="currentColor" stopOpacity="0.16" /><stop offset="1" stopColor="currentColor" stopOpacity="0" /></radialGradient>
        {stones.map(({ light, blur }, i) => (
          <Fragment key={blur}>
            <linearGradient id={`stone-${i}`} x1="0.8" y1="0" x2="0.35" y2="0.9"><stop offset="0" stopColor="currentColor" stopOpacity={light} /><stop offset="0.5" stopColor="currentColor" stopOpacity={light / 3} /><stop offset="1" stopColor="currentColor" stopOpacity="0" /></linearGradient>
            <filter id={`stone-blur-${i}`} x="-20%" y="-30%" width="140%" height="160%"><feGaussianBlur stdDeviation={blur} /></filter>
          </Fragment>
        ))}
      </defs>
      <rect width="1600" height="480" fill="url(#stones-light)" />
      {stones.map(({ d, blur }, i) => (
        <g key={blur} filter={`url(#stone-blur-${i})`}>
          <path d={d} fill="#0a1230" fillOpacity="0.66" />
          <path d={d} fill={`url(#stone-${i})`} />
        </g>
      ))}
    </>
  );
}
