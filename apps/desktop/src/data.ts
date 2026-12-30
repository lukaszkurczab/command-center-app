import type { Repository, RunSummary } from "@command-center/contracts";
import { useCallback, useEffect, useState } from "react";
import { call, onRuntimeNotification } from "./api.ts";
import { errorText } from "./texts.ts";

/** What every screen shows, loaded once and kept current by the runtime's change notifications. */
export interface Live {
  runs: RunSummary[] | null;
  repositories: Repository[] | null;
  /** Counts changes per run, because messages arrive without changing the run's own version. */
  ticks: Record<string, number>;
  error: string | null;
}

export function useLive(lastSeq: number): Live {
  const [runs, setRuns] = useState<RunSummary[] | null>(null);
  const [repositories, setRepositories] = useState<Repository[] | null>(null);
  const [ticks, setTicks] = useState<Record<string, number>>({});
  const [error, setError] = useState<string | null>(null);

  const guard = useCallback(async (action: () => Promise<void>) => {
    try {
      await action();
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, []);
  const loadRuns = useCallback(() => guard(async () => setRuns(await call("runs.list", {}))), [guard]);

  useEffect(() => {
    const subscription = onRuntimeNotification({
      "runs.changed": ({ id }) => {
        setTicks((t) => ({ ...t, [id]: (t[id] ?? 0) + 1 }));
        void loadRuns();
      },
    });
    void subscription.then(() => loadRuns());
    return () => void subscription.then((unsubscribe) => unsubscribe());
  }, [loadRuns]);

  // Connecting or disconnecting a directory writes to the event log, so the sequence number is the cue to reload.
  useEffect(() => void guard(async () => setRepositories(await call("repositories.list", {}))), [guard, lastSeq]);

  return { runs, repositories, ticks, error };
}
