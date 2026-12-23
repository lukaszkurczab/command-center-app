/** Hours taken by meetings and blocks together; overlapping ones count once, all-day ones are not passed in. */
export function busyHours(entries: readonly { startAt: number; endAt: number }[]): number {
  let total = 0;
  let until = 0;
  for (const e of [...entries].sort((a, b) => a.startAt - b.startAt)) {
    total += Math.max(0, e.endAt - Math.max(e.startAt, until));
    until = Math.max(until, e.endAt);
  }
  return total / 3_600_000;
}
