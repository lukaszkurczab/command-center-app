import { locale, tr } from "@command-center/contracts";
import type { ClaudeStatus, UsageDay, UsageRow } from "@command-center/contracts";
import { useCallback, useEffect, useState } from "react";
import { call, onRuntimeNotification } from "./api.ts";
import { formatClock, formatCount, formatRemaining, formatTime, limitTypeText, modelText, projectLabel, providerReasonText } from "./texts.ts";
import { ErrorLine, Section, useAction } from "./ui.tsx";

export function useClaudeStatus(visible = true) {
  const [status, setStatus] = useState<ClaudeStatus | null>(null);
  const { busy, error, run } = useAction();
  const refresh = useCallback(() => run(async () => setStatus(await call("claude.refresh", {}))), []);
  useEffect(() => {
    const subscription = onRuntimeNotification({ "claude.statusChanged": setStatus });
    void subscription.then(() => run(async () => setStatus(await call("claude.status", {}))));
    return () => void subscription.then((unsubscribe) => unsubscribe());
  }, []);
  // Asking Claude Code for the limit sends no prompt, so it is safe to repeat while the panel is open.
  useEffect(() => {
    if (!visible) return;
    void refresh();
    const timer = setInterval(() => void refresh(), 120_000);
    return () => clearInterval(timer);
  }, [visible]);
  return { status, busy, error, refresh };
}

/** One line: is Claude Code usable, and is the queue waiting for a reset? */
export function ClaudeStatusLine({ status }: { status: ClaudeStatus | null }) {
  const { busy, error, run } = useAction();
  if (!status) return null;
  const { provider, queue } = status;
  const now = Date.now();
  return (
    <div className="claude-line">
      <p>
        <span className="status" data-tone={provider.status === "connected" ? "good" : provider.status === "unknown" ? undefined : "bad"}>
          {provider.status === "connected" ? tr(`Claude Code połączony (subskrypcja ${provider.subscriptionType ?? "?"})`, `Claude Code connected (${provider.subscriptionType ?? "?"} subscription)`)
            : provider.status === "unknown" ? tr("Claude Code: jeszcze nie sprawdzony", "Claude Code: not checked yet") : tr("Claude Code niedostępny", "Claude Code unavailable")}
        </span>
        {provider.reason && <span className="hint"> {providerReasonText[provider.reason]}</span>}
        {provider.version && <span className="hint">{tr(" Wersja ", " Version ")}{provider.version}.</span>}
      </p>
      {queue.pausedUntil !== null && (
        <p className="pause">
          {tr("Kolejka Claude czeka na reset (", "The Claude queue is waiting for the reset (")}{limitTypeText[queue.limitType ?? ""] ?? "limit"}{tr(") do ", ") until ")}{formatClock(queue.pausedUntil)}{tr(", za ", ", in ")}{formatRemaining(queue.pausedUntil - now)}{tr(". Praca ruszy sama.", ". Work will resume by itself.")}{" "}
          <button type="button" disabled={busy} onClick={() => void run(() => call("claude.resumeQueue", {}))}>{tr("Wznów teraz", "Resume now")}</button>
        </p>
      )}
      <ErrorLine text={error} />
    </div>
  );
}

export type ClaudeStatusHandle = ReturnType<typeof useClaudeStatus>;

/** A thin bar; red from 80 percent. */
export function Meter({ percent }: { percent: number }) {
  return (
    <span className="meter" role="img" aria-label={tr(`${Math.round(percent)} procent`, `${Math.round(percent)} percent`)}>
      <span style={{ width: `${Math.min(100, percent)}%` }} data-high={percent >= 80 ? "yes" : undefined} />
    </span>
  );
}

/** The limit in the top bar, so it is in sight on every screen. Details stay in the panel's limit card. */
export function TopMeters({ status }: { status: ClaudeStatus | null }) {
  if (!status) return null;
  const { official, queue } = status;
  return (
    <div className="top-meters" role="group" aria-label={tr("Limit Claude", "Claude limit")}>
      {official ? (["fiveHour", "sevenDay"] as const).map((key) => {
        const window = official[key];
        return (
          <span key={key} className="meter-inline" title={window?.resetsAt ? tr(`reset ${formatTime(window.resetsAt)}`, `resets ${formatTime(window.resetsAt)}`) : undefined}>
            <span className="dim">{key === "fiveHour" ? "5 h" : tr("Tydz.", "Week")}</span>
            {window ? <><Meter percent={window.percent} /><strong>{formatCount(window.percent)}%</strong></> : <span className="dim">{tr("brak danych", "no data")}</span>}
          </span>
        );
      }) : <span className="dim">{tr("limit: brak odczytu", "limit: not available")}</span>}
      {official?.freshness.state === "stale" && <span className="pause" title={official.freshness.error ?? undefined}>{tr("stan z ", "as of ")}{formatClock(official.freshness.fetchedAt)}</span>}
      {queue.pausedUntil !== null && <span className="pause">{tr("kolejka czeka do ", "queue waiting until ")}{formatClock(queue.pausedUntil)}</span>}
    </div>
  );
}

