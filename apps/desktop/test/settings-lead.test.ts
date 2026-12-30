import assert from "node:assert/strict";
import { test } from "node:test";
import type { Backup } from "@command-center/contracts";
import { backupDays, settingsLead } from "../src/settings-lead.ts";

test("a fault leads, then the mode; what is not known yet is not a fault", () => {
  const fine = { mode: "careful", unread: false, provider: "connected", lastBackupAt: 1 } as const;
  assert.equal(settingsLead(fine), "careful");
  assert.equal(settingsLead({ ...fine, lastBackupAt: null }), "backup");
  assert.equal(settingsLead({ ...fine, lastBackupAt: null, provider: "disconnected" }), "claude");
  assert.equal(settingsLead({ ...fine, provider: "degraded" }), "claude");
  assert.equal(settingsLead({ ...fine, provider: undefined }), "careful");
  assert.equal(settingsLead({ ...fine, provider: "unknown" }), "careful");
  assert.equal(settingsLead({ ...fine, mode: undefined }), "loading");
  assert.equal(settingsLead({ ...fine, mode: undefined, unread: true, provider: "disconnected" }), "unread");
});

test("each day holds its own copies, across a change of month and of the clock", () => {
  const at = (month: number, day: number, hour: number) => new Date(2026, month, day, hour).getTime();
  const copy = (createdAt: number): Backup => ({ fileName: String(createdAt), kind: "daily", createdAt, sizeBytes: 1 });
  const days = backupDays([copy(at(10, 1, 23)), copy(at(10, 1, 0)), copy(at(9, 25, 12)), copy(at(8, 1, 12))], at(10, 2, 1), 10);
  assert.deepEqual(days.map((d) => d.backups.length), [0, 1, 0, 0, 0, 0, 0, 0, 2, 0]);
  assert.equal(days.at(-1)!.date.getDate(), 2);
});
