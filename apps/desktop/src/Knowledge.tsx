import { tr } from "@command-center/contracts";
import type { Note, NoteAnswer, NoteRef, RpcResult } from "@command-center/contracts";
import { Fragment, useEffect, useRef, useState } from "react";
import { call } from "./api.ts";
import { RichText } from "./Diagram.tsx";
import { Icon } from "./Icons.tsx";
import { folderOf, listState, meaningNote } from "./note-list.ts";
import { NoteEditor } from "./NoteEditor.tsx";
import { errorText } from "./texts.ts";
import { ErrorLine, IconButton, Scene, Screen } from "./ui.tsx";

/** How many notes are shown at first, and after "Więcej". */
const few = 6, many = 50;

/** The notes of every vault: the search leads until a note is open, then the note does. */
export function KnowledgeView({ visible, pick }: { visible: boolean; pick: { path: string } | null }) {
  const [query, setQuery] = useState("");
  const [vault, setVault] = useState("");
  const [vaults, setVaults] = useState<string[]>([]);
  // The question is kept with its answer, so a list for older words is never taken for the current one.
  const [found, setFound] = useState<{ asked: string; query: string; notes: NoteRef[] } | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [mode, setMode] = useState<"read" | "edit" | "new">("read");
  const [version, setVersion] = useState(0);
  const [more, setMore] = useState(false);
  const [meaning, setMeaning] = useState<RpcResult<"notes.meaning"> | null>(null);
  // Kept with its question too: another question hides it, the same one brings it back without asking Claude again.
  const [reply, setReply] = useState<{ to: string; result?: NoteAnswer; error?: string } | null>(null);
  const [opening, setOpening] = useState(false);
  const [vaultsError, setVaultsError] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const wanted = useRef(0);
  const field = useRef<HTMLInputElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const asked = JSON.stringify([query, vault, more, version]);
  const checkMeaning = () => void call("notes.meaning", {}).then(setMeaning, () => undefined);

  useEffect(() => setMore(false), [query, vault]);
  useEffect(() => { if (visible) call("notes.vaults", {}).then((names) => { setVaults(names); setVaultsError(null); }, (e) => setVaultsError(errorText(e))); }, [visible, version]);
  useEffect(() => {
    if (!visible) return;
    let current = true;
    setListError(null);
    const timer = setTimeout(() => call("notes.search", { query, limit: more ? many : few, meaning: true, ...(vault ? { vault } : {}) }).then((notes) => {
      if (!current) return;
      setFound({ asked, query, notes });
      // Asked after the search: a question is what starts the index.
      if (query.trim()) checkMeaning();
    }, (e) => { if (current) setListError(errorText(e)); }), query ? 250 : 0);
    return () => { current = false; clearTimeout(timer); };
  }, [visible, query, vault, version, more]);

  /** The last note asked for wins, also when an earlier one answers after it. */
  const open = async (path: string) => {
    const turn = ++wanted.current;
    setOpening(true);
    try {
      const read = await call("notes.read", { path });
      if (turn !== wanted.current) return;
      setNote(read); setMode("read"); setError(null);
    } catch (e) {
      if (turn === wanted.current) setError(errorText(e));
    } finally {
      if (turn === wanted.current) setOpening(false);
    }
  };
  const question = JSON.stringify([query.trim(), vault]);
  const ask = async () => {
    setReply({ to: question });
    const settle = (part: { result?: NoteAnswer; error?: string }) => setReply((now) => (now?.to === question ? { to: question, ...part } : now));
    await call("notes.ask", { question: query.trim(), ...(vault ? { vault } : {}) }).then((result) => settle({ result }), (e) => settle({ error: errorText(e) }));
    checkMeaning();
  };
  const show = (next: "read" | "edit" | "new") => { wanted.current++; setOpening(false); setError(null); setMode(next); };
  const close = () => { show("read"); setNote(null); };
  const changed = () => setVersion((v) => v + 1);
  useEffect(() => { if (pick) void open(pick.path); }, [pick]);

  const shown = mode === "new" ? `new ${vault}` : note && `${mode} ${note.path}`;
  // The control that changed the screen may be gone with the old one; then the keyboard goes on from what is now in front.
  useEffect(() => {
    if (visible && (document.activeElement === null || document.activeElement === document.body)) (shown ? title : field).current?.focus();
  }, [shown]);

  const waiting = found?.asked !== asked;
  const answered = found?.query.trim() ? tr("Wyniki", "Results") : tr("Ostatnio zmienione", "Recently changed");
  const partial = query.trim() && meaning ? meaningNote(meaning) : null;
  const search = (
    <div className="find">
      <Icon name="search" />
      <input ref={field} type="search" aria-label={tr("Szukaj w notatkach", "Search notes")} placeholder={tr("Szukaj w notatkach", "Search notes")} value={query} onChange={(e) => setQuery(e.target.value)} />
      <select aria-label={tr("Projekt", "Project")} value={vault} onChange={(e) => setVault(e.target.value)}>
        <option value="">{tr("Wszystkie projekty", "All projects")}</option>
        {vaults.map((v) => <option key={v} value={v}>{v}</option>)}
      </select>
    </div>
  );
  const coverage = partial && (
    <div className="coverage">
      {meaning!.state === "working" && <span className="meter" aria-hidden="true"><span style={{ width: `${(100 * meaning!.indexed) / Math.max(1, meaning!.total)}%` }} /></span>}
      <small>{partial}</small>
    </div>
  );
  const card = (n: Omit<NoteRef, "snippet"> & { snippet?: string }) => (
    <li key={n.path}>
      <button type="button" title={n.path} aria-current={n.path === note?.path && mode !== "new" ? "true" : undefined} onClick={() => void open(n.path)}>
        <Icon name="file" /><span>{n.title}</span><small>{n.vault}{n.snippet && `: ${n.snippet}`}</small>
      </button>
    </li>
  );
  const current = reply?.to === question ? reply : null;
  const reading = current !== null && !current.result && !current.error;
  const answer = query.trim() && (
    <div className="note-answer">
      {/* No answer can change once more notes are ready or one is written, so it can be asked again. */}
      {!current?.result?.answer && (
        <button type="button" disabled={reading} title={tr("Najbliższe fragmenty notatek trafią do Claude", "The closest parts of your notes go to Claude")} onClick={() => void ask()}>
          <Icon name="claude" />{reading ? tr("Claude czyta notatki…", "Claude is reading the notes…") : current?.result ? tr("Zapytaj jeszcze raz", "Ask again") : tr("Zapytaj notatki", "Ask the notes")}
        </button>
      )}
      <div role="status">
        {current?.result && <p>{current.result.answer ?? tr("W najbliższych notatkach nie ma odpowiedzi na to pytanie.", "The closest notes do not answer this question.")}</p>}
      </div>
      {current?.result && current.result.sources.length > 0 && <ul className="note-cards" data-results="" aria-label={tr("Źródła odpowiedzi", "Sources of the answer")}>{current.result.sources.map(card)}</ul>}
      <ErrorLine text={current?.error ?? null} />
    </div>
  );
  const list = (
    <>
      <div className="cards-head">
        <h2>{answered}</h2>
        <small role="status">{opening ? tr("Otwieram notatkę…", "Opening the note…") : listError ? "" : listState({ query, vault, count: found && found.notes.length, waiting })}</small>
      </div>
      <ErrorLine text={vaultsError && vaultsError !== listError ? vaultsError : null} />
      <ErrorLine text={listError} />
      {listError ? <button type="button" onClick={changed}>{tr("Spróbuj ponownie", "Try again")}</button> : found && found.notes.length > 0 && (
        <>
          <ul className="note-cards" data-results={found.query.trim() ? "" : undefined} data-stale={waiting ? "" : undefined}>
            {found.notes.map(card)}
          </ul>
          {!waiting && !more && found.notes.length === few && <button type="button" onClick={() => setMore(true)}>{tr("Więcej", "More")}</button>}
        </>
      )}
    </>
  );

  if (!shown) {
    return (
      <Screen mood="calm" scene={<OpenBook />}>
        <header className="screen-head">
          <h1>{tr("Wiedza", "Knowledge")}</h1>
          <button type="button" disabled={vaults.length === 0} onClick={() => show("new")}><Icon name="plus" />{tr("Nowa notatka", "New note")}</button>
        </header>
        <div className="hero"><div className="lead"><p className="headline">{tr("Czego szukasz?", "What are you looking for?")}</p>{search}{coverage}{answer}<ErrorLine text={error} /></div></div>
        {list}
      </Screen>
    );
  }
  return (
    <div className="proj-screen screen knowledge" data-mood="calm">
      <aside className="proj-nav" aria-label={tr("Notatki", "Notes")}>
        <div className="proj-nav-head">
          <IconButton icon="back" label={tr("Zamknij i wróć do wyszukiwania", "Close and go back to search")} onClick={close} />
          <strong>{tr("Wiedza", "Knowledge")}</strong>
          <IconButton icon="plus" label={tr("Nowa notatka", "New note")} disabled={vaults.length === 0} onClick={() => show("new")} />
        </div>
        {search}{coverage}{answer}{list}
      </aside>
      {/* A new note starts from its top. */}
      <div className="project-body" key={mode === "new" ? "new" : note!.path} role="region" aria-label={tr("Treść", "Text")} tabIndex={0}>
        <Scene><OpenBook /></Scene>
        <article className="screen-body">
          <header className="note-top">
            <p className="lead-kind"><Icon name="projects" /><span title={mode === "new" ? undefined : note!.path}>{mode === "new" ? vault || tr("W którym projekcie ma się znaleźć?", "Which project should it go to?") : folderOf(note!.path)}</span></p>
            <h1 ref={title} tabIndex={-1} className="headline" title={mode === "new" ? undefined : note!.title}>{mode === "new" ? tr("Nowa notatka", "New note") : note!.title}</h1>
            {mode === "read" && (
              <div className="buttons">
                <button type="button" onClick={() => void call("notes.openObsidian", { path: note!.path }).then(() => setError(null), (e) => setError(errorText(e)))}><Icon name="link" />{tr("Otwórz w Obsidianie", "Open in Obsidian")}</button>
                <button type="button" onClick={() => show("edit")}><Icon name="edit" />{tr("Edytuj lub usuń", "Edit or delete")}</button>
              </div>
            )}
            <ErrorLine text={error} />
          </header>
          {mode === "new" && !vault ? (
            <>
              <ul className="note-cards">{vaults.map((v) => <li key={v}><button type="button" onClick={() => setVault(v)}><Icon name="projects" /><span>{v}</span></button></li>)}</ul>
              <div className="buttons"><button type="button" onClick={() => show("read")}>{tr("Anuluj", "Cancel")}</button></div>
            </>
          ) : (
            <section className="page">
              {mode === "new" ? <NoteEditor create path={vault} onSaved={(path) => { changed(); void open(path); }} onClose={() => show("read")} />
                : mode === "edit" ? <NoteEditor path={note!.path} waiting={tr("Wczytuję notatkę…", "Loading the note…")} onSaved={(path) => { changed(); void open(path); }} onClose={() => show("read")} onDeleted={() => { close(); changed(); }} />
                  : note!.text.trim() ? <RichText text={note!.text} /> : <p className="hint">{tr("Ta notatka jest pusta.", "This note is empty.")}</p>}
              {mode === "read" && note!.truncated && <p className="hint">{tr("Dalsza część jest w trybie edycji.", "The rest is available in edit mode.")}</p>}
            </section>
          )}
        </article>
      </div>
    </div>
  );
}