/** The limit panel (blueprint 16, stage 5): the official percent when Claude Code reports it, and our own counter. */
export function LimitPanel({ status, refresh, busy, error }: { status: ClaudeStatus | null; refresh: () => void; busy: boolean; error: string | null }) {
  return (
    <Section
      title={tr("Limit Claude", "Claude limit")}
      hint={tr("Limity subskrypcji są wspólne dla Claude w terminalu, na claude.ai i tutaj.", "Subscription limits are shared by Claude in the terminal, on claude.ai and here.")}
      action={<button type="button" disabled={busy} onClick={refresh}>{tr("Odśwież", "Refresh")}</button>}
    >
      <ErrorLine text={error} />
      {status && (
        <>
          {status.official ? (
            <div className="limits">
              {(["fiveHour", "sevenDay"] as const).map((key) => {
                const window = status.official![key];
                return (
                  <div key={key}>
                    <span>{key === "fiveHour" ? tr("Okno 5-godzinne", "5-hour window") : tr("Tydzień", "Week")}</span>
                    {window ? <><Meter percent={window.percent} /><strong>{formatCount(window.percent)}%</strong><small>{window.resetsAt ? tr(`reset ${formatTime(window.resetsAt)}`, `resets ${formatTime(window.resetsAt)}`) : tr("bez czasu resetu", "no reset time")}</small></> : <small>{tr("brak danych", "no data")}</small>}
                  </div>
                );
              })}
              {status.official.freshness.state === "stale" && <p className="status wide" data-tone="wait">{tr("Brak świeżych danych, ostatni odczyt ", "No fresh data, last reading ")}{formatTime(status.official.freshness.fetchedAt)}.{status.official.freshness.error && ` ${status.official.freshness.error}.`}</p>}
              <p className="hint wide">{tr("Źródło: Claude Code, odczyt eksperymentalny (może zniknąć), z ", "Source: Claude Code, an experimental reading (it may disappear), from ")}{formatClock(status.official.freshness.fetchedAt)}.</p>
            </div>
          ) : (
            <p className="hint">{tr("Claude Code nie podał jeszcze procentu limitu. Panel działa też bez niego: pokazuję własny licznik poniżej.", "Claude Code has not reported a limit percentage yet. The panel works without it: the app's own count is below.")}</p>
          )}
          <dl className="figures">
            {(["fiveHour", "sevenDay"] as const).map((key) => {
              const own = status.own[key];
              return (
                <div key={key}>
                  <dt>{key === "fiveHour" ? tr("Moje zużycie, 5 godzin", "My usage, 5 hours") : tr("Moje zużycie, 7 dni", "My usage, 7 days")}</dt>
                  <dd>{formatCount(own.inputTokens + own.outputTokens)}{tr(" tokenów", " tokens")}<small>{tr("nasz licznik z raportów Claude Code, tury: ", "our count from Claude Code reports, turns: ")}{formatCount(own.turns)}{tr(". Nie obejmuje pracy poza tą aplikacją", ". Does not include work outside this app")}</small></dd>
                </div>
              );
            })}
          </dl>
          <UsageByDay turns={status.own.sevenDay.turns} />
          <UsageByProject turns={status.own.sevenDay.turns} />
        </>
      )}
    </Section>
  );
}

/** The last seven days of this app's tokens as columns, today last. */
function UsageByDay({ turns }: { turns: number }) {
  const [days, setDays] = useState<UsageDay[]>([]);
  useEffect(() => void call("usage.daily", {}).then(setDays, () => setDays([])), [turns]);
  if (days.length === 0) return null;
  const today = new Date();
  // "sv" writes a date as YYYY-MM-DD in local time, which is how the runtime names its days.
  const week = Array.from({ length: 7 }, (_, i) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6 + i))
    .map((date) => ({ name: date.toLocaleDateString(locale(), { weekday: "short" }), tokens: days.find((d) => d.day === date.toLocaleDateString("sv"))?.tokens ?? 0 }));
  const most = Math.max(1, ...week.map((d) => d.tokens));
  return (
    <div className="days" role="img" aria-label={tr(`Tokeny dzień po dniu: ${week.map((d) => `${d.name} ${formatCount(d.tokens)}`).join(", ")}`, `Tokens day by day: ${week.map((d) => `${d.name} ${formatCount(d.tokens)}`).join(", ")}`)}>
      {week.map((d, i) => (
        <div key={i} aria-current={i === 6 ? "date" : undefined} title={tr(`${formatCount(d.tokens)} tokenów`, `${formatCount(d.tokens)} tokens`)}>
          {/* Square root: one very large day would press the others flat; the exact count is in the tooltip. */}
          <i style={{ height: `${Math.round(48 * Math.sqrt(d.tokens / most))}px` }} />{d.name}
        </div>
      ))}
    </div>
  );
}

/** Where the last seven days of this app's turns went. */
function UsageByProject({ turns }: { turns: number }) {
  const [rows, setRows] = useState<UsageRow[]>([]);
  useEffect(() => void call("usage.summary", {}).then(setRows, () => setRows([])), [turns]);
  if (rows.length === 0) return null;
  const total = Math.max(1, rows.reduce((n, r) => n + r.inputTokens + r.outputTokens, 0));
  return (
    <table className="tbl" aria-label={tr("Zużycie według projektu, 7 dni", "Usage by project, 7 days")}>
      <thead><tr><th>{tr("Projekt, 7 dni", "Project, 7 days")}</th><th className="num">{tr("Tury", "Turns")}</th><th className="num">{tr("Tokeny", "Tokens")}</th></tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={`${r.project}/${r.model}`}>
            <td className="title"><div className="name">{projectLabel(r.project)}</div><div className="sub">{modelText[r.model].name}</div><span className="meter" role="img" aria-label={tr(`${Math.round(((r.inputTokens + r.outputTokens) / total) * 100)} procent tokenów`, `${Math.round(((r.inputTokens + r.outputTokens) / total) * 100)} percent of tokens`)}><span style={{ width: `${((r.inputTokens + r.outputTokens) / total) * 100}%` }} /></span></td>
            <td className="num">{formatCount(r.turns)}</td>
            <td className="num">{formatCount(r.inputTokens + r.outputTokens)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
