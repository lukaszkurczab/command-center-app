import { type ClipboardEvent, useState } from "react";
import { maxPastedBytes, pastedImageTypes, tr } from "@command-center/contracts";
import { call } from "./api.ts";
import { IconButton } from "./ui.tsx";

interface Pasted { path: string; src: string }

const dataUrl = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result as string);
  reader.onerror = () => reject(new Error(tr("Nie udało się odczytać obrazu ze schowka.", "The image could not be read from the clipboard.")));
  reader.readAsDataURL(file);
});

/** Pictures pasted into a message box: saved at once, sent as paths Claude reads. `run` is the box's own `useAction`. */
export function usePasted(run: (action: () => Promise<unknown>) => Promise<void>) {
  const [images, setImages] = useState<Pasted[]>([]);
  const onPaste = (event: ClipboardEvent) => {
    const files = [...event.clipboardData.files].filter((f) => f.type.startsWith("image/"));
    // Office apps put a picture of the copied text beside the text: the text is what was meant.
    if (files.length === 0 || event.clipboardData.getData("text/plain") !== "") return;
    event.preventDefault();
    void run(async () => {
      for (const file of files) {
        const type = pastedImageTypes.find((t) => file.type === `image/${t}`);
        if (!type) throw new Error(tr("Wkleić można obraz PNG, JPEG, GIF albo WebP.", "You can paste a PNG, JPEG, GIF or WebP image."));
        if (file.size > maxPastedBytes) throw new Error(tr("Obraz jest za duży: najwyżej 15 MB.", "The image is too large: 15 MB at most."));
        const src = await dataUrl(file);
        const { path } = await call("images.save", { image: src.slice(src.indexOf(",") + 1), type });
        setImages((list) => [...list, { path, src }]);
      }
    });
  };
  return {
    images, onPaste,
    clear: () => setImages([]),
    remove: (path: string) => setImages((list) => list.filter((i) => i.path !== path)),
    /** The message as it goes to Claude. */
    withImages: (text: string) => [text.trim(), images.map((i) => `Zrzut ekranu: ${i.path}`).join("\n")].filter(Boolean).join("\n\n"),
  };
}

export function PastedList({ images, remove, disabled }: { images: Pasted[]; remove: (path: string) => void; disabled: boolean }) {
  if (images.length === 0) return null;
  return (
    <ul className="plain pasted" aria-label={tr("Wklejone zrzuty", "Pasted screenshots")}>
      {images.map(({ path, src }, i) => (
        <li key={path}><img src={src} alt={tr(`Wklejony zrzut ${i + 1}`, `Pasted screenshot ${i + 1}`)} /><IconButton icon="close" label={tr(`Usuń zrzut ${i + 1}`, `Remove screenshot ${i + 1}`)} disabled={disabled} onClick={() => remove(path)} /></li>
      ))}
    </ul>
  );
}
