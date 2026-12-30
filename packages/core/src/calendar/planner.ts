import { type BlockInput, blockInputSchema, type CalendarRange, type CalendarSource, type CalendarState, type TimeBlock } from "@command-center/contracts";
import { AppError, errorMessage } from "../errors.ts";
import type { Services } from "../ports.ts";
import { type BridgeEvent, type CalendarBridge, fingerprint } from "./bridge.ts";

const day = 24 * 3_600_000;

/** A reminder moved to another time is a new one: it will tell again. */
const rearmed = ({ reminder, startAt }: TimeBlock, to: number): TimeBlock["reminder"] => (reminder && startAt !== to ? { doneAt: null, notifiedAt: null } : reminder);

export class Planner {
  readonly #services: Services;
  readonly #bridge: CalendarBridge;
  #access: CalendarState["access"] = "unknown";
  #error: string | null = null;
  onChange: () => void = () => {};

  constructor(services: Services, bridge: CalendarBridge) {
    this.#services = services;
    this.#bridge = bridge;
  }

  state(): CalendarState {
    return { access: this.#access, error: this.#error, calendars: this.#services.uow.run((tx) => tx.calendar.sources()).map(({ syncToken: _, ...source }) => source) };
  }

  range(from: number, to: number): CalendarRange {
    const data = this.#services.uow.run((tx) => ({ blocks: tx.calendar.blocks(from, to), events: tx.calendar.events(from, to) }));
    return { ...data, state: this.state() };
  }

  /** Asks macOS for access, then reads. */
  async connect(): Promise<void> {
    this.#access = await this.#bridge.request();
    await this.sync();
  }

  /** Creates or moves a block. A block that is in the calendar is moved there too, unless it changed there. */
  async saveBlock(input: BlockInput): Promise<TimeBlock> {
    const { reminder, ...value } = blockInputSchema.parse(input);
    const old = value.id ? this.#block(value.id) : null;
    let block: TimeBlock = { published: null, conflict: null, ...old, ...value, id: old?.id ?? this.#services.ids.next(), reminder: old ? rearmed(old, value.startAt) : reminder ? { doneAt: null, notifiedAt: null } : null };
    this.#save(block);
    if (block.published && !block.conflict) block = await this.#push(block);
    return block;
  }

  async deleteBlock(id: string): Promise<void> {
    const block = this.#block(id);
    if (block.published && !block.conflict?.deleted) {
      const left = await this.unpublish(id);
      if (left.conflict) throw new AppError("CONFLICT", "The event changed in the calendar; choose which version to keep first");
    }
    this.#services.uow.run((tx) => tx.calendar.deleteBlock(id));
    this.onChange();
  }

  reminders(): TimeBlock[] {
    return this.#services.uow.run((tx) => tx.calendar.reminders());
  }

  setReminderDone(id: string, done: boolean): TimeBlock {
    const block = this.#block(id);
    if (!block.reminder) throw new AppError("VALIDATION", "This block is not a reminder");
    const next = { ...block, reminder: { ...block.reminder, doneAt: done ? this.#services.clock.now() : null } };
    this.#save(next);
    return next;
  }

  /** Tells once about each reminder whose time has come, also one missed while the app was closed. `tell` answers whether it was sent; if not, it is tried again. */
  announce(tell: (title: string) => boolean): void {
    const now = this.#services.clock.now();
    for (const block of this.reminders()) {
      if (block.startAt <= now && block.reminder!.notifiedAt === null && tell(block.title)) this.#save({ ...block, reminder: { doneAt: null, notifiedAt: now } });
    }
  }

  /** Writes a block into a calendar of the system. Only ever on the owner's click. */
  async publish(id: string, calendarId: string): Promise<TimeBlock> {
    const block = this.#block(id);
    if (block.published) throw new AppError("CONFLICT", "The block is already in the calendar");
    this.#writable(calendarId);
    const event = await this.#bridge.save({ calendarId, title: block.title, startAt: block.startAt, endAt: block.endAt, blockId: block.id, alarm: block.reminder !== null });
    const next = { ...block, published: { calendarId, eventId: event.id, etag: fingerprint(event) }, conflict: null };
    this.#save(next);
    return next;
  }

  async unpublish(id: string): Promise<TimeBlock> {
    const block = this.#block(id);
    if (!block.published) return block;
    const { calendarId, eventId, etag } = block.published;
    this.#writable(calendarId);
    const current = await this.#bridge.get(eventId);
    if (current && fingerprint(current) !== etag) return this.#markConflict(block, current);
    if (current) await this.#bridge.remove(eventId);
    const next = { ...block, published: null, conflict: null };
    this.#save(next);
    this.#services.uow.run((tx) => tx.calendar.removeEvent(calendarId, eventId));
    return next;
  }

  /** `local` overwrites the calendar with the block, `remote` takes the calendar's version. Nothing is dropped without this choice. */
  async resolve(id: string, keep: "local" | "remote"): Promise<TimeBlock> {
    const block = this.#block(id);
    if (!block.published || !block.conflict) return block;
    const { calendarId, eventId } = block.published;
    this.#writable(calendarId);
    const current = block.conflict.deleted ? null : await this.#bridge.get(eventId);
    if (!current) {
      const next = { ...block, published: null, conflict: null };
      if (keep === "remote") {
        this.#services.uow.run((tx) => tx.calendar.deleteBlock(id));
        this.onChange();
        return next;
      }
      this.#save(next);
      return this.publish(id, calendarId);
    }
    const published = { calendarId, eventId, etag: fingerprint(current) };
    if (keep === "local") return this.#push({ ...block, published, conflict: null });
    const next = { ...block, title: current.title, startAt: current.startAt, endAt: current.endAt, published, conflict: null, reminder: rearmed(block, current.startAt) };
    this.#save(next);
    return next;
  }

  setSource(id: string, change: Partial<Pick<CalendarSource, "selected" | "category">>): void {
    this.#services.uow.run((tx) => {
      const source = tx.calendar.sources().find((s) => s.id === id);
      if (!source) throw new AppError("NOT_FOUND", "No such calendar");
      tx.calendar.saveSource({ ...source, ...change });
      if (change.selected === false) tx.calendar.clearEvents(id);
    });
    this.onChange();
  }

  /** Reads the chosen calendars again. Never asks the system question by itself. */
  async sync(): Promise<void> {
    try {
      this.#access = await this.#bridge.access();
      if (this.#access === "granted") await this.#read();
      this.#error = null;
    } catch (error) {
      this.#error = errorMessage(error);
    }
    this.onChange();
  }

  async #read(): Promise<void> {
    const found = await this.#bridge.calendars();
    const now = this.#services.clock.now();
    // Two years each way: EventKit answers for at most four years at once.
    const from = now - 730 * day;
    const to = now + 730 * day;
    const known = new Map(this.#services.uow.run((tx) => tx.calendar.sources()).map((s) => [s.id, s]));
    const sources = found.map((c) => {
      const before = known.get(c.id);
      return {
        id: c.id, account: c.account, name: c.title, writable: c.writable,
        category: before?.category ?? (c.exchange || /work|praca|służb/i.test(`${c.account} ${c.title}`) ? ("work" as const) : ("private" as const)),
        // Calendars one cannot write to are mostly holidays and birthdays: offered, not shown by default.
        selected: before?.selected ?? c.writable, syncedAt: now, syncToken: null,
      };
    });
    const selected = sources.filter((s) => s.selected).map((s) => s.id);
    const events = selected.length > 0 ? await this.#bridge.events(selected, from, to) : [];
    // Applied together, so a failure above leaves the last complete copy.
    this.#services.uow.run((tx) => {
      for (const id of known.keys()) if (!sources.some((s) => s.id === id)) tx.calendar.removeSource(id);
      for (const source of sources) {
        tx.calendar.saveSource(source);
        tx.calendar.clearEvents(source.id);
      }
      for (const event of events) {
        const { id, repeats, ...rest } = event;
        const block = event.blockId ? tx.calendar.block(event.blockId) : null;
        // Occurrences of a repeating event share its identifier.
        tx.calendar.putEvent({ ...rest, eventId: repeats ? `${id}@${event.startAt}` : id, etag: fingerprint(event), blockId: block ? block.id : null });
      }
      for (const block of tx.calendar.blocks(from, to)) {
        if (!block.published || !selected.includes(block.published.calendarId)) continue;
        const event = events.find((e) => e.blockId === block.id) ?? events.find((e) => e.id === block.published!.eventId);
        if (!event) tx.calendar.saveBlock({ ...block, conflict: { title: block.title, startAt: block.startAt, endAt: block.endAt, deleted: true } }, now);
        else {
          const same = event.title === block.title && event.startAt === block.startAt && event.endAt === block.endAt;
          const changed = fingerprint(event) !== block.published.etag;
          // The identifier can change when an account syncs, so it is taken from what was found.
          const published = { ...block.published, eventId: event.id, etag: same ? fingerprint(event) : block.published.etag };
          const conflict = changed && !same ? { title: event.title, startAt: event.startAt, endAt: event.endAt, deleted: false } : null;
          tx.calendar.saveBlock({ ...block, published, conflict }, now);
        }
      }
    });
  }

  async #push(block: TimeBlock): Promise<TimeBlock> {
    const { calendarId, eventId, etag } = block.published!;
    this.#writable(calendarId);
    const current = await this.#bridge.get(eventId);
    if (!current || fingerprint(current) !== etag) return this.#markConflict(block, current);
    const event = await this.#bridge.save({ id: eventId, calendarId, title: block.title, startAt: block.startAt, endAt: block.endAt, blockId: block.id, alarm: block.reminder !== null });
    const next = { ...block, published: { calendarId, eventId: event.id, etag: fingerprint(event) }, conflict: null };
    this.#save(next);
    return next;
  }

  #markConflict(block: TimeBlock, event: BridgeEvent | null): TimeBlock {
    const conflict = event
      ? { title: event.title, startAt: event.startAt, endAt: event.endAt, deleted: false }
      : { title: block.title, startAt: block.startAt, endAt: block.endAt, deleted: true };
    const next = { ...block, conflict };
    this.#save(next);
    return next;
  }

  #writable(calendarId: string): void {
    const source = this.#services.uow.run((tx) => tx.calendar.sources()).find((s) => s.id === calendarId);
    if (!source?.writable) throw new AppError("VALIDATION", "This calendar is read-only");
  }

  #block(id: string): TimeBlock {
    const block = this.#services.uow.run((tx) => tx.calendar.block(id));
    if (!block) throw new AppError("NOT_FOUND", "No such block", { id });
    return block;
  }

  #save(block: TimeBlock): void {
    this.#services.uow.run((tx) => tx.calendar.saveBlock(block, this.#services.clock.now()));
    this.onChange();
  }
}
