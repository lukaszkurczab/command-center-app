import { locale, type BlockCategory, type CalendarEvent, type CalendarRange, type CalendarState, type TimeBlock, tr } from "@command-center/contracts";
import { busyHours } from "./overload.ts";
import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import { call, onRuntimeNotification } from "./api.ts";
import { addDays, iso, lanes, monday } from "./calendar-layout.ts";
import { DatePick } from "./DatePick.tsx";
import { Icon } from "./Icons.tsx";
import { useNow } from "./metrics.ts";
import { type Deadline, type Entry, unasked, unseen } from "./plan-lead.ts";
import { ConfirmButton, ErrorLine, IconButton, useAction } from "./ui.tsx";

const firstHour = 6;
const lastHour = 23;
const hourPx = 48;
const minute = 60_000;
/** A reminder is a moment; in the grid and in the system calendar it takes this long. */
const reminderMs = 15 * minute;
const categoryText: Record<BlockCategory, string> = { private: tr("Prywatne", "Personal"), work: tr("Praca", "Work") };
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;

export const hhmm = (at: number) => new Date(at).toTimeString().slice(0, 5);
const instant = (date: string, time: string) => new Date(`${date}T${time}:00`).getTime();
const top = (day: Date, at: number) => {
  const date = new Date(at);
  const hours = at < day.getTime() ? 0 : iso(date) !== iso(day) ? 24 : date.getHours() + date.getMinutes() / 60;
  return (Math.min(Math.max(hours, firstHour), lastHour) - firstHour) * hourPx;
};

/** `calendarId`: where a new reminder is also written on saving; empty for the app alone. */
interface Form { id?: string; title: string; category: BlockCategory; date: string; start: string; end: string; reminder?: boolean; calendarId?: string }
const formOf = (b: TimeBlock): Form => ({ id: b.id, title: b.title, category: b.category, date: iso(new Date(b.startAt)), start: hhmm(b.startAt), end: hhmm(b.endAt), reminder: b.reminder !== null });
const mark = (b: TimeBlock) => b.reminder && <Icon name={b.reminder.doneAt === null ? "bell" : "check"} />;

export function useCalendar(visible: boolean, from: number, to: number) {
  const [data, setData] = useState<CalendarRange | null>(null);
  const { error, run } = useAction();
  const load = () => run(async () => setData(await call("calendar.range", { from, to })));
  useEffect(() => {
    if (!visible) return;
    void load();
    const subscription = onRuntimeNotification({ "calendar.changed": () => void load() });
    return () => void subscription.then((unsubscribe) => unsubscribe());
  }, [visible, from, to]);
  return { data, error, load };
}

/** Reminders not ticked off, from any day. */
export function useReminders(visible: boolean): TimeBlock[] {
  const [list, setList] = useState<TimeBlock[]>([]);
  useEffect(() => {
    if (!visible) return;
    const load = () => void call("calendar.reminders", {}).then(setList, () => {});
    const subscription = onRuntimeNotification({ "calendar.changed": load });
    void subscription.then(load);
    return () => void subscription.then((unsubscribe) => unsubscribe());
  }, [visible]);
  return list;
}

/** Hours planned on a day: blocks and timed events; a reminder takes no time. */
export function hoursOn(data: CalendarRange | null, day: Date): number {
  const from = day.getTime(), to = addDays(day, 1).getTime();
  return busyHours([...(data?.blocks.filter((b) => !b.reminder) ?? []), ...(data?.events.filter((e) => !e.startDate) ?? [])].filter((e) => e.startAt < to && e.endAt > from).map((e) => ({ startAt: Math.max(e.startAt, from), endAt: Math.min(e.endAt, to) })));
}

/** A new block for a task, or an entry to open. */
export type Ask = { title: string } | { block: TimeBlock };

