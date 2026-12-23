import type { RunSummary } from "@command-center/contracts";
import { useEffect, useState } from "react";

/** Time Claude worked, over all turns. Not finish minus start: that also counts the days before a follow-up. */
export const runDuration = (run: RunSummary, now: number): number | null => {
  const total = run.workMs + (run.turnStartedAt === null ? 0 : Math.max(0, now - run.turnStartedAt));
  return total === 0 && run.turnStartedAt === null ? null : total;
};

/** Re-renders on an interval so relative times and clocks stay current. */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}
