import type { BlockCategory, CalendarEvent, CalendarSource, TimeBlock } from "@command-center/contracts";
import type { CalendarStore, StoredEvent } from "@command-center/core";
import type { Database, Row } from "./database.ts";

const text = (value: unknown) => (value === null || value === undefined ? null : String(value));
const instant = (value: unknown) => (value === null ? null : Number(value));

const toBlock = (r: Row): TimeBlock => ({
  id: String(r["id"]), title: String(r["title"]), category: String(r["category"]) as BlockCategory,
  startAt: Number(r["start_at"]), endAt: Number(r["end_at"]), tz: String(r["tz"]),
  published: r["google_event_id"] === null ? null : { calendarId: String(r["google_calendar_id"]), eventId: String(r["google_event_id"]), etag: String(r["google_etag"]) },
  conflict: r["conflict_json"] === null ? null : (JSON.parse(String(r["conflict_json"])) as TimeBlock["conflict"]),
  reminder: r["reminder"] === 1 ? { doneAt: instant(r["done_at"]), notifiedAt: instant(r["notified_at"]) } : null,
});
const toEvent = (r: Row): StoredEvent => ({
  calendarId: String(r["calendar_id"]), eventId: String(r["event_id"]), title: String(r["title"]),
  startAt: Number(r["start_at"]), endAt: Number(r["end_at"]), startDate: text(r["start_date"]), endDate: text(r["end_date"]),
  etag: String(r["etag"]), blockId: text(r["block_id"]),
});
const toSource = (r: Row): CalendarSource & { syncToken: string | null } => ({
  id: String(r["id"]), account: String(r["account"]), name: String(r["name"]), category: String(r["category"]) as BlockCategory,
  selected: r["selected"] === 1, writable: r["writable"] === 1, syncToken: text(r["sync_token"]), syncedAt: r["synced_at"] === null ? null : Number(r["synced_at"]),
});

export function calendarStore(db: Database): CalendarStore {
  return {
    blocks: (from, to) => db.all("SELECT * FROM schedule_blocks WHERE start_at < ? AND end_at > ? ORDER BY start_at", to, from).map(toBlock),
    reminders: () => db.all("SELECT * FROM schedule_blocks WHERE reminder = 1 AND done_at IS NULL ORDER BY start_at").map(toBlock),
    block(id) {
      const row = db.get("SELECT * FROM schedule_blocks WHERE id = ?", id);
      return row ? toBlock(row) : null;
    },
    saveBlock(b, now) {
      db.run(
        `INSERT INTO schedule_blocks (id, title, category, start_at, end_at, tz, google_calendar_id, google_event_id, google_etag, conflict_json, reminder, done_at, notified_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET title = excluded.title, category = excluded.category, start_at = excluded.start_at, end_at = excluded.end_at, tz = excluded.tz,
           google_calendar_id = excluded.google_calendar_id, google_event_id = excluded.google_event_id, google_etag = excluded.google_etag,
           conflict_json = excluded.conflict_json, reminder = excluded.reminder, done_at = excluded.done_at, notified_at = excluded.notified_at, updated_at = excluded.updated_at`,
        b.id, b.title, b.category, b.startAt, b.endAt, b.tz, b.published?.calendarId ?? null, b.published?.eventId ?? null, b.published?.etag ?? null,
        b.conflict ? JSON.stringify(b.conflict) : null, b.reminder ? 1 : 0, b.reminder?.doneAt ?? null, b.reminder?.notifiedAt ?? null, now, now,
      );
    },
    deleteBlock: (id) => void db.run("DELETE FROM schedule_blocks WHERE id = ?", id),
    sources: () => db.all("SELECT * FROM calendar_sources ORDER BY account, name").map(toSource),
    saveSource(s) {
      db.run(
        `INSERT INTO calendar_sources (id, account, name, category, selected, writable, sync_token, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET account = excluded.account, name = excluded.name, category = excluded.category, selected = excluded.selected,
           writable = excluded.writable, sync_token = excluded.sync_token, synced_at = excluded.synced_at`,
        s.id, s.account, s.name, s.category, s.selected ? 1 : 0, s.writable ? 1 : 0, s.syncToken, s.syncedAt,
      );
    },
    removeSource: (id) => void db.run("DELETE FROM calendar_sources WHERE id = ?", id),
    // An event published from a block that still exists is the block itself, so it is not shown twice.
    events: (from, to) => db.all(
      `SELECT e.*, s.category FROM calendar_events e JOIN calendar_sources s ON s.id = e.calendar_id
       WHERE s.selected = 1 AND e.start_at < ? AND e.end_at > ? AND (e.block_id IS NULL OR e.block_id NOT IN (SELECT id FROM schedule_blocks))
       ORDER BY e.start_at`, to, from,
    ).map((r): CalendarEvent => {
      const { etag: _, blockId: __, ...event } = toEvent(r);
      return { ...event, category: String(r["category"]) as BlockCategory };
    }),
    event(calendarId, eventId) {
      const row = db.get("SELECT * FROM calendar_events WHERE calendar_id = ? AND event_id = ?", calendarId, eventId);
      return row ? toEvent(row) : null;
    },
    putEvent(e) {
      db.run(
        `INSERT INTO calendar_events (calendar_id, event_id, title, start_at, end_at, start_date, end_date, etag, block_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (calendar_id, event_id) DO UPDATE SET title = excluded.title, start_at = excluded.start_at, end_at = excluded.end_at,
           start_date = excluded.start_date, end_date = excluded.end_date, etag = excluded.etag, block_id = excluded.block_id`,
        e.calendarId, e.eventId, e.title, e.startAt, e.endAt, e.startDate, e.endDate, e.etag, e.blockId,
      );
    },
    removeEvent: (calendarId, eventId) => void db.run("DELETE FROM calendar_events WHERE calendar_id = ? AND event_id = ?", calendarId, eventId),
    clearEvents: (calendarId) => void db.run("DELETE FROM calendar_events WHERE calendar_id = ?", calendarId),
  };
}