export function Calendar({ visible, deadlines, reminders, limit, ask, calm }: { visible: boolean; deadlines: Deadline[]; reminders: TimeBlock[]; limit: number; ask: Ask | null; calm: boolean }) {
  const now = useNow();
  const today = iso(new Date(now));
  const [anchor, setAnchor] = useState(() => new Date());
  const [single, setSingle] = useState(false);
  const [form, setForm] = useState<Form | null>(null);
  const start = single ? addDays(anchor, 0) : monday(anchor);
  const days = Array.from({ length: single ? 1 : 7 }, (_, i) => addDays(start, i));
  const { data, error, load } = useCalendar(visible, start.getTime(), addDays(start, days.length).getTime());
  const action = useAction();
  const body = useRef<HTMLDivElement>(null);
  const drag = useRef<{ block: TimeBlock; x: number; y: number; moved: boolean } | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const synced = useRef(false);
  const open = (b: TimeBlock) => { setAnchor(new Date(b.startAt)); setForm(formOf(b)); };
  // A task sent here from the list opens the form with its title.
  useEffect(() => { if (ask) "block" in ask ? open(ask.block) : setForm({ title: ask.title, category: "work", date: iso(new Date()), start: "09:00", end: "10:00" }); }, [ask]);
  // The day opens an hour before now, so the past is a scroll away and the evening fits below.
  useEffect(() => { if (visible) scroll.current!.scrollTop = (Math.min(Math.max(new Date().getHours() - 1, firstHour), lastHour) - firstHour) * hourPx; }, [visible]);
  // Events are refreshed once per visit; the owner can ask again with the button.
  useEffect(() => {
    if (!visible) synced.current = false;
    else if (!synced.current && data) {
      synced.current = true;
      void action.run(() => call("calendar.sync", {}));
    }
  }, [visible, data]);

  const save = (f: Form) => action.run(async () => {
    const startAt = instant(f.date, f.start);
    const saved = await call("calendar.saveBlock", { ...(f.id ? { id: f.id } : { reminder: f.reminder === true }), title: f.title, category: f.category, startAt, endAt: f.reminder ? startAt + reminderMs : instant(f.date, f.end), tz });
    if (!f.id && f.calendarId) {
      setForm(formOf(saved)); // saved already: if the calendar refuses, trying again must not add a second one
      await call("calendar.publish", { id: saved.id, calendarId: f.calendarId });
    }
    setForm(null);
    await load();
  });

  const drop = (event: ReactPointerEvent) => {
    const moving = drag.current;
    drag.current = null;
    if (!moving) return;
    if (!moving.moved) return setForm(formOf(moving.block));
    const columns = [...body.current!.querySelectorAll<HTMLElement>("[data-day]")];
    const column = columns.find((c) => { const r = c.getBoundingClientRect(); return event.clientX >= r.left && event.clientX < r.right; });
    if (!column) return;
    const shift = Math.round(((event.clientY - moving.y) / hourPx) * 4) * 15;
    const old = new Date(moving.block.startAt);
    const to = new Date(`${column.dataset["day"]}T00:00:00`);
    to.setHours(old.getHours(), old.getMinutes() + shift);
    const length = moving.block.endAt - moving.block.startAt;
    void action.run(async () => {
      await call("calendar.saveBlock", { id: moving.block.id, title: moving.block.title, category: moving.block.category, startAt: to.getTime(), endAt: to.getTime() + length, tz });
      await load();
    });
  };

  const last = addDays(start, 6);
  const label = single
    ? start.toLocaleDateString(locale(), { weekday: "short", day: "numeric", month: "short", year: "numeric" })
    : `${start.toLocaleDateString(locale(), start.getMonth() === last.getMonth() ? { day: "numeric" } : { day: "numeric", month: "short" })} – ${last.toLocaleDateString(locale(), { day: "numeric", month: "short", year: "numeric" })}`;
  const move = (n: number) => setAnchor(addDays(anchor, single ? n : 7 * n));
  const editing = [...(data?.blocks ?? []), ...reminders].find((b) => b.id === form?.id) ?? null;
  return (
    <>
      <div className="cal-bar">
        <IconButton icon="back" label={tr("Wcześniej", "Earlier")} onClick={() => move(-1)} />
        <button type="button" onClick={() => setAnchor(new Date())}>{tr("Dziś", "Today")}</button>
        <IconButton icon="forward" label={tr("Później", "Later")} onClick={() => move(1)} />
        <DatePick value={addDays(anchor, 0)} label={tr("Pokaż dzień", "Show day")} onPick={setAnchor}><Icon name="plan" />{label}</DatePick>
        <div className="switch" role="radiogroup" aria-label={tr("Zakres", "Range")}>
          {[false, true].map((one) => <button key={String(one)} type="button" role="radio" aria-checked={single === one} onClick={() => setSingle(one)}>{one ? tr("Dzień", "Day") : tr("Tydzień", "Week")}</button>)}
        </div>
        {data?.state.access === "granted" && <IconButton icon="refresh" label={tr("Synchronizuj", "Sync")} disabled={action.busy} onClick={() => void action.run(async () => { await call("calendar.sync", {}); await load(); })} />}
        <button type="button" aria-label={tr("Nowe przypomnienie", "New reminder")} title={tr("Nowe przypomnienie", "New reminder")} onClick={() => setForm({ title: "", category: "private", date: iso(new Date()), start: "09:00", end: "09:15", reminder: true })}><Icon name="bell" /><span>{tr("Nowe przypomnienie", "New reminder")}</span></button>
        <button type="button" className={calm && !form ? "primary" : ""} onClick={() => setForm({ title: "", category: "private", date: iso(days.find((d) => iso(d) === today) ?? start), start: "09:00", end: "10:00" })}><Icon name="plus" />{tr("Nowy blok", "New block")}</button>
      </div>
      <ErrorLine text={error ?? action.error} />
      {data?.state.error && <p className="error">{tr("Kalendarz macOS: ", "macOS Calendar: ")}{data.state.error}</p>}
      <div className="cal-work">
      {form && <BlockForm key={form.id ?? (form.reminder ? "reminder" : "block")} form={form} block={editing} state={data?.state ?? null} busy={action.busy} onChange={setForm} onSave={() => void save(form)} onClose={() => setForm(null)} onDone={async () => { await load(); setForm(null); }} />}
      <section className="cal lift" aria-label={tr("Kalendarz", "Calendar")}>
        <div ref={scroll} className="cal-scroll" role="group" aria-label={tr("Godziny", "Hours")} tabIndex={0}>
        <div className="cal-grid cal-head" style={{ gridTemplateColumns: `48px repeat(${days.length}, minmax(0, 1fr))` }}>
          <span />
          {days.map((d) => {
            const hours = hoursOn(data, d);
            const allDay = [
              ...deadlines.filter((x) => x.date === iso(d)).map((x) => ({ text: tr(`Termin: ${x.text}`, `Due: ${x.text}`), due: true })),
              ...(data?.events ?? []).filter((e) => e.startDate !== null && e.startDate <= iso(d) && iso(d) < e.endDate!).map((e) => ({ text: e.title, due: false })),
            ];
            // The head stays in view while the hours scroll, so in the week it must not grow over them.
            const cut = single || allDay.length <= 2 ? allDay.length : 1;
            const load = tr(`Zaplanowane ${hours.toLocaleString(locale(), { maximumFractionDigits: 1 })} h z ${limit} h${hours > limit ? ", ponad limit" : ""}`, `Planned: ${hours.toLocaleString(locale(), { maximumFractionDigits: 1 })} h of ${limit} h${hours > limit ? ", over the limit" : ""}`);
            return (
            <div key={iso(d)} data-today={iso(d) === today ? "" : undefined}>
              <strong>{d.toLocaleDateString(locale(), { weekday: "short", day: "numeric" })}</strong>
              <span className="meter" role="img" aria-label={load} title={load}><span data-high={hours > limit ? "" : undefined} style={{ width: `${Math.min(100, (100 * hours) / limit)}%` }} /></span>
              {allDay.slice(0, cut).map((x, i) => <span key={i} className="cal-all" data-due={x.due ? "" : undefined} title={x.text}>{x.due && <Icon name="tag" />}{x.text}</span>)}
              {cut < allDay.length && <button type="button" className="link cal-all" title={allDay.slice(cut).map((x) => x.text).join("\n")} onClick={() => { setAnchor(d); setSingle(true); }}>{tr("i jeszcze ", "and more: ")}{allDay.length - cut}</button>}
            </div>
            );
          })}
        </div>
        <div ref={body} className="cal-grid cal-body" style={{ gridTemplateColumns: `48px repeat(${days.length}, minmax(0, 1fr))`, height: (lastHour - firstHour) * hourPx }} onPointerUp={drop} onPointerMove={(e) => { const d = drag.current; if (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) d.moved = true; }}>
          <div className="cal-hours">{Array.from({ length: lastHour - firstHour }, (_, i) => <span key={i} style={{ top: i * hourPx }}>{firstHour + i}:00</span>)}</div>
          {days.map((d) => {
            const dayEnd = addDays(d, 1).getTime();
            const entries = lanes<{ startAt: number; endAt: number; block?: TimeBlock; event?: CalendarEvent }>([
              ...(data?.blocks ?? []).filter((b) => b.startAt < dayEnd && b.endAt > d.getTime()).map((block) => ({ startAt: block.startAt, endAt: block.endAt, block })),
              ...(data?.events ?? []).filter((e) => e.startDate === null && e.startAt < dayEnd && e.endAt > d.getTime()).map((event) => ({ startAt: event.startAt, endAt: event.endAt, event })),
            ]);
            return (
              <div key={iso(d)} className="cal-day" data-day={iso(d)} onClick={(e) => {
                if (e.target !== e.currentTarget) return;
                const hour = Math.floor((e.clientY - e.currentTarget.getBoundingClientRect().top) / hourPx) + firstHour;
                setForm({ title: "", category: "private", date: iso(d), start: `${String(hour).padStart(2, "0")}:00`, end: `${String(Math.min(hour + 1, 23)).padStart(2, "0")}:00` });
              }}>
                {iso(d) === today && <i className="cal-now" style={{ top: top(d, now) }} />}
                {entries.map(({ block, event, lane, lanes: count, startAt, endAt }) => {
                  const style = { top: top(d, startAt), height: Math.max(22, top(d, endAt) - top(d, startAt) - 2), left: `${(100 * lane) / count}%`, width: `calc(${100 / count}% - 2px)` };
                  const text = endAt - startAt < 45 * minute // one line fits
                    ? <strong>{block && mark(block)}{hhmm(startAt)} {block?.title ?? event!.title}</strong>
                    : <><strong>{block?.title ?? event!.title}</strong><small>{hhmm(startAt)}–{hhmm(endAt)}</small></>;
                  return block
                    ? <button key={block.id} type="button" className="cal-item" data-cat={block.category} data-conflict={block.conflict ? "" : undefined} data-reminder={block.reminder ? (block.reminder.doneAt === null && startAt <= now ? "due" : "") : undefined} data-done={block.reminder?.doneAt ? "" : undefined} style={style} title={block.title}
                        onPointerDown={(e) => { drag.current = { block, x: e.clientX, y: e.clientY, moved: false }; }}
                        onKeyDown={(e) => { if (e.key === "Enter") setForm(formOf(block)); }}>{text}</button>
                    : <div key={`${event!.calendarId}${event!.eventId}`} className="cal-item" data-cat={event!.category} data-external="" style={style} title={event!.title}>{text}</div>;
                })}
              </div>
            );
          })}
        </div>
        </div>
      </section>
      </div>
    </>
  );
}

