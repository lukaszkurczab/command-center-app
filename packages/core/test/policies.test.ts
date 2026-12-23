import assert from "node:assert/strict";
import { test } from "node:test";
import type { Backup, BackupKind } from "@command-center/contracts";
import { isDailyBackupDue, nextRetryDelay, selectBackupsToPrune } from "../src/index.ts";

const day = 86_400_000;
const now = Date.UTC(2026, 11, 17, 12);
const backup = (createdAt: number, kind: BackupKind = "daily"): Backup => ({ fileName: `${createdAt}-${kind}`, kind, createdAt, sizeBytes: 1 });

test("keeps 7 daily and 4 weekly copies, also when pruned every day", () => {
  let kept: Backup[] = [];
  for (let i = 60; i >= 0; i--) {
    kept.push(backup(now - i * day));
    const pruned = new Set(selectBackupsToPrune(kept));
    kept = kept.filter((b) => !pruned.has(b));
  }
  const ages = kept.map((b) => (now - b.createdAt) / day).reverse();
  // 2026-12-17 is a Thursday; the weekly copies are the Sundays before the daily range.
  assert.deepEqual(ages, [0, 1, 2, 3, 4, 5, 6, 11, 18, 25, 32]);
});

test("keeps the newest of several copies from one day", () => {
  const [late, early] = [backup(now), backup(now - 1000)];
  assert.deepEqual(selectBackupsToPrune([early, late]), [early]);
});

test("never prunes manual backups and keeps the last five pre-migration ones", () => {
  const manual = Array.from({ length: 20 }, (_, i) => backup(now - i * 90 * day, "manual"));
  const pre = Array.from({ length: 7 }, (_, i) => backup(now - i * day, "pre-migration"));
  assert.deepEqual(selectBackupsToPrune([...manual, ...pre]), pre.slice(5));
});

test("a daily backup is due once per day and ignores other kinds", () => {
  assert.equal(isDailyBackupDue([backup(now, "manual"), backup(now - day)], now), true);
  assert.equal(isDailyBackupDue([backup(now - 1000)], now), false);
});

test("five retries with exponential backoff, then stuck", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(nextRetryDelay), [1000, 2000, 4000, 8000, 16000, null]);
});
