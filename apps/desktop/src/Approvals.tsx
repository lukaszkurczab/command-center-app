import { tr } from "@command-center/contracts";
import type { Approval, RunSummary } from "@command-center/contracts";
import { useCallback, useEffect, useState } from "react";
import { call, onRuntimeNotification } from "./api.ts";
import { formatRemaining, riskText } from "./texts.ts";
import { ErrorLine, useAction } from "./ui.tsx";

/** What the agent waits for, loaded once: the card in the task, the counters on tasks and the corner note read the same list. */
export function useApprovals() {
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [now, setNow] = useState(Date.now());
  const { error, run } = useAction();
  const load = useCallback(async () => setApprovals(await call("approvals.list", {})), []);
  useEffect(() => {
    const subscription = onRuntimeNotification({ "approvals.changed": () => void run(load) });
    void subscription.then(() => run(load));
    const tick = setInterval(() => setNow(Date.now()), 15_000);
    return () => { clearInterval(tick); void subscription.then((unsubscribe) => unsubscribe()); };
  }, [load]);
  return { approvals, now, load, error };
}
export type Pending = ReturnType<typeof useApprovals>;

/** How many answers each task waits for. */
export function approvalCounts(approvals: Approval[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { runId } of approvals) counts.set(runId, (counts.get(runId) ?? 0) + 1);
  return counts;
}

export function ApprovalCount({ count }: { count: number | undefined }) {
  if (!count) return null;
  return <span className="need-count" aria-label={tr(`Czekające zgody: ${count}`, `Waiting approvals: ${count}`)} title={tr(`Czekające zgody: ${count}`, `Waiting approvals: ${count}`)}>{count}</span>;
}

/** The questions of one task, answered inside it. */
export function ApprovalCards({ runId, pending }: { runId: string; pending: Pending }) {
  const { busy, error, run } = useAction();
  const approvals = pending.approvals.filter((approval) => approval.runId === runId);
  if (approvals.length === 0 && !error) return null;
  const decide = (id: string, decision: "approve" | "reject" | "always") => void run(() => call("approvals.decide", { id, decision }).then(pending.load));
  return (
    <section className="approvals" aria-label={tr("Zgody do decyzji", "Approvals to decide")} role="region">
      <ul className="plain">
        {approvals.map((approval) => (
          <li key={approval.id} data-risk={approval.risk}>
            <div className="ask">
              <div className="ask-text">
                <strong className="ask-title">{tr("Claude pyta o zgodę ", "Claude is asking for approval ")}<span className="chip" data-tone={approval.risk === "low" || approval.risk === "medium" ? "wait" : "bad"}>{riskText[approval.risk]}</span></strong>
                <div className="ask-what" title={approval.description}>{approval.description}</div>
                {approval.alwaysLabel && <div className="hint">{tr("„Zawsze” obejmie: ", "“Always” will cover: ")}{approval.alwaysLabel}</div>}
                <div className="hint">{tr("Wygasa za ", "Expires in ")}{formatRemaining(approval.expiresAt - pending.now)}{tr("; bez odpowiedzi akcja się nie wykona.", "; without an answer the action will not run.")}</div>
              </div>
              <div className="buttons">
                <button type="button" className="primary" disabled={busy} onClick={() => decide(approval.id, "approve")}>{tr("Zezwól", "Allow")}</button>
                {approval.alwaysLabel && (
                  <button type="button" disabled={busy} title={tr(`Nie pytaj więcej: ${approval.alwaysLabel}. Cofniesz w Ustawieniach.`, `Don't ask again: ${approval.alwaysLabel}. You can undo this in Settings.`)} onClick={() => decide(approval.id, "always")}>{tr("Pozwalaj zawsze", "Always allow")}</button>
                )}
                <button type="button" disabled={busy} onClick={() => decide(approval.id, "reject")}>{tr("Odrzuć", "Reject")}</button>
              </div>
            </div>
            <details><summary>{tr("Dokładne polecenie", "Exact command")}</summary><pre><code>{approval.inputPreview}</code></pre></details>
          </li>
        ))}
      </ul>
      <ErrorLine text={error} />
    </section>
  );
}

/** A strip above the screen for every task that waits and is not the one on screen; a click opens that task. */
export function ApprovalNotes({ pending, runs, shown, onOpen }: { pending: Pending; runs: RunSummary[] | null; shown: string | null; onOpen: (runId: string) => void }) {
  const waiting = [...approvalCounts(pending.approvals)].filter(([runId]) => runId !== shown);
  if (waiting.length === 0 && !pending.error) return null;
  const titleOf = (id: string) => runs?.find((r) => r.id === id)?.title ?? tr("Zadanie", "Task");
  return (
    <div className="approval-notes" role="status">
      {waiting.length > 0 && <strong>{tr("Claude czeka na Twoją zgodę", "Claude is waiting for your approval")}</strong>}
      {waiting.map(([runId, count]) => (
        <button type="button" key={runId} title={tr(`Otwórz: ${titleOf(runId)}`, `Open: ${titleOf(runId)}`)} onClick={() => onOpen(runId)}>
          <span className="approval-task">{titleOf(runId)}</span>
          <ApprovalCount count={count} />
        </button>
      ))}
      <ErrorLine text={pending.error} />
    </div>
  );
}
