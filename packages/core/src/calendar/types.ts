import type { BlockCategory, CalendarEvent, CalendarSource, TimeBlock } from "@command-center/contracts";

export interface StoredEvent extends Omit<CalendarEvent, "category"> {
  etag: string;
  /** The block this event was published from, if it came from Command Center. */
  blockId: string | null;
}
export interface CalendarStore {
  blocks(from: number, to: number): TimeBlock[];
  /** Reminders not ticked off, the earliest first. */
  reminders(): TimeBlock[];
  block(id: string): TimeBlock | null;
  saveBlock(block: TimeBlock, now: number): void;
  deleteBlock(id: string): void;
  sources(): (CalendarSource & { syncToken: string | null })[];
  saveSource(source: CalendarSource & { syncToken: string | null }): void;
  removeSource(id: string): void;
  /** Events of selected calendars, without those that mirror a block. */
  events(from: number, to: number): CalendarEvent[];
  event(calendarId: string, eventId: string): StoredEvent | null;
  putEvent(event: StoredEvent): void;
  removeEvent(calendarId: string, eventId: string): void;
  clearEvents(calendarId: string): void;
}
export type { BlockCategory };
