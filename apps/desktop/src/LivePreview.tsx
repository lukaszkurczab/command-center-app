import { tr } from "@command-center/contracts";
import type { PreviewDevice, PreviewInput, PreviewSource, RpcResult } from "@command-center/contracts";
import { type KeyboardEvent, type PointerEvent, useCallback, useEffect, useRef, useState } from "react";
import { call } from "./api.ts";
import { Icon } from "./Icons.tsx";
import { errorText } from "./texts.ts";

type Frame = RpcResult<"preview.frame">;
type Key = Extract<PreviewInput, { kind: "key" }>["key"];

const keys = new Set<string>(["Enter", "Tab", "Escape", "Backspace", "ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown"]);
/** A press that moved less than this (in pixels) is a tap, more is a drag. */
const tapSlack = 8;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const part = (value: number) => Math.min(1, Math.max(0, value));

/**
 * The simulator or the browser the agent uses, live: a stream of pictures which takes the owner's clicks,
 * drags and keys. Pictures are asked for only while the panel can be seen.
 */
export function LivePreview({ source }: { source: PreviewSource }) {
  const root = useRef<HTMLDivElement>(null);
  const [picture, setPicture] = useState<{ image: string; url: string | null } | null>(null);
  const [note, setNote] = useState<string | null>(tr("Wczytuję…", "Loading…"));
  const [error, setError] = useState<string | null>(null);
  /** Width to height of the picture, so that it can fill the panel without being stretched. */
  const [ratio, setRatio] = useState(1);
  const [devices, setDevices] = useState<PreviewDevice[]>([]);
  const [address, setAddress] = useState("");
  const [phone, setPhone] = useState(false);
  const [linking, setLinking] = useState(false);
  const pressed = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const queue = useRef<PreviewInput[]>([]);
  const sending = useRef(false);
  const visible = () => root.current?.checkVisibility() === true && !document.hidden;

  useEffect(() => {
    let live = true;
    let after = -1;
    setPicture(null);
    setNote(tr("Wczytuję…", "Loading…"));
    setError(null);
    void (async () => {
      while (live) {
        if (!visible()) { await sleep(500); continue; }
        let frame: Frame;
        try {
          frame = await call("preview.frame", { source, after });
        } catch (e) {
          if (live) setNote(errorText(e));
          await sleep(2_000);
          continue;
        }
        if (!live) return;
        after = frame.seq;
        setNote(frame.note);
        if (frame.image) setPicture({ image: frame.image, url: frame.url });
        // A note means there is nothing to stream yet, and asking often would only run simctl in a loop.
        // The runtime holds a simulator request until there is something new; a page is photographed on request.
        await sleep(frame.note ? 1_000 : source === "ios" ? 0 : frame.image ? 60 : 250);
      }
    })();
    return () => { live = false; };
  }, [source]);

  const list = useCallback(() => {
    if (source === "ios" && visible()) void call("preview.devices", {}).then(setDevices, () => {});
  }, [source]);
  useEffect(() => {
    list();
    const timer = setInterval(list, 4_000);
    return () => clearInterval(timer);
  }, [list]);

  /** One input at a time, in order; letters typed meanwhile are joined into one. */
  const send = (input: PreviewInput) => {
    const last = queue.current.at(-1);
    if (input.kind === "text" && last?.kind === "text") last.text += input.text;
    else queue.current.push(input);
    if (sending.current) return;
    sending.current = true;
    void (async () => {
      for (let next = queue.current.shift(); next; next = queue.current.shift()) {
        try {
          await call("preview.input", { source, input: next });
          setError(null);
        } catch (e) {
          queue.current = [];
          setError(errorText(e));
        }
      }
      sending.current = false;
    })();
  };

  const down = (event: PointerEvent<HTMLImageElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.parentElement!.focus();
    const { left, top } = event.currentTarget.getBoundingClientRect();
    pressed.current = { x: event.clientX, y: event.clientY, left, top };
  };
  const up = (event: PointerEvent<HTMLImageElement>) => {
    const from = pressed.current;
    pressed.current = null;
    if (!from) return;
    const box = event.currentTarget.getBoundingClientRect();
    const at = (x: number, y: number) => ({ x: part((x - box.left) / box.width), y: part((y - box.top) / box.height) });
    if (Math.hypot(event.clientX - from.x, event.clientY - from.y) < tapSlack) return send({ kind: "tap", ...at(from.x, from.y) });
    const end = at(event.clientX, event.clientY);
    send({ kind: "swipe", ...at(from.x, from.y), toX: end.x, toY: end.y });
  };

  const type = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey) return;
    const input: PreviewInput | null = keys.has(event.key) ? { kind: "key", key: event.key as Key } : event.key.length === 1 ? { kind: "text", text: event.key } : null;
    // Tab with Shift still leaves the picture.
    if (!input || (event.key === "Tab" && event.shiftKey)) return;
    event.preventDefault();
    event.stopPropagation();
    send(input);
  };

  const selected = devices.find((d) => d.selected) ?? devices.find((d) => d.booted);
  return (
    <div className="live" ref={root}>
      {source === "ios" && (
        <div className="live-bar">
          <select
            aria-label={tr("Urządzenie", "Device")} value={selected?.udid ?? ""}
            onChange={(event) => { void call("preview.select", { udid: event.target.value }).then(list, (e) => setError(errorText(e))); }}
          >
            {!selected && <option value="" disabled>{tr("Wybierz urządzenie", "Choose a device")}</option>}
            {devices.map((d) => <option key={d.udid} value={d.udid}>{d.name}, {d.system}{d.booted ? tr(" (włączony)", " (on)") : ""}</option>)}
          </select>
          <button type="button" className="icon-only" aria-label={tr("Ekran główny", "Home screen")} title={tr("Ekran główny", "Home screen")} disabled={!selected?.booted} onClick={() => send({ kind: "home" })}><Icon name="home" /></button>
          <button type="button" className="icon-only" aria-label={tr("Otwórz link", "Open link")} title={tr("Otwórz link", "Open link")} aria-pressed={linking} disabled={!selected?.booted} onClick={() => setLinking(!linking)}><Icon name="link" /></button>
        </div>
      )}
      {/* On a phone a link is opened now and then, so its field shows on request; in the browser the address is the main control. */}
      {(source === "browser" || linking) && (
        <form className="live-bar" onSubmit={(event) => { event.preventDefault(); if (address.trim() === "") return; send({ kind: "open", url: address.trim(), phone }); setLinking(false); }}>
          <input
            aria-label={source === "ios" ? tr("Link do otwarcia", "Link to open") : tr("Adres strony", "Page address")} value={address} onChange={(event) => setAddress(event.target.value)} autoFocus={source === "ios"}
            placeholder={source === "ios" ? tr("Link, np. exp://…", "Link, e.g. exp://…") : picture?.url ?? "localhost:5173"}
          />
          {source === "browser" && <label><input type="checkbox" checked={phone} onChange={(event) => setPhone(event.target.checked)} />{tr("Telefon", "Phone")}</label>}
        </form>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      {note && <p className="hint" role="status">{note}</p>}
      {picture && (
        <div className="live-stage" tabIndex={0} onKeyDown={type} aria-label={tr("Podgląd na żywo: kliknij, przeciągnij albo pisz", "Live preview: click, drag or type")}>
          <img
            alt={source === "ios" ? tr("Ekran symulatora", "Simulator screen") : tr("Strona w przeglądarce", "Page in the browser")} src={`data:image/jpeg;base64,${picture.image}`} draggable={false}
            style={{ width: `min(100cqw, ${ratio * 100}cqh)` }} onLoad={(event) => setRatio(event.currentTarget.naturalWidth / event.currentTarget.naturalHeight)}
            onPointerDown={down} onPointerUp={up}
            onWheel={source === "browser" ? (event) => {
              const box = event.currentTarget.getBoundingClientRect();
              const x = part((event.clientX - box.left) / box.width);
              const y = part((event.clientY - box.top) / box.height);
              // Wheel events come faster than they can be sent, so only one scroll waits at a time.
              if (queue.current.length === 0) send({ kind: "swipe", x, y, toX: part(x - event.deltaX / box.width), toY: part(y - event.deltaY / box.height) });
            } : undefined}
          />
        </div>
      )}
    </div>
  );
}
