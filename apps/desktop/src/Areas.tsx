import { useEffect, useState } from "react";
import { errorText } from "./texts.ts";

/** Read again on every visit, because the notes change while other threads work, and when `key` changes. `set` takes the answer of a change made here. */
export function useVisit<T>(visible: boolean, read: () => Promise<T>, key?: unknown): { data: T | undefined; error: string | null; reload: () => void; set: (value: T) => void } {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string | null>(null);
  const set = (value: T) => { setData(value); setError(null); };
  const reload = () => void read().then(set, (e) => setError(errorText(e)));
  useEffect(() => { if (visible) reload(); }, [visible, key]);
  return { data, error, reload, set };
}
