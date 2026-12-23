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
