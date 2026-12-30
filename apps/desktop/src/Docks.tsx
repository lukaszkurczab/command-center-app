import { tr } from "@command-center/contracts";
import { type ButtonHTMLAttributes, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { fitting } from "./fitting.ts";
import { Icon } from "./Icons.tsx";

export type Place = "side" | "bottom";
/** The content of a `lazy` panel exists only while its tab is open. */
export interface Panel { id: "changes" | "tests" | "ios" | "browser" | "shots" | "git" | "details"; title: string; content: ReactNode; lazy?: true }

const smallest = { side: 220, bottom: 120 };
/** What must stay for the conversation beside or above a panel. */
const reserved = { side: 380, bottom: 220 };

function stored(): { where: Record<Panel["id"], Place>; size: Partial<Record<Place, number>> } {
  const start = { where: { changes: "bottom" as Place, tests: "bottom" as Place, ios: "side" as Place, browser: "side" as Place, shots: "side" as Place, git: "bottom" as Place, details: "side" as Place }, size: {} };
  try {
    const saved = JSON.parse(localStorage.getItem("docks") ?? "{}") as Partial<typeof start>;
    return { where: { ...start.where, ...saved.where }, size: { ...saved.size } };
  } catch {
    return start;
  }
}

/** Follows the pointer until it is let go, also outside the element it started on. */
export function follow(move: (event: PointerEvent) => void, end: (event: PointerEvent | null) => void) {
  const stop = (event: PointerEvent) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", stop);
    window.removeEventListener("pointercancel", stop);
    end(event.type === "pointerup" ? event : null);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", stop);
  window.addEventListener("pointercancel", stop);
}

/** Room for the "more" button, as wide as `.dock-more` in the styles. */
const moreWidth = 36;

/** One row of tabs; those that do not fit wait in a menu at its end, as in a browser's developer tools. */
function Tabs({ panels, open, onShow, tab }: { panels: Panel[]; open: Panel | undefined; onShow: (id: Panel["id"]) => void; tab: (panel: Panel) => ButtonHTMLAttributes<HTMLButtonElement> }) {
  const row = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const [, setRoom] = useState(0);
  const [inRow, setInRow] = useState<string | null>(null);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      setRoom(entry!.contentRect.width);
      menu.current?.hidePopover(); // it would stay where the button was
    });
    observer.observe(row.current!);
    return () => observer.disconnect();
  }, []);
  // After every render: a title may have changed its width as well.
  useLayoutEffect(() => {
    const room = row.current!.clientWidth;
    if (room === 0) return; // the whole view is hidden
    const widths = [...row.current!.querySelectorAll("[role='tab']")].map((element) => element.getBoundingClientRect().width);
    setInRow(fitting(widths, room, panels.findIndex((p) => p === open), moreWidth).map((i) => panels[i]!.id).join(" "));
  });
  const hidden = inRow === null ? [] : panels.filter((p) => !inRow.split(" ").includes(p.id));
  /** Under the button, its right edge in line with it. */
  const place = () => {
    const button = row.current!.querySelector(".dock-more")!.getBoundingClientRect();
    menu.current!.style.top = `${button.bottom + 4}px`;
    menu.current!.style.right = `${Math.max(8, document.documentElement.clientWidth - button.right + 4)}px`;
  };
  return (
    <>
      <div className="dock-tabs" ref={row}>
        <div role="tablist">
          {panels.map((panel) => (
            <button key={panel.id} type="button" role="tab" aria-selected={panel === open} data-out={hidden.includes(panel) ? "" : undefined} {...tab(panel)}>{panel.title}</button>
          ))}
        </div>
        {hidden.length > 0 && <button type="button" className="dock-more" popoverTarget={menuId} aria-label={tr("Więcej zakładek", "More tabs")} title={tr("Więcej zakładek", "More tabs")}><Icon name="more" /></button>}
      </div>
      {hidden.length > 0 && (
        <div className="dock-menu" id={menuId} ref={menu} popover="auto" role="group" aria-label={tr("Więcej zakładek", "More tabs")} onBeforeToggle={place}>
          {hidden.map((panel) => <button key={panel.id} type="button" onClick={() => { menu.current!.hidePopover(); onShow(panel.id); }}>{panel.title}</button>)}
        </div>
      )}
    </>
  );
}

/**
 * The panels of a run beside and below the conversation, as in an editor: a tab is dragged to the other place,
 * two panels in one place share it as tabs, and the edge toward the conversation changes its size.
 */
