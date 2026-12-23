import type { ProjectsGithub, RunSummary } from "@command-center/contracts";
import { useEffect, useState } from "react";
import { call, onRuntimeNotification } from "./api.ts";
import { attention, type Target } from "./attention.ts";
import { useCalendar } from "./Calendar.tsx";
import type { ClaudeStatusHandle } from "./ClaudeStatus.tsx";
import { formatClock } from "./texts.ts";

/** The first thing on Today: what waits for the owner, each with one thing to do. */
export function Attention({ visible, runs, claude, now, onOpen }: { visible: boolean; runs: RunSummary[]; claude: ClaudeStatusHandle; now: number; onOpen: (target: Target) => void }) {
  const [github, setGithub] = useState<{ repos: ProjectsGithub; readAt: number | null }>({ repos: [], readAt: null });
  const [from] = useState(() => new Date().setHours(0, 0, 0, 0));
  const { data } = useCalendar(visible, from, from + 2 * 86_400_000);
  useEffect(() => {
    const load = () => void call("github.overview", {}).then((o) => setGithub({ repos: o.projects, readAt: o.readAt }), () => {});
    const subscription = onRuntimeNotification({ "github.changed": load });
    void subscription.then(load);
    return () => void subscription.then((unsubscribe) => unsubscribe());
  }, []);
  const events = [...(data?.blocks ?? []).map((b) => ({ id: b.id, title: b.title, startAt: b.startAt })), ...(data?.events ?? []).filter((e) => !e.startDate).map((e) => ({ id: e.eventId, title: e.title, startAt: e.startAt }))];
  const { items, more } = attention({ runs, github: github.repos, limit: claude.status?.queue ?? null, events, now });
  return (
    <section className="needs" aria-label="Co wymaga mnie">
      <header><h2>Co wymaga mnie</h2><span className="hint">{github.readAt ? `GitHub z ${formatClock(github.readAt)}` : "GitHub jeszcze nieczytany"}</span></header>
      {items.length === 0 && <p className="empty">Nic nie czeka.</p>}
      <ul className="plain">
        {items.map((i) => (
          <li key={i.id}>
            <span className="chip" data-tone={i.tone === "info" ? undefined : i.tone}>{i.label}</span>
            <div><div className="name" title={i.title}>{i.title}</div><small>{i.detail}</small></div>
            <button type="button" onClick={() => onOpen(i.target)}>{i.action}</button>
          </li>
        ))}
      </ul>
      {more > 0 && <p className="hint">I jeszcze {more}.</p>}
    </section>
  );
}