/** The pages of an open book, from the far soft ones to the near ones, lit from above its spine. */
const pages = [
  { at: "translate(1350 150) scale(1.12)", light: 0.4, blur: 10 },
  { at: "translate(1350 196) scale(1.04)", light: 0.5, blur: 6 },
  { at: "translate(1350 246) scale(0.94)", light: 0.7, blur: 3 },
];
function OpenBook() {
  return (
    <>
      <defs>
        <radialGradient id="book-light" cx="1360" cy="60" r="600" gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="currentColor" stopOpacity="0.55" /><stop offset="0.45" stopColor="currentColor" stopOpacity="0.16" /><stop offset="1" stopColor="currentColor" stopOpacity="0" /></radialGradient>
        {pages.map(({ light, blur }, i) => (
          <Fragment key={blur}>
            <linearGradient id={`page-left-${i}`} x1="-330" y1="0" x2="0" y2="0" gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="currentColor" stopOpacity={light / 6} /><stop offset="0.75" stopColor="currentColor" stopOpacity={light} /><stop offset="1" stopColor="currentColor" stopOpacity={light / 5} /></linearGradient>
            <linearGradient id={`page-right-${i}`} x1="0" y1="0" x2="330" y2="0" gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="currentColor" stopOpacity={light / 8} /><stop offset="0.4" stopColor="currentColor" stopOpacity={light} /><stop offset="1" stopColor="currentColor" stopOpacity={light / 3} /></linearGradient>
            <filter id={`page-blur-${i}`} x="-20%" y="-40%" width="140%" height="180%"><feGaussianBlur stdDeviation={blur} /></filter>
          </Fragment>
        ))}
      </defs>
      <rect width="1600" height="480" fill="url(#book-light)" />
      {pages.map(({ at, blur }, i) => (
        <g key={blur} transform={at} filter={`url(#page-blur-${i})`}>
          <path d="M0 0 C-50 -92 -190 -118 -330 -62 L-330 120 C-190 64 -50 90 0 182 Z M0 0 C50 -92 190 -118 330 -62 L330 120 C190 64 50 90 0 182 Z" fill="#0a1230" fillOpacity="0.6" />
          <path d="M0 0 C-50 -92 -190 -118 -330 -62 L-330 120 C-190 64 -50 90 0 182 Z" fill={`url(#page-left-${i})`} />
          <path d="M0 0 C50 -92 190 -118 330 -62 L330 120 C190 64 50 90 0 182 Z" fill={`url(#page-right-${i})`} />
        </g>
      ))}
    </>
  );
}
