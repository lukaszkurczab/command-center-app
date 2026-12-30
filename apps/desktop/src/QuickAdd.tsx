import { tr } from "@command-center/contracts";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";
import { call } from "./api.ts";
import { MicButton } from "./speech.tsx";
import { errorText } from "./texts.ts";

/** A thought into the one inbox note in a few seconds: ⌘⇧J from anywhere, typed or dictated. */
export function QuickAdd({ open, onOpen, onClose }: { open: boolean; onOpen: () => void; onClose: () => void }) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const subscription = listen("quick-add", () => onOpen());
    return () => void subscription.then((stop) => stop());
  }, []);
  if (!open) return null;
  const save = () => {
    if (text.trim() === "") return;
    void call("inbox.add", { text: text.trim() }).then(() => { setText(""); setError(null); onClose(); }, (e) => setError(errorText(e)));
  };
  return (
    <div className="palette-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="palette quick-add" role="dialog" aria-label={tr("Dodaj do skrzynki", "Add to inbox")} onSubmit={(e) => { e.preventDefault(); save(); }}>
        <input autoFocus aria-label={tr("Treść", "Text")} placeholder={tr("Co zapisać? Enter dodaje do Inbox", "What to save? Enter adds it to the Inbox")} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Escape" && onClose()} />
        <div className="buttons">
          <MicButton onText={(said) => setText((now) => (now.trim() ? `${now.trim()} ${said}` : said))} />
          <button type="submit" className="primary" disabled={text.trim() === ""}>{tr("Dodaj", "Add")}</button>
        </div>
        {error && <p className="error">{error}</p>}
      </form>
    </div>
  );
}