function BlockForm({ form, block, state, busy, onChange, onSave, onClose, onDone }: {
  form: Form; block: TimeBlock | null; state: CalendarState | null; busy: boolean;
  onChange: (f: Form) => void; onSave: () => void; onClose: () => void; onDone: () => Promise<void>;
}) {
  const writable = state?.calendars.filter((c) => c.writable) ?? [];
  const [target, setTarget] = useState("");
  const remote = useAction();
  const calendarId = target || (writable.find((c) => c.category === form.category) ?? writable[0])?.id || "";
  const act = (work: () => Promise<unknown>) => void remote.run(async () => { await work(); await onDone(); });
  const day = new Date(`${form.date}T00:00:00`);
  return (
    <section className="cal-edit lift" aria-label={form.id ? tr("Zmiana wpisu", "Edit entry") : form.reminder ? tr("Nowe przypomnienie", "New reminder") : tr("Nowy blok", "New block")}>
      <form className="cal-form" onSubmit={(e) => { e.preventDefault(); onSave(); }}>
        <label className="wide">{tr("Nazwa", "Name")}<input autoFocus value={form.title} onChange={(e) => onChange({ ...form, title: e.target.value })} /></label>
        <label>{tr("Rodzaj", "Kind")}
          <select value={form.category} onChange={(e) => onChange({ ...form, category: e.target.value as BlockCategory })}>
            <option value="private">{categoryText.private}</option><option value="work">{categoryText.work}</option>
          </select>
        </label>
        <div className="field">{tr("Dzień", "Day")}
          <DatePick value={day} label={tr("Dzień", "Day")} onPick={(d) => onChange({ ...form, date: iso(d) })}>{day.toLocaleDateString(locale(), { weekday: "short", day: "numeric", month: "short", year: "numeric" })}</DatePick>
        </div>
        <label>{form.reminder ? tr("Godzina", "Time") : tr("Od", "From")}<input type="time" required value={form.start} onChange={(e) => onChange({ ...form, start: e.target.value })} /></label>
        {!form.reminder && <label>{tr("Do", "To")}<input type="time" required value={form.end} onChange={(e) => onChange({ ...form, end: e.target.value })} /></label>}
        {form.reminder && !form.id && writable.length > 0 && (
          <label className="wide">{tr("Powiadom też z kalendarza, gdy aplikacja jest zamknięta", "Also notify from the calendar when the app is closed")}
            <select value={form.calendarId ?? ""} onChange={(e) => onChange({ ...form, calendarId: e.target.value })}>
              <option value="">{tr("Nie, tylko Command Center", "No, only Command Center")}</option>{writable.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.account})</option>)}
            </select>
          </label>
        )}
        <div className="actions wide">
          <button type="submit" className="primary" disabled={busy || form.title.trim() === "" || (!form.reminder && form.end <= form.start)}>{tr("Zapisz", "Save")}</button>
          <button type="button" onClick={onClose}>{tr("Zamknij", "Close")}</button>
          {block?.reminder && <button type="button" disabled={remote.busy} onClick={() => act(() => call("calendar.setReminderDone", { id: block.id, done: block.reminder!.doneAt === null }))}>{block.reminder.doneAt === null ? tr("Zrobione", "Done") : tr("Przywróć", "Restore")}</button>}
          {block && <ConfirmButton label={tr("Usuń", "Remove")} confirm={block.published ? tr("Usunąć też z kalendarza?", "Delete it from the calendar too?") : tr("Na pewno usunąć?", "Really delete?")} onConfirm={() => act(() => call("calendar.deleteBlock", { id: block.id }))} />}
          {block && !block.published && writable.length > 0 && (
            <>
              <select aria-label={tr("Kalendarz", "Calendar")} value={calendarId} onChange={(e) => setTarget(e.target.value)}>{writable.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.account})</option>)}</select>
              <button type="button" disabled={remote.busy} onClick={() => act(() => call("calendar.publish", { id: block.id, calendarId }))}>{tr("Dodaj do kalendarza", "Add to calendar")}</button>
            </>
          )}
          {block?.published && !block.conflict && <button type="button" disabled={remote.busy} onClick={() => act(() => call("calendar.unpublish", { id: block.id }))}>{tr("Usuń z kalendarza", "Remove from calendar")}</button>}
        </div>
      </form>
      {block?.conflict && (
        <div className="proposal">
          <strong>{block.conflict.deleted ? tr("To wydarzenie usunięto z kalendarza", "This event was deleted from the calendar") : tr("W kalendarzu jest inna wersja", "The calendar has a different version")}</strong>
          {!block.conflict.deleted && <small>{block.conflict.title}, {new Date(block.conflict.startAt).toLocaleString(locale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}–{hhmm(block.conflict.endAt)}</small>}
          <div className="actions">
            <button type="button" onClick={() => act(() => call("calendar.resolve", { id: block.id, keep: "local" }))}>{block.conflict.deleted ? tr("Wyślij ponownie", "Send again") : tr("Zostaw moją", "Keep mine")}</button>
            <button type="button" onClick={() => act(() => call("calendar.resolve", { id: block.id, keep: "remote" }))}>{block.conflict.deleted ? tr("Usuń też blok", "Delete the block too") : tr("Weź z kalendarza", "Take the calendar's")}</button>
          </div>
        </div>
      )}
      <ErrorLine text={remote.error} />
    </section>
  );
}

