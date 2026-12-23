import type { ClaudeStatus, UsageRow } from "@command-center/contracts";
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
          {provider.status === "connected" ? `Claude Code połączony (subskrypcja ${provider.subscriptionType ?? "?"})`
            : provider.status === "unknown" ? "Claude Code: jeszcze nie sprawdzony" : "Claude Code niedostępny"}
        </span>
        {provider.reason && <span className="hint"> {providerReasonText[provider.reason]}</span>}
        {provider.version && <span className="hint"> Wersja {provider.version}.</span>}
      </p>
      {queue.pausedUntil !== null && (
        <p className="pause">
          Kolejka Claude czeka na reset ({limitTypeText[queue.limitType ?? ""] ?? "limit"}) do {formatClock(queue.pausedUntil)}, za {formatRemaining(queue.pausedUntil - now)}.
          Praca ruszy sama.{" "}
          <button type="button" disabled={busy} onClick={() => void run(() => call("claude.resumeQueue", {}))}>Wznów teraz</button>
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
    <span className="meter" role="img" aria-label={`${Math.round(percent)} procent`}>
      <span style={{ width: `${Math.min(100, percent)}%` }} data-high={percent >= 80 ? "yes" : undefined} />
    </span>
  );
}

/** The limit in the top bar, so it is in sight on every screen. Details stay in the panel's limit card. */
export function TopMeters({ status }: { status: ClaudeStatus | null }) {
  if (!status) return null;
  const { official, queue } = status;
  return (
    <div className="top-meters" role="group" aria-label="Limit Claude">
      {official ? (["fiveHour", "sevenDay"] as const).map((key) => {
        const window = official[key];
        return (
          <span key={key} className="meter-inline" title={window?.resetsAt ? `reset ${formatTime(window.resetsAt)}` : undefined}>
            <span className="dim">{key === "fiveHour" ? "5 h" : "Tydz."}</span>
            {window ? <><Meter percent={window.percent} /><strong>{formatCount(window.percent)}%</strong></> : <span className="dim">brak danych</span>}
          </span>
        );
      }) : <span className="dim">limit: brak odczytu</span>}
      {official?.freshness.state === "stale" && <span className="pause" title={official.freshness.error ?? undefined}>stan z {formatClock(official.freshness.fetchedAt)}</span>}
      {queue.pausedUntil !== null && <span className="pause">kolejka czeka do {formatClock(queue.pausedUntil)}</span>}
    </div>
  );
}

/** The limit panel (blueprint 16, stage 5): the official percent when Claude Code reports it, and our own counter. */
export function LimitPanel({ status, refresh, busy, error }: { status: ClaudeStatus | null; refresh: () => void; busy: boolean; error: string | null }) {
  return (
    <Section
      title="Limit Claude"
      hint="Limity subskrypcji są wspólne dla Claude w terminalu, na claude.ai i tutaj."
      action={<button type="button" disabled={busy} onClick={refresh}>Odśwież</button>}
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
                    <span>{key === "fiveHour" ? "Okno 5-godzinne" : "Tydzień"}</span>
                    {window ? <><Meter percent={window.percent} /><strong>{formatCount(window.percent)}%</strong><small>{window.resetsAt ? `reset ${formatTime(window.resetsAt)}` : "bez czasu resetu"}</small></> : <small>brak danych</small>}
                  </div>
                );
              })}
              {status.official.freshness.state === "stale" && <p className="status wide" data-tone="wait">Brak świeżych danych, ostatni odczyt {formatTime(status.official.freshness.fetchedAt)}.{status.official.freshness.error && ` ${status.official.freshness.error}.`}</p>}
              <p className="hint wide">Źródło: Claude Code, odczyt eksperymentalny (może zniknąć), z {formatClock(status.official.freshness.fetchedAt)}.</p>
            </div>
          ) : (
            <p className="hint">Claude Code nie podał jeszcze procentu limitu. Panel działa też bez niego: pokazuję własny licznik poniżej.</p>
          )}
          <dl className="figures">
            {(["fiveHour", "sevenDay"] as const).map((key) => {
              const own = status.own[key];
              return (
                <div key={key}>
                  <dt>{key === "fiveHour" ? "Moje zużycie, 5 godzin" : "Moje zużycie, 7 dni"}</dt>
                  <dd>{formatCount(own.inputTokens + own.outputTokens)} tokenów<small>nasz licznik z raportów Claude Code, tury: {formatCount(own.turns)}. Nie obejmuje pracy poza tą aplikacją</small></dd>
                </div>
              );
            })}
          </dl>
          <UsageByProject turns={status.own.sevenDay.turns} />
        </>
      )}
    </Section>
  );
}

/** Where the last seven days of this app's turns went. */
function UsageByProject({ turns }: { turns: number }) {
  const [rows, setRows] = useState<UsageRow[]>([]);
  useEffect(() => void call("usage.summary", {}).then(setRows, () => setRows([])), [turns]);
  if (rows.length === 0) return null;
  return (
    <table className="tbl" aria-label="Zużycie według projektu, 7 dni">
      <thead><tr><th>Projekt, 7 dni</th><th className="num">Tury</th><th className="num">Tokeny</th></tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={`${r.project}/${r.model}`}>
            <td className="title"><div className="name">{projectLabel(r.project)}</div><div className="sub">{modelText[r.model].name}</div></td>
            <td className="num">{formatCount(r.turns)}</td>
            <td className="num">{formatCount(r.inputTokens + r.outputTokens)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
