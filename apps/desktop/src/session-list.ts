import { locale, tr } from "@command-center/contracts";
import type { ClaudeSessionRef } from "@command-center/contracts";

export const nameOf = (s: ClaudeSessionRef) => s.title ?? tr("Bez tytułu", "Untitled");

/** A path cut before its last folder, so the folder itself stays whole when the line is too long. */
export function placeOf(cwd: string): { parent: string; folder: string } {
  const path = cwd.replace(/\/+$/, "");
  const cut = path.lastIndexOf("/") + 1;
  return { parent: path.slice(0, cut), folder: path.slice(cut) || cwd };
}

export const matching = (list: readonly ClaudeSessionRef[], filter: string) =>
  list.filter((s) => `${nameOf(s)} ${s.cwd ?? ""}`.toLowerCase().includes(filter.trim().toLowerCase()));

/** The session on the screen after the list is read again: the same one, also when it left the list; the newest only when none is open yet. */
export const stillOpen = (open: ClaudeSessionRef | null, list: readonly ClaudeSessionRef[]) =>
  open ? list.find((s) => s.id === open.id) ?? open : list[0] ?? null;

/** Sessions under the day of their last change. The list comes newest first. */
export function byDay(list: readonly ClaudeSessionRef[], now: number): { day: string; sessions: ClaudeSessionRef[] }[] {
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const days: { day: string; sessions: ClaudeSessionRef[] }[] = [];
  for (const session of list) {
    const at = new Date(session.changedAt);
    const day = at.toDateString() === new Date(now).toDateString() ? tr("Dziś", "Today")
      : at.toDateString() === yesterday.toDateString() ? tr("Wczoraj", "Yesterday")
        : at.toLocaleDateString(locale(), { weekday: "long", day: "numeric", month: "long" });
    if (days.at(-1)?.day !== day) days.push({ day, sessions: [] });
    days.at(-1)!.sessions.push(session);
  }
  return days;
}

/** Messages have no ids. Their words and how many times those came before name them, so a message keeps its place on the page when older ones drop off. */
export function messageKeys(messages: readonly { role: string; text: string }[]): string[] {
  const seen = new Map<string, number>();
  return messages.map(({ role, text }) => {
    const words = `${role} ${text}`;
    const times = seen.get(words) ?? 0;
    seen.set(words, times + 1);
    return `${times} ${words}`;
  });
}