export function CalendarSettings({ state, onChanged }: { state: CalendarState; onChanged: () => Promise<unknown> }) {
  const { busy, error, run } = useAction();
  const act = (work: () => Promise<unknown>) => void run(async () => { await work(); await onChanged(); });
  if (unasked(state)) return null;
  if (state.access !== "granted") {
    return (
      <section>
        <h2>{tr("Kalendarz macOS", "macOS Calendar")}</h2>
        <p className="hint">{state.access === "denied"
          ? tr("Dostęp jest wyłączony. Włącz go w Ustawienia systemowe → Prywatność i ochrona → Kalendarze.", "Access is turned off. Turn it on in System Settings → Privacy & Security → Calendars.")
          : tr("Pokaże wydarzenia z kont dodanych na tym Macu: iCloud, Google i firmowych. macOS zapyta o zgodę.", "Shows events from the accounts added on this Mac: iCloud, Google and work accounts. macOS will ask for permission.")}</p>
        {state.access !== "denied" && <div className="actions"><button type="button" className="primary" disabled={busy} onClick={() => act(() => call("calendar.connect", {}))}>{busy ? tr("Czekam na zgodę…", "Waiting for permission…") : tr("Połącz z kalendarzem", "Connect the calendar")}</button></div>}
        <ErrorLine text={error} />
      </section>
    );
  }
  const shown = state.calendars.filter((c) => c.selected).length;
  return (
    <section className="fold">
      <details>
        <summary>{tr("Kalendarze: ", "Calendars: ")}{shown} {tr("z", "of")} {state.calendars.length}</summary>
        <p className="hint">{tr("Konto Google albo firmowe dodasz w Ustawienia systemowe → Konta internetowe.", "Add a Google or work account in System Settings → Internet Accounts.")}</p>
        <div className="cal-account">
          {state.calendars.map((c) => (
            <div key={c.id} className="actions">
              <label><input type="checkbox" checked={c.selected} onChange={(e) => act(() => call("calendar.setSource", { id: c.id, selected: e.target.checked }))} /> {c.name}</label>
              <small>{c.account}{c.writable ? "" : tr(", tylko odczyt", ", read-only")}</small>
              <select aria-label={tr(`Rodzaj kalendarza ${c.name}`, `Kind of calendar ${c.name}`)} value={c.category} onChange={(e) => act(() => call("calendar.setSource", { id: c.id, category: e.target.value as BlockCategory }))}>
                <option value="private">{categoryText.private}</option><option value="work">{categoryText.work}</option>
              </select>
            </div>
          ))}
        </div>
        <ErrorLine text={error} />
      </details>
    </section>
  );
}

