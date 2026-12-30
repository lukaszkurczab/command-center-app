import { tr } from "@command-center/contracts";
import type { ClaudeSessionDetail, ClaudeSessionRef } from "@command-center/contracts";
import { Fragment, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { call } from "./api.ts";
import { whenText } from "./automation-lead.ts";
import { RichText } from "./Diagram.tsx";
import { Icon } from "./Icons.tsx";
import { useNow } from "./metrics.ts";
import { byDay, matching, messageKeys, nameOf, placeOf, stillOpen } from "./session-list.ts";
import { errorText, formatClock } from "./texts.ts";
import { ErrorLine, Scene, Screen } from "./ui.tsx";

const refreshMs = 15_000;

/** Claude sessions started outside this app: the newest one is open, and stays open while the list changes beside it. */
export function SessionsView({ visible }: { visible: boolean }) {
  const now = useNow();
  const [list, setList] = useState<ClaudeSessionRef[]>();
  const [session, setSession] = useState<ClaudeSessionRef | null>(null);
  const [filter, setFilter] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [turn, setTurn] = useState(0);
  const chosen = useRef(false);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!visible) return;
    let current = true;
    // Coming back to the screen shows the newest session again, unless the owner chose one.
    let entering = !chosen.current;
    const load = () => void call("sessions.list", {}).then((value) => {
      if (!current) return;
      const fresh = entering && !chosen.current;
      entering = false;
      setList(value); setError(null);
      setSession((open) => stillOpen(fresh && value.length > 0 ? null : open, value));
    }, (e) => { if (current) setError(errorText(e)); });
    load();
    const timer = setInterval(load, refreshMs);
    return () => { current = false; clearInterval(timer); };
  }, [visible, turn]);
  // "Spróbuj ponownie" is gone with the failure; then the keyboard goes on from the session.
  useEffect(() => { if (visible && turn > 0 && session && document.activeElement === document.body) title.current?.focus(); }, [session?.id]);
  const retry = <button type="button" onClick={() => setTurn((n) => n + 1)}>{tr("Spróbuj ponownie", "Try again")}</button>;

  if (!session) {
    return (
      <Screen mood="calm" scene={<Clouds />}>
        <header className="screen-head"><h1>{tr("Sesje", "Sessions")}</h1></header>
        <div className="hero">
          <div className="lead">
            <p className="headline" role="status">{error ? tr("Nie udało się odczytać sesji", "The sessions could not be read") : list ? tr("Od 14 dni nie było żadnej sesji", "No sessions in the last 14 days") : tr("Czytam sesje…", "Loading sessions…")}</p>
            <ErrorLine text={error} />
            {error ? <div className="buttons">{retry}</div> : list && <p>{tr("Pokażą się tu sesje Claude uruchomione poza Command Center.", "Claude sessions started outside Command Center will show up here.")}</p>}
          </div>
        </div>
      </Screen>
    );
  }
  const shown = matching(list ?? [], filter);
  return (
    <div className="proj-screen screen sessions" data-mood="calm">
      <aside className="proj-nav" aria-label={tr("Sesje Claude", "Claude sessions")}>
        <div className="find">
          <Icon name="search" />
          <input type="search" aria-label={tr("Szukaj sesji", "Search sessions")} placeholder={tr("Tytuł albo folder", "Title or folder")} value={filter} onChange={(event) => setFilter(event.target.value)} />
        </div>
        <ErrorLine text={error && tr(`Lista może być nieaktualna. ${error}`, `The list may be out of date. ${error}`)} />
        {error && retry}
        <div className="cards-head"><small role="status">{!filter.trim() ? tr("Ostatnie 14 dni", "Last 14 days") : shown.length > 0 ? tr(`Pasuje: ${shown.length}`, `Matching: ${shown.length}`) : tr("Nic nie pasuje.", "Nothing matches.")}</small></div>
        {byDay(shown, now).map(({ day, sessions }) => (
          <div key={day}>
            <h2>{day}</h2>
            <ul className="note-cards">
              {sessions.map((s) => (
                <li key={s.id}>
                  <button type="button" title={[nameOf(s), s.cwd].filter(Boolean).join("\n")} aria-current={s.id === session.id ? "true" : undefined} onClick={() => { chosen.current = true; setSession(s); }}>
                    <time>{formatClock(s.changedAt)}</time><span>{nameOf(s)}</span>{s.cwd && <small>{placeOf(s.cwd).folder}</small>}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </aside>
      <div className="project-body">
        <Scene><Clouds /></Scene>
        <SessionPage key={session.id} session={session} visible={visible} now={now} title={title} />
      </div>
    </div>
  );
}

function SessionPage({ session, visible, now, title }: { session: ClaudeSessionRef; visible: boolean; now: number; title: RefObject<HTMLHeadingElement | null> }) {
  const [detail, setDetail] = useState<ClaudeSessionDetail | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    if (!visible) return;
    let current = true;
    void call("sessions.read", { id: session.id }).then((d) => { if (current) { setDetail(d); setFailure(null); } }, (e) => { if (current) setFailure(errorText(e)); });
    return () => { current = false; };
  }, [visible, session.changedAt, turn]);
  const place = session.cwd ? placeOf(session.cwd) : null;
  return (
    <article className="screen-body">
      <header className="note-top">
        <p className="lead-kind">
          {place && <><Icon name="projects" /><span className="place" title={session.cwd!}><span>{place.parent}</span><b>{place.folder}</b></span></>}
          <Icon name="automations" /><time dateTime={new Date(session.changedAt).toISOString()}>{tr("ostatnia zmiana ", "last change ")}{whenText(new Date(session.changedAt).toISOString(), now)}</time>
        </p>
        <h1 ref={title} tabIndex={-1} className="headline" title={nameOf(session)}>{nameOf(session)}</h1>
        <ErrorLine text={failure && (detail ? tr(`Rozmowa może być nieaktualna. ${failure}`, `The conversation may be out of date. ${failure}`) : tr(`Nie udało się odczytać rozmowy. ${failure}`, `The conversation could not be read. ${failure}`))} />
        {failure && <div className="buttons"><button type="button" onClick={() => { setTurn((n) => n + 1); title.current?.focus(); }}>{tr("Spróbuj ponownie", "Try again")}</button></div>}
      </header>
      {detail ? <Talk detail={detail} /> : !failure && <section className="page"><p className="hint" role="status">{tr("Czytam rozmowę…", "Loading the conversation…")}</p></section>}
    </article>
  );
}

/** The end of the conversation. It opens on the last message; after that the message being read keeps its place, whatever comes, drops off or grows around it. */
function Talk({ detail: { messages, earlier } }: { detail: ClaudeSessionDetail }) {
  const page = useRef<HTMLElement>(null);
  const held = useRef<{ message: Element; top: number } | null>(null);
  const [away, setAway] = useState(false);
  const offset = (message: Element) => message.getBoundingClientRect().top - page.current!.getBoundingClientRect().top;
  /** How far the page still is from the last message: its start, or the end of the page when that comes first. */
  const left = () => {
    const box = page.current!;
    const last = box.querySelector(".transcript")?.lastElementChild;
    return last ? Math.min(offset(last) - 24, box.scrollHeight - box.clientHeight - box.scrollTop) : 0;
  };
  const note = () => {
    const box = page.current!;
    if (box.clientHeight === 0) return;
    const message = [...box.querySelectorAll(".transcript > li")].find((li) => offset(li) + li.clientHeight > 0);
    held.current = message ? { message, top: offset(message) } : null;
    setAway(left() > 8);
  };
  const settle = () => {
    const box = page.current!;
    if (box.clientHeight === 0) return;
    if (!held.current) box.scrollTop += left();
    else if (held.current.message.isConnected) box.scrollTop += offset(held.current.message) - held.current.top;
    note();
  };
  useLayoutEffect(settle, [messages]);
  // Diagrams are drawn later and a window changes its width: both move the text without a new answer.
  useEffect(() => {
    const watch = new ResizeObserver(settle);
    watch.observe(page.current!);
    for (const child of page.current!.children) watch.observe(child);
    return () => watch.disconnect();
  }, []);
  const keys = messageKeys(messages);
  return (
    <div className="talk">
      <section ref={page} className="page" aria-label={tr("Rozmowa", "Conversation")} tabIndex={0} onScroll={note}>
        {messages.length === 0 && <p className="hint">{tr("W końcówce tej sesji nie ma wiadomości do pokazania.", "The end of this session has no messages to show.")}</p>}
        {earlier && <p className="hint">{tr("Widać tylko końcówkę rozmowy, bez użytych narzędzi.", "Only the end of the conversation is shown, without the tools used.")}</p>}
        <ol className="transcript">
          {messages.map((m, i) => m.role === "user"
            ? <li key={keys[i]} className="say mine"><p className="prose">{m.text}</p></li>
            : <li key={keys[i]} className="say"><RichText text={m.text} /></li>)}
        </ol>
      </section>
      {away && <button type="button" className="to-last" onClick={() => { page.current!.scrollTop += left(); page.current!.focus({ preventScroll: true }); }}>{tr("Ostatnia wiadomość", "Latest message")}</button>}
    </div>
  );
}

/** Long banks of cloud drifting off, from the far soft ones to the near ones, lit from above. */
const bank = "M-460 70 C-450 26 -390 14 -340 24 C-318 -28 -236 -44 -186 -12 C-150 -84 -30 -98 22 -40 C70 -72 158 -58 184 -4 C238 -26 316 -10 330 32 C390 22 452 34 466 70 C330 116 -320 118 -460 70 Z";
const banks = [
  { at: "translate(1240 96) scale(0.8 0.72)", light: 0.42, blur: 10 },
  { at: "translate(1470 176) scale(0.92 0.86)", light: 0.55, blur: 7 },
  { at: "translate(1270 262) scale(0.98 0.8)", light: 0.72, blur: 4 },
];
function Clouds() {
  return (
    <>
      <defs>
        <radialGradient id="cloud-light" cx="1440" cy="20" r="620" gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="currentColor" stopOpacity="0.55" /><stop offset="0.45" stopColor="currentColor" stopOpacity="0.16" /><stop offset="1" stopColor="currentColor" stopOpacity="0" /></radialGradient>
        {banks.map(({ light, blur }, i) => (
          <Fragment key={blur}>
            <linearGradient id={`cloud-${i}`} x1="60" y1="-90" x2="10" y2="96" gradientUnits="userSpaceOnUse"><stop offset="0" stopColor="currentColor" stopOpacity={light} /><stop offset="0.5" stopColor="currentColor" stopOpacity={light / 3} /><stop offset="1" stopColor="currentColor" stopOpacity="0" /></linearGradient>
            <filter id={`cloud-blur-${i}`} x="-20%" y="-40%" width="140%" height="180%"><feGaussianBlur stdDeviation={blur} /></filter>
          </Fragment>
        ))}
      </defs>
      <rect width="1600" height="480" fill="url(#cloud-light)" />
      {banks.map(({ at, blur }, i) => (
        <g key={blur} transform={at} filter={`url(#cloud-blur-${i})`}>
          <path d={bank} fill="#0a1230" fillOpacity="0.6" />
          <path d={bank} fill={`url(#cloud-${i})`} />
        </g>
      ))}
    </>
  );
}
