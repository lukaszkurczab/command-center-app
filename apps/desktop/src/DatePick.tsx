import { locale, tr } from "@command-center/contracts";
import { type KeyboardEvent, type ReactNode, type ToggleEvent, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { addDays, addMonths, iso, monday } from "./calendar-layout.ts";

const months = Array.from({ length: 12 }, (_, i) => new Date(2026, i, 1).toLocaleDateString(locale(), { month: "short" }));
const weekdays = [tr("pn", "Mo"), tr("wt", "Tu"), tr("śr", "We"), tr("cz", "Th"), tr("pt", "Fr"), tr("so", "Sa"), tr("nd", "Su")];
/** The size set in styles.css, needed before the popover is drawn. */
const size = { width: 296, height: 408 };

/** A button that opens a calendar in the app's own look: any day of the year is two clicks away, another year one more. */
export function DatePick({ value, label, children, onPick }: { value: Date; label: string; children: ReactNode; onPick: (day: Date) => void }) {
  const [shown, setShown] = useState(value);
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const focusDay = () => popover.current!.querySelector<HTMLElement>(".date-days [tabindex='0']")!.focus();
  const place = (event: ToggleEvent) => {
    if (event.newState !== "open") return;
    setShown(value);
    const at = button.current!.getBoundingClientRect();
    popover.current!.style.left = `${Math.max(8, Math.min(at.left, document.documentElement.clientWidth - size.width - 8))}px`;
    popover.current!.style.top = `${Math.max(8, Math.min(at.bottom + 4, window.innerHeight - size.height - 8))}px`;
  };
  const pick = (day: Date) => {
    popover.current!.hidePopover();
    onPick(day);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const page = event.shiftKey ? 12 : 1;
    const to = {
      ArrowLeft: () => addDays(shown, -1), ArrowRight: () => addDays(shown, 1), ArrowUp: () => addDays(shown, -7), ArrowDown: () => addDays(shown, 7),
      PageUp: () => addMonths(shown, -page), PageDown: () => addMonths(shown, page),
    }[event.key];
    if (!to) return;
    event.preventDefault();
    flushSync(() => setShown(to()));
    focusDay();
  };
  const first = monday(new Date(shown.getFullYear(), shown.getMonth(), 1));
  return (
    <>
      <button ref={button} type="button" className="date-pick" popoverTarget={id} aria-haspopup="dialog" aria-label={`${label}: ${value.toLocaleDateString(locale(), { day: "numeric", month: "long", year: "numeric" })}`}>{children}</button>
      <div className="date-pop" id={id} ref={popover} popover="auto" role="dialog" aria-label={label} onBeforeToggle={place} onToggle={(event) => { if (event.newState === "open") focusDay(); }}>
        <div className="date-year">
          <button type="button" className="icon-only" aria-label={tr("Rok wcześniej", "Previous year")} onClick={() => setShown(addMonths(shown, -12))}>‹</button>
          <strong aria-live="polite">{shown.getFullYear()}</strong>
          <button type="button" className="icon-only" aria-label={tr("Rok później", "Next year")} onClick={() => setShown(addMonths(shown, 12))}>›</button>
          <button type="button" onClick={() => pick(addDays(new Date(), 0))}>{tr("Dziś", "Today")}</button>
        </div>
        <div className="date-months">
          {months.map((name, i) => <button key={name} type="button" aria-pressed={i === shown.getMonth()} onClick={() => setShown(addMonths(shown, i - shown.getMonth()))}>{name}</button>)}
        </div>
        <div className="date-days" onKeyDown={onKeyDown}>
          {weekdays.map((name) => <span key={name} aria-hidden="true">{name}</span>)}
          {Array.from({ length: 42 }, (_, i) => addDays(first, i)).map((day) => (
            <button key={iso(day)} type="button" tabIndex={iso(day) === iso(shown) ? 0 : -1} aria-pressed={iso(day) === iso(value)}
              aria-label={day.toLocaleDateString(locale(), { weekday: "long", day: "numeric", month: "long", year: "numeric" })}
              data-out={day.getMonth() === shown.getMonth() ? undefined : ""} data-today={iso(day) === iso(new Date()) ? "" : undefined} onClick={() => pick(day)}>{day.getDate()}</button>
          ))}
        </div>
      </div>
    </>
  );
}
