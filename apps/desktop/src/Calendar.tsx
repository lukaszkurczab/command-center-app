import { type BlockCategory, type CalendarEvent, type CalendarRange, type CalendarState, type TimeBlock } from "@command-center/contracts";
import { busyHours } from "./overload.ts";
import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import { call, onRuntimeNotification } from "./api.ts";
import { lanes } from "./calendar-layout.ts";
import { ConfirmButton, ErrorLine, useAction } from "./ui.tsx";

const firstHour = 6;
const lastHour = 23;
const hourPx = 44;
const minute = 60_000;
const categoryText: Record<BlockCategory, string> = { private: "Prywatne", work: "Praca" };
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Calendar days are stepped with the date, never with 24 h, so a change of time does not shift them. */
const addDays = (day: Date, n: number) => new Date(day.getFullYear(), day.getMonth(), day.getDate() + n);
const monday = (day: Date) => addDays(day, -((day.getDay() + 6) % 7));
const iso = (day: Date) => `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
const hhmm = (at: number) => new Date(at).toTimeString().slice(0, 5);
const instant = (date: string, time: string) => new Date(`${date}T${time}:00`).getTime();
const top = (day: Date, at: number) => {
  const date = new Date(at);
  const hours = at < day.getTime() ? 0 : iso(date) !== iso(day) ? 24 : date.getHours() + date.getMinutes() / 60;
  return (Math.min(Math.max(hours, firstHour), lastHour) - firstHour) * hourPx;
};

export interface Deadline { date: string; text: string }
interface Form { id?: string; title: string; category: BlockCategory; date: string; start: string; end: string }
const formOf = (b: TimeBlock): Form => ({ id: b.id, title: b.title, category: b.category, date: iso(new Date(b.startAt)), start: hhmm(b.startAt), end: hhmm(b.endAt) });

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

export function Calendar({ visible, deadlines, add }: { visible: boolean; deadlines: Deadline[]; add?: { title: string } | null }) {
  const [anchor, setAnchor] = useState(() => new Date());
  const [single, setSingle] = useState(false);
  const [form, setForm] = useState<Form | null>(null);
  const start = single ? addDays(anchor, 0) : monday(anchor);
  const days = Array.from({ length: single ? 1 : 7 }, (_, i) => addDays(start, i));
  const { data, error, load } = useCalendar(visible, start.getTime(), addDays(start, days.length).getTime());
  const action = useAction();
  const body = useRef<HTMLDivElement>(null);
  const drag = useRef<{ block: TimeBlock; x: number; y: number; moved: boolean } | null>(null);
  const synced = useRef(false);
  // A task sent here from the list opens the form with its title.
  useEffect(() => { if (add) setForm({ title: add.title, category: "work", date: iso(new Date()), start: "09:00", end: "10:00" }); }, [add]);
  const [limit, setLimit] = useState(8);
  useEffect(() => { if (visible) void call("settings.get", {}).then((s) => setLimit(s.dayLimitHours), () => {}); }, [visible]);
  // Events are refreshed once per visit; the owner can ask again with the button.
  useEffect(() => {
    if (!visible) synced.current = false;
    else if (!synced.current && data) {
      synced.current = true;
      void action.run(() => call("calendar.sync", {}));
    }
  }, [visible, data]);

  const save = (f: Form) => action.run(async () => {
    await call("calendar.saveBlock", { ...(f.id ? { id: f.id } : {}), title: f.title, category: f.category, startAt: instant(f.date, f.start), endAt: instant(f.date, f.end), tz });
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

  const label = single
    ? start.toLocaleDateString("pl-PL", { weekday: "long", day: "numeric", month: "long" })
    : `${start.toLocaleDateString("pl-PL", { day: "numeric", month: "short" })} – ${addDays(start, 6).toLocaleDateString("pl-PL", { day: "numeric", month: "short", year: "numeric" })}`;
  const move = (n: number) => setAnchor(addDays(anchor, single ? n : 7 * n));
  const editing = data?.blocks.find((b) => b.id === form?.id) ?? null;

  return (
    <>
      <div className="cal-bar">
        <button type="button" aria-label="Wcześniej" onClick={() => move(-1)}>‹</button>
        <button type="button" onClick={() => setAnchor(new Date())}>Dziś</button>
        <button type="button" aria-label="Później" onClick={() => move(1)}>›</button>
        <strong>{label}</strong>
        <button type="button" aria-pressed={single} onClick={() => setSingle(!single)}>{single ? "Tydzień" : "Dzień"}</button>
        {data?.state.access === "granted" && <button type="button" disabled={action.busy} onClick={() => void action.run(async () => { await call("calendar.sync", {}); await load(); })}>Synchronizuj</button>}
        <button type="button" className="primary" onClick={() => setForm({ title: "", category: "private", date: iso(days.find((d) => iso(d) === iso(new Date())) ?? start), start: "09:00", end: "10:00" })}>Nowy blok</button>
      </div>
      <ErrorLine text={error ?? action.error} />
      {days.flatMap((day) => {
        const from = day.getTime(), to = addDays(day, 1).getTime();
        const entries = [...(data?.blocks ?? []), ...(data?.events.filter((e) => !e.startDate) ?? [])].filter((e) => e.startAt < to && e.endAt > from).map((e) => ({ startAt: Math.max(e.startAt, from), endAt: Math.min(e.endAt, to) }));
        const hours = busyHours(entries);
        return hours > limit && from >= new Date().setHours(0, 0, 0, 0) ? [<p key={from} className="status" data-tone="wait">{day.toLocaleDateString("pl-PL", { weekday: "long" })}: zaplanowane {hours.toLocaleString("pl-PL", { maximumFractionDigits: 1 })} h, ponad limit {limit} h.</p>] : [];
      })}
      {data?.state.error && <p className="error">Kalendarz macOS: {data.state.error}</p>}
      {form && <BlockForm form={form} block={editing} state={data?.state ?? null} busy={action.busy} onChange={setForm} onSave={() => void save(form)} onClose={() => setForm(null)} onDone={async () => { await load(); setForm(null); }} />}
      <section className="cal">
        <div className="cal-grid cal-head" style={{ gridTemplateColumns: `44px repeat(${days.length}, minmax(0, 1fr))` }}>
          <span />
          {days.map((d) => (
            <div key={iso(d)} data-today={iso(d) === iso(new Date()) ? "" : undefined}>
              <strong>{d.toLocaleDateString("pl-PL", { weekday: "short", day: "numeric" })}</strong>
              {deadlines.filter((x) => x.date === iso(d)).map((x) => <span key={x.text} className="cal-all" data-kind="deadline" title={x.text}>Termin: {x.text}</span>)}
              {data?.events.filter((e) => e.startDate !== null && e.startDate <= iso(d) && iso(d) < e.endDate!).map((e) => <span key={e.eventId} className="cal-all" data-cat={e.category} title={e.title}>{e.title}</span>)}
            </div>
          ))}
        </div>
        <div ref={body} className="cal-grid cal-body" style={{ gridTemplateColumns: `44px repeat(${days.length}, minmax(0, 1fr))`, height: (lastHour - firstHour) * hourPx }} onPointerUp={drop} onPointerMove={(e) => { const d = drag.current; if (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) d.moved = true; }}>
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
                {entries.map(({ block, event, lane, lanes: count, startAt, endAt }) => {
                  const style = { top: top(d, startAt), height: Math.max(20, top(d, endAt) - top(d, startAt) - 2), left: `${(100 * lane) / count}%`, width: `calc(${100 / count}% - 2px)` };
                  const text = <><strong>{block?.title ?? event!.title}</strong><small>{hhmm(startAt)}–{hhmm(endAt)}</small></>;
                  return block
                    ? <button key={block.id} type="button" className="cal-item" data-cat={block.category} data-conflict={block.conflict ? "" : undefined} style={style} title={block.title}
                        onPointerDown={(e) => { drag.current = { block, x: e.clientX, y: e.clientY, moved: false }; }}
                        onKeyDown={(e) => { if (e.key === "Enter") setForm(formOf(block)); }}>{text}</button>
                    : <div key={`${event!.calendarId}${event!.eventId}`} className="cal-item" data-cat={event!.category} data-external="" style={style} title={event!.title}>{text}</div>;
                })}
              </div>
            );
          })}
        </div>
      </section>
      <Suggest day={single ? start : days.find((d) => iso(d) === iso(new Date())) ?? start} onAdded={load} />
      {data && <CalendarSettings state={data.state} onChanged={load} />}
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
  return (
    <section>
      <form className="cal-form" onSubmit={(e) => { e.preventDefault(); onSave(); }}>
        <label className="wide">Nazwa<input autoFocus value={form.title} onChange={(e) => onChange({ ...form, title: e.target.value })} /></label>
        <label>Rodzaj
          <select value={form.category} onChange={(e) => onChange({ ...form, category: e.target.value as BlockCategory })}>
            <option value="private">{categoryText.private}</option><option value="work">{categoryText.work}</option>
          </select>
        </label>
        <label>Dzień<input type="date" required value={form.date} onChange={(e) => onChange({ ...form, date: e.target.value })} /></label>
        <label>Od<input type="time" required value={form.start} onChange={(e) => onChange({ ...form, start: e.target.value })} /></label>
        <label>Do<input type="time" required value={form.end} onChange={(e) => onChange({ ...form, end: e.target.value })} /></label>
        <div className="actions wide">
          <button type="submit" className="primary" disabled={busy || form.title.trim() === "" || form.end <= form.start}>Zapisz</button>
          <button type="button" onClick={onClose}>Zamknij</button>
          {block && <ConfirmButton label="Usuń" confirm={block.published ? "Usunąć też z kalendarza?" : "Na pewno usunąć?"} onConfirm={() => act(() => call("calendar.deleteBlock", { id: block.id }))} />}
          {block && !block.published && writable.length > 0 && (
            <>
              <select aria-label="Kalendarz" value={calendarId} onChange={(e) => setTarget(e.target.value)}>{writable.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.account})</option>)}</select>
              <button type="button" disabled={remote.busy} onClick={() => act(() => call("calendar.publish", { id: block.id, calendarId }))}>Dodaj do kalendarza</button>
            </>
          )}
          {block?.published && !block.conflict && <button type="button" disabled={remote.busy} onClick={() => act(() => call("calendar.unpublish", { id: block.id }))}>Usuń z kalendarza</button>}
        </div>
      </form>
      {block?.conflict && (
        <div className="proposal">
          <strong>{block.conflict.deleted ? "To wydarzenie usunięto z kalendarza" : "W kalendarzu jest inna wersja"}</strong>
          {!block.conflict.deleted && <small>{block.conflict.title}, {new Date(block.conflict.startAt).toLocaleString("pl-PL", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}–{hhmm(block.conflict.endAt)}</small>}
          <div className="actions">
            <button type="button" onClick={() => act(() => call("calendar.resolve", { id: block.id, keep: "local" }))}>{block.conflict.deleted ? "Wyślij ponownie" : "Zostaw moją"}</button>
            <button type="button" onClick={() => act(() => call("calendar.resolve", { id: block.id, keep: "remote" }))}>{block.conflict.deleted ? "Usuń też blok" : "Weź z kalendarza"}</button>
          </div>
        </div>
      )}
      <ErrorLine text={remote.error} />
    </section>
  );
}

function Suggest({ day, onAdded }: { day: Date; onAdded: () => Promise<unknown> }) {
  const [wish, setWish] = useState("");
  const [proposals, setProposals] = useState<{ title: string; category: BlockCategory; startAt: number; endAt: number }[] | null>(null);
  const { busy, error, run } = useAction();
  useEffect(() => setProposals(null), [day.getTime()]);
  const ask = () => run(async () => {
    const from = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 8).getTime();
    const to = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 22).getTime();
    // Today, only the hours still ahead are planned.
    const now = Math.ceil(Date.now() / (15 * minute)) * 15 * minute;
    setProposals(await call("calendar.suggest", { from: Math.max(from, Math.min(now, to - 15 * minute)), to, wish }));
  });
  return (
    <section>
      <h2>Propozycja modelu Qwen: {day.toLocaleDateString("pl-PL", { weekday: "long", day: "numeric", month: "long" })}</h2>
      <div className="assist">
        <input aria-label="Czego chcesz od tego dnia" placeholder="Np. dwie godziny nad projektem, siłownia wieczorem" value={wish} onChange={(e) => setWish(e.target.value)} />
        <button type="button" disabled={busy} onClick={() => void ask()}>{busy ? "Układam…" : "Zaproponuj"}</button>
      </div>
      <ErrorLine text={error} />
      {proposals?.length === 0 && <p className="hint">Model nie znalazł sensownego układu. Napisz konkretniej, czego chcesz.</p>}
      <ul className="tasks">
        {proposals?.map((p) => (
          <li key={p.startAt}>
            <div>{p.title}<small>{hhmm(p.startAt)}–{hhmm(p.endAt)}, {categoryText[p.category]}</small></div>
            <button type="button" onClick={() => void run(async () => { await call("calendar.saveBlock", { ...p, tz }); setProposals((list) => list!.filter((x) => x !== p)); await onAdded(); })}>Dodaj</button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function CalendarSettings({ state, onChanged }: { state: CalendarState; onChanged: () => Promise<unknown> }) {
  const { busy, error, run } = useAction();
  const act = (work: () => Promise<unknown>) => void run(async () => { await work(); await onChanged(); });
  if (state.access !== "granted") {
    return (
      <section>
        <h2>Kalendarz macOS</h2>
        <p className="hint">{state.access === "denied"
          ? "Dostęp jest wyłączony. Włącz go w Ustawienia systemowe → Prywatność i ochrona → Kalendarze."
          : "Pokaże wydarzenia z kont dodanych na tym Macu: iCloud, Google i firmowych. macOS zapyta o zgodę."}</p>
        {state.access !== "denied" && <div className="actions"><button type="button" className="primary" disabled={busy} onClick={() => act(() => call("calendar.connect", {}))}>{busy ? "Czekam na zgodę…" : "Połącz z kalendarzem"}</button></div>}
        <ErrorLine text={error} />
      </section>
    );
  }
  const shown = state.calendars.filter((c) => c.selected).length;
  return (
    <section className="fold">
      <details>
        <summary>Kalendarze: {shown} z {state.calendars.length}</summary>
        <p className="hint">Konto Google albo firmowe dodasz w Ustawienia systemowe → Konta internetowe.</p>
        <div className="cal-account">
          {state.calendars.map((c) => (
            <div key={c.id} className="actions">
              <label><input type="checkbox" checked={c.selected} onChange={(e) => act(() => call("calendar.setSource", { id: c.id, selected: e.target.checked }))} /> {c.name}</label>
              <small>{c.account}{c.writable ? "" : ", tylko odczyt"}</small>
              <select aria-label={`Rodzaj kalendarza ${c.name}`} value={c.category} onChange={(e) => act(() => call("calendar.setSource", { id: c.id, category: e.target.value as BlockCategory }))}>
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

/** The dashboard card: what is on today. */
export function TodayPlan({ visible }: { visible: boolean }) {
  const [day] = useState(() => new Date());
  const from = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  const { data } = useCalendar(visible, from, addDays(day, 1).getTime());
  const entries = [...(data?.blocks ?? []), ...(data?.events ?? [])].sort((a, b) => a.startAt - b.startAt);
  if (data && entries.length === 0) return <p className="hint">Na dziś nic nie zaplanowano.</p>;
  return <ul className="plain">{entries.map((e) => <li key={"id" in e ? e.id : e.eventId}><time>{"startDate" in e && e.startDate ? "cały" : hhmm(e.startAt)}</time>{e.title}</li>)}</ul>;
}
