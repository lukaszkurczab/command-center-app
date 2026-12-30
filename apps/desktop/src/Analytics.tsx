import { locale, type AnalyticsDays, type AnalyticsReport, type AnalyticsSource, type AppActivity, analyticsSecret, tr } from "@command-center/contracts";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { ApiError, call, clearSecret, storeSecret } from "./api.ts";
import { Icon } from "./Icons.tsx";
import { errorText, formatCompact, formatCount } from "./texts.ts";
import { ConfirmButton, ErrorLine, IconButton } from "./ui.tsx";

const periods: AnalyticsDays[] = [7, 28, 90];
const series = { visits: tr("Wizyty", "Visits"), views: tr("Wyświetlenia", "Page views"), demoAnswers: tr("Odpowiedzi w demo", "Answers in the demo") } as const;
const appSeries = {
  activeDevices: tr("Aktywne urządzenia", "Active devices"), sessionsStarted: tr("Sesje rozpoczęte", "Sessions started"), sessionsCompleted: tr("Sesje ukończone", "Sessions completed"),
  firstSessions: tr("Pierwsze ukończone sesje", "First completed sessions"), returns: tr("Powroty po 7 dniach", "Returns after 7 days"), premiumOpens: tr("Otwarcia Premium", "Premium opened"),
} as const;
/** The counter names its channels in English. An unknown one is shown as it came. */
const channelNames: Record<string, string> = {
  Direct: tr("Wejścia bezpośrednie", "Direct visits"), "Organic Search": tr("Wyszukiwarka", "Search engines"), "Organic Social": tr("Media społecznościowe", "Social media"), Referral: tr("Linki z innych stron", "Links from other sites"), Email: "E-mail",
};
/** The report counts days in UTC, and its last one is still going on. */
const dayName = (date: string, weekday = false) => (date === new Date().toISOString().slice(0, 10) ? tr("dziś", "today") : new Date(`${date}T12:00:00`).toLocaleDateString(locale(), { day: "numeric", month: "short", ...(weekday ? { weekday: "short" } : {}) }));