const allDay = (e: Entry) => "startDate" in e && e.startDate !== null;

/** The entries of one day on a line of its hours. */
export function DayStrip({ entries, day, now }: { entries: Entry[]; day: Date; now: number }) {
  // The strip runs over the same hours as the week view; built from the date, so a change of time does not shift it.
  const start = new Date(day.getFullYear(), day.getMonth(), day.getDate(), firstHour).getTime();
  const end = new Date(day.getFullYear(), day.getMonth(), day.getDate(), lastHour).getTime();
  const x = (at: number) => (100 * (Math.min(Math.max(at, start), end) - start)) / (end - start);
  const timed = lanes(entries.filter((e) => !allDay(e) && e.endAt > start && e.startAt < end));
  return (
    <>
      <div className="day-strip" role="img" aria-label={tr(`Oś dnia od ${firstHour}:00 do ${lastHour}:00, pozycje: ${timed.length}`, `Day timeline from ${firstHour}:00 to ${lastHour}:00, entries: ${timed.length}`)}>
        {timed.map((e) => (
          <i key={"id" in e ? e.id : e.eventId} data-cat={e.category} data-external={"eventId" in e ? "" : undefined} title={`${hhmm(e.startAt)}–${hhmm(e.endAt)} ${e.title}`}
            style={{ left: `${x(e.startAt)}%`, width: `${x(e.endAt) - x(e.startAt)}%`, top: `${(100 * e.lane) / e.lanes}%`, height: `${100 / e.lanes}%` }} />
        ))}
        {now > start && now < end && <b style={{ left: `${x(now)}%` }} />}
      </div>
      <div className="day-hours" aria-hidden="true">{[9, 12, 15, 18, 21].map((h) => <span key={h} style={{ left: `${(100 * (h - firstHour)) / (lastHour - firstHour)}%` }}>{h}</span>)}</div>
    </>
  );
}

