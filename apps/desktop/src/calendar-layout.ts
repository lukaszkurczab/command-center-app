/** Calendar days are stepped with the date, never with 24 h, so a change of time does not shift them. */
export const addDays = (day: Date, n: number) => new Date(day.getFullYear(), day.getMonth(), day.getDate() + n);
export const monday = (day: Date) => addDays(day, -((day.getDay() + 6) % 7));
export const iso = (day: Date) => `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
/** The same day in another month, or its last day when that month is shorter. */
export const addMonths = (day: Date, n: number) => new Date(day.getFullYear(), day.getMonth() + n, Math.min(day.getDate(), new Date(day.getFullYear(), day.getMonth() + n + 1, 0).getDate()));

/** Overlapping entries of one day share the width: each gets a lane and the number of lanes of its cluster. */
export function lanes<T extends { startAt: number; endAt: number }>(items: T[]): (T & { lane: number; lanes: number })[] {
  const sorted = [...items].sort((a, b) => a.startAt - b.startAt || b.endAt - a.endAt);
  const placed: (T & { lane: number; lanes: number })[] = [];
  let cluster: (T & { lane: number; lanes: number })[] = [];
  let ends: number[] = [];
  let clusterEnd = -Infinity;
  const close = () => cluster.forEach((c) => (c.lanes = ends.length));
  for (const item of sorted) {
    if (item.startAt >= clusterEnd) {
      close();
      cluster = [];
      ends = [];
    }
    const free = ends.findIndex((end) => end <= item.startAt);
    const lane = free < 0 ? ends.length : free;
    ends[lane] = item.endAt;
    clusterEnd = Math.max(clusterEnd, item.endAt);
    const entry = { ...item, lane, lanes: 1 };
    cluster.push(entry);
    placed.push(entry);
  }
  close();
  return placed;
}
