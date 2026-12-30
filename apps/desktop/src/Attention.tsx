import { tr } from "@command-center/contracts";
import type { Project, ProjectsGithub, RunSummary } from "@command-center/contracts";
import { useEffect, useState } from "react";
import { call, onRuntimeNotification } from "./api.ts";
import { attention, type AttentionItem, type Target } from "./attention.ts";
import { useCalendar, useReminders } from "./Calendar.tsx";
import type { ClaudeStatusHandle } from "./ClaudeStatus.tsx";
import { Icon, type IconName } from "./Icons.tsx";
import { formatClock } from "./texts.ts";
import { useAction } from "./ui.tsx";

/** One picture for every kind of matter, the same on its tile and on its lines. */
const kindIcon: Record<string, IconName> = {
  [tr("Zgoda", "Approval")]: "pause", [tr("Pytanie", "Question")]: "talk", [tr("Błąd", "Error")]: "alert", [tr("Testy", "Tests")]: "close", [tr("Braki", "Gaps")]: "list", [tr("Kontrola", "Check")]: "search", CI: "refresh",
  [tr("Odbiór", "Sign-off")]: "check", [tr("Wypchnij", "Push")]: "upload", PR: "merge", [tr("Decyzja", "Decision")]: "question", Limit: "automations", [tr("Za chwilę", "Soon")]: "plan", [tr("Przypomnienie", "Reminder")]: "bell",
};
const icon = (label: string) => <Icon name={kindIcon[label] ?? "today"} />;

/** What waits for the owner, with what happens on a click; the first screen puts the most urgent one in front. */
export function useAttention({ visible, runs, claude, projects, now, onOpen }: { visible: boolean; runs: RunSummary[]; projects: Project[]; claude: ClaudeStatusHandle; now: number; onOpen: (target: Exclude<Target, { kind: "reminder" }>) => void }) {
  const [github, setGithub] = useState<{ repos: ProjectsGithub; readAt: number | null }>({ repos: [], readAt: null });
  const from = new Date(now).setHours(0, 0, 0, 0);
  const reminders = useReminders(visible);
  const { busy, error, run } = useAction();
  const act = (target: Target) => (target.kind === "reminder" ? void run(() => call("calendar.setReminderDone", { id: target.id, done: true })) : onOpen(target));
  const { data } = useCalendar(visible, from, from + 2 * 86_400_000);
  useEffect(() => {
    const load = () => void call("github.overview", {}).then((o) => setGithub({ repos: o.projects, readAt: o.readAt }), () => {});
    const subscription = onRuntimeNotification({ "github.changed": load });
    void subscription.then(load);
    return () => void subscription.then((unsubscribe) => unsubscribe());
  }, []);
  const events = [...(data?.blocks ?? []).filter((b) => !b.reminder).map((b) => ({ id: b.id, title: b.title, startAt: b.startAt })), ...(data?.events ?? []).filter((e) => !e.startDate).map((e) => ({ id: e.eventId, title: e.title, startAt: e.startAt }))];
  return { ...attention({ runs, github: github.repos, limit: claude.status?.queue ?? null, reminders, events, now, projects }), readAt: github.readAt, busy, error, act };
}

/** The matter's kind as a picture and a word, in the colour of its urgency. */
export function KindChip({ item }: { item: AttentionItem }) {
  return <span className="chip" data-tone={item.tone === "info" ? undefined : item.tone}>{icon(item.label)}{item.label}</span>;
}

/** Everything that waits for the owner, each with one thing to do, without the one the screen already shows in front. */
export function Attention({ needs, lead }: { needs: ReturnType<typeof useAttention>; lead: AttentionItem | undefined }) {
  const { more, counts, readAt, busy, act } = needs;
  const items = needs.items.filter((i) => i !== lead);
  return (
    <section className="needs lift" aria-label={tr("Co wymaga mnie", "Needs me")}>
      <header><h2>{tr("Co wymaga mnie", "Needs me")}</h2><span className="hint">{readAt ? tr(`GitHub z ${formatClock(readAt)}`, `GitHub at ${formatClock(readAt)}`) : tr("GitHub jeszcze nieczytany", "GitHub not read yet")}</span></header>
      {items.length === 0 && <p className="empty">{lead ? tr("Nic więcej nie czeka.", "Nothing else is waiting.") : tr("Nic nie czeka.", "Nothing is waiting.")}</p>}
      {/* Only when the tiles say more than the lines below: a kind that counts several, or a list cut short. */}
      {(more > 0 || counts.some((c) => c.count > 1)) && (
        <dl className="figures">
          {counts.map((c) => <div key={c.label} data-tone={c.tone}><dt>{icon(c.label)}{c.label}</dt><dd>{c.count}</dd></div>)}
        </dl>
      )}
      <ul className="plain">
        {items.map((i) => (
          <li key={i.id}>
            <KindChip item={i} />
            <div><div className="name" title={i.title}>{i.title}</div><small title={i.detail}>{i.detail}</small></div>
            <button type="button" disabled={busy && i.target.kind === "reminder"} onClick={() => act(i.target)}>{i.action}</button>
          </li>
        ))}
      </ul>
      {more > 0 && <p className="hint">{tr("I jeszcze ", "Also ")}{more}.</p>}
    </section>
  );
}