/** The dashboard card: what is on today. */
export function TodayPlan({ visible }: { visible: boolean }) {
  const now = useNow();
  const day = addDays(new Date(now), 0); // follows the clock, as the app stays open over midnight
  const from = day.getTime();
  const { data, error } = useCalendar(visible, from, addDays(day, 1).getTime());
  // Nothing else asks the calendar after a start until the Plan screen is opened.
  const ask = visible && data !== null && unasked(data.state);
  useEffect(() => { if (ask) void call("calendar.sync", {}).catch(() => {}); }, [ask]);
  const entries = [...(data?.blocks ?? []), ...(data?.events ?? [])].sort((a, b) => a.startAt - b.startAt);
  if (!data && error) return <ErrorLine text={error} />;
  if (data && entries.length === 0) return <p className="empty">{unseen(data.state) ?? tr("Na dziś nic nie zaplanowano.", "Nothing is planned for today.")}</p>;
  const reminder = (e: (typeof entries)[number]) => ("reminder" in e ? e.reminder : null);
  /** A reminder is over when it is ticked off, not when its time has passed. */
  const over = (e: (typeof entries)[number]) => { const r = reminder(e); return r ? r.doneAt !== null : !allDay(e) && e.endAt <= now; };
  return (
    <>
      <DayStrip entries={entries} day={day} now={now} />
      <ul className="plain">
        {entries.map((e) => (
          <li key={"id" in e ? e.id : e.eventId} data-past={over(e) ? "" : undefined} aria-current={!allDay(e) && e.startAt <= now && now < e.endAt ? "time" : undefined}>
            <time>{allDay(e) ? tr("cały", "all day") : hhmm(e.startAt)}</time>{"reminder" in e && mark(e)}{e.title}
          </li>
        ))}
      </ul>
    </>
  );
}