const originPattern = /^https:\/\/[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/;

/** One project's visits, from its own counter, as pictures. Page and channel names are text from outside, shown as text. */
export function Analytics({ project, visible }: { project: string; visible: boolean }) {
  const [source, setSource] = useState<AnalyticsSource | null | undefined>(undefined);
  /** Google refused the stored key, so the owner picks the key file again. */
  const [locked, setLocked] = useState(false);
  const [days, setDays] = useState<AnalyticsDays>(28);
  const [report, setReport] = useState<AnalyticsReport | null>(null);
  const [pending, setPending] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  /** What the report on screen was read for, so that coming back to the tab does not ask the server again. */
  const shown = useRef("");
  const busy = pending > 0;

  const run = async (action: () => Promise<unknown>) => {
    setPending((n) => n + 1);
    setError(null);
    try {
      await action();
    } catch (e) {
      if (e instanceof ApiError && e.reason === "analytics_key") setLocked(true);
      setError(errorText(e));
    } finally {
      setPending((n) => n - 1);
    }
  };

  useEffect(() => void call("settings.get", {}).then((s) => setSource(s.analytics[project] ?? null), (e: unknown) => { setSource(null); setError(errorText(e)); }), [project]);
  useEffect(() => {
    const wanted = `${source?.origin}:${days}:${tick}`;
    if (!visible || !source || locked || shown.current === wanted) return;
    let stale = false;
    void run(async () => {
      const next = await call("analytics.report", { project, days });
      if (stale) return;
      shown.current = wanted;
      setReport(next);
    });
    return () => void (stale = true);
  }, [visible, source, locked, days, tick]);

  if (source === undefined) return null;
  if (!source || locked) {
    return (
      <div className="analytics" hidden={!visible}>
        <Setup project={project} source={source} busy={busy} error={error} run={run} onConnected={(next) => { setLocked(false); setSource(next); }} />
      </div>
    );
  }
  return (
    <div className="analytics" hidden={!visible}>
      <div className="mail-bar">
        <div className="switch" role="radiogroup" aria-label={tr("Okres", "Period")}>
          {periods.map((n) => <button key={n} type="button" role="radio" aria-checked={days === n} onClick={() => setDays(n)}>{n}{tr(" dni", " days")}</button>)}
        </div>
        <div className="buttons">
          <small className="hint" title={tr(`Konto odczytu: ${source.account}`, `Reading account: ${source.account}`)}>{source.origin.slice(8)}</small>
          <IconButton icon="refresh" label={tr("Odśwież analitykę", "Refresh analytics")} disabled={busy} onClick={() => setTick((n) => n + 1)} />
          <ConfirmButton icon="plugin" label={tr("Odłącz analitykę", "Disconnect analytics")} confirm={tr("Odłączyć analitykę?", "Disconnect analytics?")} disabled={busy} onConfirm={() => void run(async () => {
            await call("analytics.disconnect", { project });
            await clearSecret(analyticsSecret(source.origin));
            shown.current = "";
            setReport(null); setSource(null);
          })} />
        </div>
      </div>
      <ErrorLine text={error} />
      {report === null ? busy && <p className="hint">{tr("Czytam analitykę…", "Loading analytics…")}</p> : <Report report={report} days={days} busy={busy} />}
    </div>
  );
}

function Report({ report, days, busy }: { report: AnalyticsReport; days: AnalyticsDays; busy: boolean }) {
  return (
    <div className="analytics-body" aria-busy={busy}>
      {report.app && <h2>{tr("Strona", "Website")}</h2>}
      <Overview series={series} report={report} days={days} />
      <div className="analytics-cards">
        <Ranked title={tr("Skąd przychodzą", "Where they come from")} unit={tr("wizyty", "visits")} rows={report.channels.map((row) => ({ ...row, name: channelNames[row.name] ?? row.name }))} />
        <Ranked title={tr("Co oglądają", "What they view")} unit={tr("wyświetlenia", "page views")} rows={report.pages} />
      </div>
      {report.app && <>
        <h2>{tr("Aplikacja", "App")}</h2>
        <p className="hint">{tr("Tylko telefony osób, które zgodziły się na statystyki. Aktywne urządzenia to suma dni: telefon używany przez trzy dni liczy się trzy razy.", "Only the phones of people who agreed to statistics. Active devices are a sum of days: a phone used on three days counts three times.")}</p>
        <Overview series={appSeries} report={report.app} days={days} />
        <div className="analytics-cards">
          <Ranked title={tr("Sesje według ścieżki", "Sessions by path")} unit={tr("ukończone z rozpoczętych", "completed of started")} rows={sessionsBy(report.app.sessions, "trackId")} />
          <Ranked title={tr("Sesje według trybu", "Sessions by mode")} unit={tr("ukończone z rozpoczętych", "completed of started")} rows={sessionsBy(report.app.sessions, "modeId")} />
        </div>
      </>}
    </div>
  );
}

/** Started sessions by track or by mode, most first. */
function sessionsBy(sessions: AppActivity["sessions"], key: "trackId" | "modeId"): RankedRow[] {
  const totals = new Map<string, { started: number; completed: number }>();
  for (const session of sessions) {
    const total = totals.get(session[key]) ?? { started: 0, completed: 0 };
    totals.set(session[key], { started: total.started + session.started, completed: total.completed + session.completed });
  }
  return [...totals].sort(([, a], [, b]) => b.started - a.started)
    .map(([id, { started, completed }]) => ({ name: id.replaceAll("-", " "), value: started, text: tr(`${formatCompact(completed)} z ${formatCompact(started)}`, `${formatCompact(completed)} of ${formatCompact(started)}`) }));
}

/** A counter that does not keep a number leaves it out, which is not the same as zero. */
type Counted<K extends string> = { [key in K]?: number | undefined };

/** A tile for every number with its change; the chosen one is drawn day by day. */
function Overview<K extends string>({ series, report, days }: { series: Readonly<Record<K, string>>; report: { now: Counted<NoInfer<K>>; before: Counted<NoInfer<K>>; days: (Counted<NoInfer<K>> & { date: string })[] }; days: AnalyticsDays }) {
  const { now, before } = report;
  const keys = (Object.keys(series) as K[]).filter((key) => now[key] !== undefined);
  const [shown, setShown] = useState(keys[0]!);
  return (
    <>
      {/* The number chosen here is the one the picture below draws. */}
      <div className="tiles" role="radiogroup" aria-label={tr("Co pokazuje wykres", "What the chart shows")}>
        {keys.map((key) => (
          <button key={key} type="button" role="radio" aria-checked={shown === key} title={formatCount(now[key] ?? 0)} onClick={() => setShown(key)}>
            <span>{series[key]}</span><strong>{formatCompact(now[key] ?? 0)}</strong><Change now={now[key] ?? 0} before={before[key] ?? 0} days={days} />
          </button>
        ))}
      </div>
      <section className="lift">
        <header><h2>{series[shown]}{tr(" dzień po dniu", " day by day")}</h2></header>
        <Trend days={report.days.map((day) => ({ date: day.date, value: day[shown] ?? 0 }))} label={series[shown]} />
      </section>
    </>
  );
}

/** The change against the days before, as an arrow and a share. Never colour alone. */
function Change({ now, before, days }: { now: number; before: number; days: number }) {
  if (before === 0) return <small>{now === 0 ? tr("bez zmian", "no change") : tr("wcześniej zero", "zero before")}</small>;
  const share = Math.round(((now - before) / before) * 100);
  if (share === 0) return <small>{tr("bez zmian", "no change")}</small>;
  return <small data-tone={share > 0 ? "good" : "bad"} title={tr(`Wobec poprzednich ${days} dni`, `Compared with the previous ${days} days`)}>{share > 0 ? "▲" : "▼"} {Math.abs(share)}%</small>;
}

/** One line over the chosen days. The marks stretch with the card; the numbers around them are ordinary text, so they do not. */
function Trend({ days, label }: { days: { date: string; value: number }[]; label: string }) {
  const [at, setAt] = useState<number | null>(null);
  if (days.length === 0) return <p className="hint">{tr("Brak danych w tym okresie.", "No data for this period.")}</p>;
  const values = days.map((day) => day.value);
  const peak = Math.max(...values, 2);
  const unit = 10 ** Math.floor(Math.log10(peak));
  /** An even multiple, so that the middle line is a whole number too. */
  const top = Math.ceil(peak / (2 * unit)) * 2 * unit;
  const x = (index: number) => (days.length === 1 ? 50 : (index / (days.length - 1)) * 100);
  const y = (value: number) => 100 - (value / top) * 100;
  const line = values.map((value, index) => `${index ? "L" : "M"}${x(index).toFixed(2)} ${y(value).toFixed(2)}`).join(" ");
  const point = at === null ? null : days[Math.min(at, days.length - 1)]!;
  const total = values.reduce((sum, value) => sum + value, 0);
  return (
    <div className="trend">
      <output className="hint">{point ? `${dayName(point.date, true)} · ${formatCount(point.value)}` : tr(`najwięcej jednego dnia: ${formatCount(Math.max(...values))}`, `most in one day: ${formatCount(Math.max(...values))}`)}</output>
      <div className="trend-scale" aria-hidden="true">{[top, top / 2, 0].map((value) => <span key={value}>{formatCompact(value)}</span>)}</div>
      <div
        className="trend-plot"
        onMouseMove={(event) => { const box = event.currentTarget.getBoundingClientRect(); setAt(Math.max(0, Math.min(days.length - 1, Math.round(((event.clientX - box.left) / box.width) * (days.length - 1))))); }}
        onMouseLeave={() => setAt(null)}
      >
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label={tr(`${label} dzień po dniu, ${days.length} dni, razem ${formatCount(total)}, najwięcej ${formatCount(Math.max(...values))}`, `${label} day by day, ${days.length} days, ${formatCount(total)} in total, ${formatCount(Math.max(...values))} at most`)}>
          <path className="grid" d="M0 0H100M0 50H100M0 100H100" />
          <path className="area" d={`${line} L${x(days.length - 1)} 100 L${x(0)} 100 Z`} />
          <path className="line" d={line} />
        </svg>
        {point && <><i className="cross" style={{ left: `${x(at!)}%` }} /><i className="point" style={{ left: `${x(at!)}%`, top: `${y(point.value)}%` }} /></>}
      </div>
      <div className="trend-days" aria-hidden="true"><span>{dayName(days[0]!.date)}</span>{days.length > 2 && <span>{dayName(days[Math.floor(days.length / 2)]!.date)}</span>}<span>{dayName(days.at(-1)!.date)}</span></div>
    </div>
  );
}

type RankedRow = AnalyticsReport["channels"][number] & { text?: string };

function Ranked({ title, unit, rows }: { title: string; unit: string; rows: RankedRow[] }) {
  const most = Math.max(...rows.map((row) => row.value), 1);
  return (
    <section>
      <header><h2>{title}</h2><small className="hint">{unit}</small></header>
      {rows.length === 0 ? <p className="hint">{tr("Brak danych w tym okresie.", "No data for this period.")}</p> : (
        <ul className="ranked">
          {rows.map((row) => (
            <li key={row.name} title={`${row.name}: ${row.text ?? formatCount(row.value)}`}>
              <span className="name">{row.name || tr("(bez nazwy)", "(no name)")}</span>
              <span className="track"><i style={{ width: `${(row.value / most) * 100}%` }} /></span>
              <strong>{row.text ?? formatCompact(row.value)}</strong>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Setup({ project, source, busy, error, run, onConnected }: { project: string; source: AnalyticsSource | null; busy: boolean; error: string | null; run: (action: () => Promise<unknown>) => Promise<void>; onConnected: (source: AnalyticsSource) => void }) {
  const [text, setText] = useState(source?.origin ?? "");
  /** The key file as it was picked. It stays here only until it is stored in the Keychain. */
  const [key, setKey] = useState<{ text: string; account: string } | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const chooser = useRef<HTMLInputElement>(null);
  const origin = text.trim();
  const valid = origin.length <= 200 && originPattern.test(origin);
  const pick = async (file: File | undefined) => {
    setKey(null);
    setFileError(null);
    setFileName(file?.name ?? null);
    if (!file) return;
    try {
      if (file.size > 8000) throw new Error("too large");
      const text = await file.text();
      const parsed = JSON.parse(text) as { client_email?: unknown; private_key?: unknown };
      if (typeof parsed.client_email !== "string" || typeof parsed.private_key !== "string") throw new Error("not a key");
      setKey({ text, account: parsed.client_email });
    } catch {
      setFileError(tr("To nie jest plik klucza konta usługi Google (.json).", "This is not a Google service account key file (.json)."));
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!key) return;
    void run(async () => {
      await storeSecret(analyticsSecret(origin), key.text);
      try {
        await call("analytics.connect", { project, origin });
      } catch (e) {
        if (source?.origin !== origin) await clearSecret(analyticsSecret(origin)); // nothing was connected under this name, so nothing stays behind
        throw e;
      }
      if (source && source.origin !== origin) await clearSecret(analyticsSecret(source.origin));
      onConnected({ origin, account: key.account });
    });
  };
  return (
    <form className="stack analytics-setup" onSubmit={submit}>
      <h2><Icon name="chart" /> {source ? tr(`Nowy klucz do analityki ${project}`, `New key for analytics of ${project}`) : tr(`Podłącz analitykę ${project}`, `Connect analytics for ${project}`)}</h2>
      <label>{tr("Adres serwera ", "Address of the server for ")}{project}<input autoFocus={!source} value={text} placeholder="https://api.example.com" inputMode="url" autoComplete="off" spellCheck={false} onChange={(event) => setText(event.target.value)} /></label>
      {origin !== "" && !valid && <p className="hint">{tr("Potrzebny jest sam adres serwera zaczynający się od „https://”, małymi literami, bez ścieżki po nazwie.", "Only the server address is needed: starting with “https://”, in lower case, with no path after the name.")}</p>}
      {/* The system's own file field speaks the system's language, so it stays hidden behind a button of ours. */}
      <div className="file-pick">
        <span id="analytics-key">{tr("Plik klucza (.json)", "Key file (.json)")}</span>
        <input ref={chooser} type="file" hidden accept="application/json,.json" onChange={(event) => void pick(event.target.files?.[0])} />
        <button type="button" aria-describedby="analytics-key" onClick={() => chooser.current?.click()}>{fileName ? tr("Zmień plik", "Change file") : tr("Wybierz plik", "Choose file")}</button>
        <small className="hint">{fileName ?? tr("Nie wybrano pliku", "No file chosen")}</small>
      </div>
      <ErrorLine text={fileError} />
      {key && <p className="hint">{tr("Konto z tego klucza: ", "Account from this key: ")}<strong>{key.account}</strong>{tr(". Serwer ", ". The server of ")}{project}{tr(" musi mieć je na liście kont, które mogą czytać analitykę.", " must have it on the list of accounts that can read analytics.")}</p>}
      <details>
        <summary>{tr("Co jest potrzebne", "What is needed")}</summary>
        <ol className="hint">
          <li>{tr("Działający serwer ", "A running server of ")}{project}{tr(" z włączonym licznikiem wizyt. Bez niego połączenie się nie uda.", " with the visit counter turned on. Without it the connection will fail.")}</li>
          <li>{tr("Plik klucza. Google Cloud Console: Konta usługi → konto do odczytu → Klucze → Dodaj klucz → JSON. Plik zapisze się na dysku. Służy tylko do logowania na serwer ", "A key file. Google Cloud Console: Service accounts → the reading account → Keys → Add key → JSON. The file is saved on your disk. It is used only to sign in to the server of ")}{project}{tr(", nie do Google Analytics.", ", not to Google Analytics.")}</li>
          <li>{tr("Zgoda na odczyt: to samo konto na liście w ustawieniach serwera ", "Permission to read: the same account on the list in the settings of the server of ")}{project}.</li>
        </ol>
      </details>
      <p className="hint">{tr("Licznik pokazuje wizyty i wyświetlenia. Nie rozpoznaje osób, więc nie poda liczby użytkowników ani czasu wizyty.", "The counter shows visits and page views. It does not recognise people, so it does not give the number of users or the time of a visit.")}</p>
      <p className="hint">{tr("Klucz trafia tylko do Pęku kluczy macOS i służy wyłącznie do odczytu. Po podłączeniu możesz usunąć plik z dysku.", "The key goes only to the macOS Keychain and is used only for reading. After connecting you can delete the file from your disk.")}</p>
      <ErrorLine text={error} />
      <div className="buttons">
        <button type="submit" className="primary" disabled={busy || !valid || key === null}>{busy ? tr("Łączę…", "Connecting…") : tr("Połącz", "Connect")}</button>
      </div>
    </form>
  );
}
