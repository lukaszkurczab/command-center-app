import { tr } from "@command-center/contracts";
import { useEffect, useMemo, useRef, useState } from "react";
import { Icon, type IconName } from "./Icons.tsx";

export interface PaletteItem {
  id: string;
  group: string;
  label: string;
  hint?: string;
  icon?: IconName;
  run: () => void;
}

/** ⌘K: jump to a view or a run, or start a new piece of work. Only things that exist in the app are listed. */
export function Palette({ items, find, onClose }: { items: PaletteItem[]; find?: (query: string) => Promise<PaletteItem[]>; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  // What has to be asked for (notes) joins a moment after the typing.
  const [found, setFound] = useState<PaletteItem[]>([]);
  useEffect(() => {
    let current = true;
    if (!find || query.trim().length < 3) return setFound([]);
    const timer = setTimeout(() => void find(query.trim()).then((list) => current && setFound(list), () => current && setFound([])), 200);
    return () => { current = false; clearTimeout(timer); };
  }, [query]);
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle === "" ? items.filter((item) => item.group !== tr("Zadania z planu", "Tasks from the plan")) : [...items.filter((item) => `${item.label} ${item.hint ?? ""} ${item.group}`.toLowerCase().includes(needle)), ...found];
  }, [items, query, found]);
  useEffect(() => setIndex(0), [query]);
  const choose = (item: PaletteItem | undefined) => {
    if (!item) return;
    onClose();
    item.run();
  };
  return (
    <div className="palette-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="palette" role="dialog" aria-label={tr("Paleta poleceń", "Command palette")}>
        <div className="palette-input">
          <Icon name="search" />
          <input
            ref={input} type="text" aria-label={tr("Szukaj lub wpisz polecenie", "Search or type a command")} placeholder={tr("Przejdź do widoku, otwórz pracę, zleć nową…", "Go to a view, open a task, hand over a new one…")} spellCheck={false}
            value={query} onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") onClose();
              else if (event.key === "ArrowDown") { event.preventDefault(); setIndex((i) => Math.min(i + 1, shown.length - 1)); }
              else if (event.key === "ArrowUp") { event.preventDefault(); setIndex((i) => Math.max(i - 1, 0)); }
              else if (event.key === "Enter") choose(shown[index]);
            }}
          />
          <kbd>Esc</kbd>
        </div>
        <ul className="palette-list plain" role="listbox">
          {shown.length === 0 && <li className="empty">{tr("Nic nie pasuje.", "Nothing matches.")}</li>}
          {shown.map((item, i) => (
            <li key={item.id} role="option" aria-selected={i === index}>
              {(i === 0 || shown[i - 1]!.group !== item.group) && <div className="palette-group">{item.group}</div>}
              <button type="button" data-active={i === index ? "" : undefined} onMouseEnter={() => setIndex(i)} onClick={() => choose(item)}>
                {item.icon && <Icon name={item.icon} />}
                <span>{item.label}</span>
                {item.hint && <small>{item.hint}</small>}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