export function Docks({ panels, label, children }: { panels: Panel[]; label: string; children: ReactNode }) {
  const [layout, setLayout] = useState(stored);
  const [shown, setShown] = useState<Partial<Record<Place, string>>>(() => ({ side: localStorage.getItem("docks-side") ?? "ios" }));
  /** The panel below gives its height to the conversation until the owner asks for it: by its tab or its edge. */
  const [raised, setRaised] = useState(false);
  const [dragged, setDragged] = useState<Panel["id"] | null>(null);
  const save = (change: (current: ReturnType<typeof stored>) => ReturnType<typeof stored>) => setLayout((current) => {
    const next = change(current);
    localStorage.setItem("docks", JSON.stringify(next));
    return next;
  });
  /** The tab open beside the conversation is remembered, so every run opens on the same one. */
  const show = (id: Panel["id"], place: Place) => {
    if (place === "side") localStorage.setItem("docks-side", id);
    setShown((current) => ({ ...current, [place]: id }));
  };
  const pick = (id: Panel["id"], place: Place, open: Panel | undefined) => {
    if (place === "bottom") setRaised((up) => id !== open?.id || !up);
    show(id, place);
  };
  const move = (id: Panel["id"], place: Place) => {
    save((current) => ({ ...current, where: { ...current.where, [id]: place } }));
    show(id, place);
  };
  /** `panel` is the dock being sized; the room for it is that of the element around it. */
  const resize = (place: Place, panel: HTMLElement, size: number) => {
    const around = panel.parentElement!.getBoundingClientRect();
    if (place === "bottom") setRaised(true);
    const largest = (place === "side" ? around.width : around.height) - reserved[place];
    save((current) => ({ ...current, size: { ...current.size, [place]: Math.round(Math.max(smallest[place], Math.min(largest, size))) } }));
  };

  const grab = (id: Panel["id"]) => (down: ReactPointerEvent) => {
    if (down.button !== 0) return;
    down.preventDefault(); // no text selection while dragging
    let moved = false;
    follow(
      (event) => {
        if (!moved && Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) > 6) {
          moved = true;
          setDragged(id);
        }
      },
      (up) => {
        setDragged(null);
        const place = moved && up ? document.elementFromPoint(up.clientX, up.clientY)?.closest<HTMLElement>("[data-dock]")?.dataset["dock"] : undefined;
        if (place === "side" || place === "bottom") move(id, place);
      },
    );
  };

  const stretch = (place: Place) => (down: ReactPointerEvent<HTMLDivElement>) => {
    down.preventDefault();
    const panel = down.currentTarget.parentElement!;
    const box = panel.getBoundingClientRect();
    follow((event) => resize(place, panel, place === "side" ? box.right - event.clientX : box.bottom - event.clientY), () => {});
  };

  const nudge = (place: Place) => (event: KeyboardEvent<HTMLDivElement>) => {
    const step = { side: { ArrowLeft: 24, ArrowRight: -24 }, bottom: { ArrowUp: 24, ArrowDown: -24 } }[place] as Record<string, number>;
    const by = step[event.key];
    if (by === undefined) return;
    event.preventDefault();
    const panel = event.currentTarget.parentElement!;
    const box = panel.getBoundingClientRect();
    resize(place, panel, (place === "side" ? box.width : box.height) + by);
  };

  const dock = (place: Place) => {
    const here = panels.filter((p) => layout.where[p.id] === place);
    if (here.length === 0 && !dragged) return null;
    const open = here.find((p) => p.id === shown[place]) ?? here[0];
    const size = layout.size[place];
    const style: CSSProperties = size === undefined ? {} : place === "side" ? { width: size } : { height: size };
    const Element = place === "side" ? "aside" : "div";
    return (
      <Element
        className={place === "side" ? "pane inspector dock lift" : "dock"} data-dock={place} data-raised={place === "bottom" && raised ? "" : undefined} data-target={dragged ? "" : undefined} style={style}
        aria-label={place === "side" ? tr("Panel boczny", "Side panel") : tr("Panel pod rozmową", "Panel below the conversation")}
      >
        <div
          className="splitter" role="separator" tabIndex={0} aria-orientation={place === "side" ? "vertical" : "horizontal"}
          aria-label={tr("Zmień rozmiar panelu", "Resize the panel")} onPointerDown={stretch(place)} onKeyDown={nudge(place)}
        />
        <Tabs
          panels={here} open={open} onShow={(id) => pick(id, place, open)}
          tab={(panel) => ({
            title: tr(`Przeciągnij na bok albo pod rozmowę (Shift i strzałka)${place === "bottom" ? ". Kliknięcie otwartej zakładki powiększa i zmniejsza panel." : ""}`, `Drag to the side or below the conversation (Shift and an arrow)${place === "bottom" ? ". Clicking the open tab makes the panel larger and smaller." : ""}`),
            onPointerDown: grab(panel.id),
            onClick: () => pick(panel.id, place, open),
            onKeyDown: (event) => {
              if (!event.shiftKey || (event.key !== "ArrowRight" && event.key !== "ArrowDown")) return;
              event.preventDefault();
              move(panel.id, event.key === "ArrowRight" ? "side" : "bottom");
            },
          })}
        />
        {here.map((panel) => <div key={panel.id} role="tabpanel" aria-label={panel.title} className="pane-body" hidden={panel !== open}>{(panel === open || !panel.lazy) && panel.content}</div>)}
        {here.length === 0 && <p className="dock-empty">{tr("Upuść tutaj", "Drop here")}</p>}
      </Element>
    );
  };

  return (
    <>
      <section className="pane center" aria-label={label}>
        {children}
        {dock("bottom")}
      </section>
      {dock("side")}
    </>
  );
}
