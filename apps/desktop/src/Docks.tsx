import { type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, useState } from "react";

export type Place = "side" | "bottom";
export interface Panel { id: "changes" | "tests" | "preview" | "git" | "details"; title: string; content: ReactNode }

const smallest = { side: 220, bottom: 120 };
/** What must stay for the conversation beside or above a panel. */
const reserved = { side: 380, bottom: 220 };

function stored(): { where: Record<Panel["id"], Place>; size: Partial<Record<Place, number>> } {
  const start = { where: { changes: "bottom" as Place, tests: "bottom" as Place, preview: "side" as Place, git: "bottom" as Place, details: "side" as Place }, size: {} };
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

/**
 * The panels of a run beside and below the conversation, as in an editor: a tab is dragged to the other place,
 * two panels in one place share it as tabs, and the edge toward the conversation changes its size.
 */
export function Docks({ panels, label, children }: { panels: Panel[]; label: string; children: ReactNode }) {
  const [layout, setLayout] = useState(stored);
  const [shown, setShown] = useState<Partial<Record<Place, Panel["id"]>>>({});
  const [dragged, setDragged] = useState<Panel["id"] | null>(null);
  const save = (change: (current: ReturnType<typeof stored>) => ReturnType<typeof stored>) => setLayout((current) => {
    const next = change(current);
    localStorage.setItem("docks", JSON.stringify(next));
    return next;
  });
  const move = (id: Panel["id"], place: Place) => {
    save((current) => ({ ...current, where: { ...current.where, [id]: place } }));
    setShown((current) => ({ ...current, [place]: id }));
  };
  /** `panel` is the dock being sized; the room for it is that of the element around it. */
  const resize = (place: Place, panel: HTMLElement, size: number) => {
    const around = panel.parentElement!.getBoundingClientRect();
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
        className={place === "side" ? "pane inspector dock" : "dock"} data-dock={place} data-target={dragged ? "" : undefined} style={style}
        aria-label={place === "side" ? "Panel boczny" : "Panel pod rozmową"}
      >
        <div
          className="splitter" role="separator" tabIndex={0} aria-orientation={place === "side" ? "vertical" : "horizontal"}
          aria-label="Zmień rozmiar panelu" onPointerDown={stretch(place)} onKeyDown={nudge(place)}
        />
        <div className="dock-tabs" role="tablist">
          {here.map((panel) => (
            <button
              key={panel.id} type="button" role="tab" aria-selected={panel === open} title="Przeciągnij na bok albo pod rozmowę (Shift i strzałka)"
              onPointerDown={grab(panel.id)}
              onClick={() => setShown((current) => ({ ...current, [place]: panel.id }))}
              onKeyDown={(event) => {
                if (!event.shiftKey || (event.key !== "ArrowRight" && event.key !== "ArrowDown")) return;
                event.preventDefault();
                move(panel.id, event.key === "ArrowRight" ? "side" : "bottom");
              }}
            >
              {panel.title}
            </button>
          ))}
        </div>
        {here.map((panel) => <div key={panel.id} role="tabpanel" aria-label={panel.title} className="pane-body" hidden={panel !== open}>{panel.content}</div>)}
        {here.length === 0 && <p className="dock-empty">Upuść tutaj</p>}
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
