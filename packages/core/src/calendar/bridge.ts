/** What the planner needs from the calendar of macOS (ADR-044). It holds iCloud, Google and Exchange accounts alike. */
export type CalendarAccess = "granted" | "denied" | "notDetermined" | "unavailable";
export interface BridgeEvent {
  id: string; calendarId: string; title: string; startAt: number; endAt: number;
  startDate: string | null; endDate: string | null; repeats: boolean;
  /** Set on events written by Command Center. */
  blockId: string | null;
}
export interface CalendarBridge {
  access(): Promise<CalendarAccess>;
  /** Shows the system question the first time. */
  request(): Promise<CalendarAccess>;
  calendars(): Promise<{ id: string; title: string; account: string; writable: boolean; exchange: boolean }[]>;
  events(calendarIds: string[], from: number, to: number): Promise<BridgeEvent[]>;
  get(id: string): Promise<BridgeEvent | null>;
  /** `alarm`: the calendar itself alerts at the start, on every device it is on, also while the app is closed. */
  save(event: { id?: string; calendarId: string; title: string; startAt: number; endAt: number; blockId: string; alarm: boolean }): Promise<BridgeEvent>;
  remove(id: string): Promise<void>;
}

/** macOS gives no version of an event, so what the owner sees of it is the version. */
export const fingerprint = (e: { title: string; startAt: number; endAt: number }) => `${e.startAt}:${e.endAt}:${e.title}`;
