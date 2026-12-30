import { tr } from "@command-center/contracts";
import { type PointerEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

/** A drawing that can be scrolled, dragged and zoomed with the wheel. `selected` is the element id kept in sight next to the panel. */
export function Canvas({ size, selected, panelOpen, legend, children }: { size: { width: number; height: number }; selected: string | null; panelOpen: boolean; legend: ReactNode; children: ReactNode }) {
  const scroll = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(size);
  const [zoom, setZoom] = useState<number | null>(null); // null: fitted to the window
  useEffect(() => {
    const watch = new ResizeObserver(([entry]) => {
      const { width, height } = entry!.contentRect;
      if (width > 0) setRoom({ width, height }); // 0: another view is open
    });
    watch.observe(scroll.current!);
    return () => watch.disconnect();
  }, []);
  useEffect(() => { if (selected) document.getElementById(selected)?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [selected]);
  // Below 85% the captions are too small to read, so a small window scrolls instead.
  const scale = zoom ?? Math.min(1.25, Math.max(0.85, Math.min(room.width / size.width, room.height / size.height)));
  const [width, height] = [size.width * scale, size.height * scale];
  const limit = (value: number) => Math.min(1.6, Math.max(0.3, value));
  const step = (by: number) => setZoom(limit(scale + by));
  const drawn = useRef(scale);
  const under = useRef<{ x: number; y: number; left: number; top: number } | null>(null); // the point of the drawing under the pointer
  const wheel = useRef<(event: WheelEvent) => void>(null);
  wheel.current = (event) => {
    // Sideways, also with Shift, is still scrolling. A pinch on the trackpad comes as a wheel with ctrlKey.
    if (!event.ctrlKey && (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY))) return;
    event.preventDefault();
    const area = scroll.current!;
    const box = area.getBoundingClientRect();
    const [x, y] = [event.clientX - box.left, event.clientY - box.top];
    const at = drawn.current;
    const [left, top] = [Math.max(0, (room.width - size.width * at) / 2), Math.max(0, (room.height - size.height * at) / 2)];
    under.current ??= { x: (area.scrollLeft + x - left) / at, y: (area.scrollTop + y - top) / at, left: x, top: y };
    const by = Math.max(-60, Math.min(60, event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY));
    setZoom((now) => limit((now ?? scale) * Math.exp(-by * (event.ctrlKey ? 0.01 : 0.003))));
  };
  useEffect(() => {
    // React listens to the wheel passively, which would not let the page keep still.
    const listen = (event: WheelEvent) => wheel.current!(event);
    const area = scroll.current!;
    area.addEventListener("wheel", listen, { passive: false });
    return () => area.removeEventListener("wheel", listen);
  }, []);
  useLayoutEffect(() => {
    drawn.current = scale;
    const point = under.current;
    under.current = null;
    if (!point) return;
    scroll.current!.scrollLeft = point.x * scale + Math.max(0, (room.width - width) / 2) - point.left;
    scroll.current!.scrollTop = point.y * scale + Math.max(0, (room.height - height) / 2) - point.top;
  });
  const pan = (event: PointerEvent<HTMLDivElement>) => { if (event.buttons === 1) scroll.current!.scrollBy(-event.movementX, -event.movementY); };
  return (
    <>
      <div className="wf-scroll" ref={scroll} data-panel={panelOpen ? "" : undefined} onPointerMove={pan}>
        {/* The panel lies over the canvas; the extra width lets the last steps scroll out from under it. */}
        <div className="wf-space" style={{ width: `calc(${Math.max(width, room.width)}px + ${panelOpen ? "var(--panel-width)" : "0px"})`, height: Math.max(height, room.height) }}>
          <div className="wf-stage" style={{ ...size, transform: `scale(${scale})`, left: Math.max(0, (room.width - width) / 2), top: Math.max(0, (room.height - height) / 2) }}>
            {children}
          </div>
        </div>
      </div>
      <div className="wf-tools">
        <button type="button" aria-label={tr("Pomniejsz", "Zoom out")} title={tr("Pomniejsz", "Zoom out")} onClick={() => step(-0.15)}>−</button>
        <button type="button" aria-label={tr("Powiększ", "Zoom in")} title={tr("Powiększ", "Zoom in")} onClick={() => step(0.15)}>+</button>
        <button type="button" disabled={zoom === null} onClick={() => setZoom(null)}>{tr("Dopasuj", "Fit")}</button>
        <div className="wf-legend">{legend}</div>
      </div>
    </>
  );
}
