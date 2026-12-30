import { tr } from "@command-center/contracts";
import { Fragment, useEffect, useState } from "react";
import { Markdown } from "./Markdown.tsx";
import { renderDiagram } from "./diagrams/render.ts";
import { splitDiagrams } from "./diagrams/extract.ts";

/** A diagram that Claude returned as text, drawn locally. The source stays next to the picture (ADR-025). */
export function Diagram({ format, source }: { format: "mermaid" | "svg"; source: string }) {
  const [state, setState] = useState<{ url: string } | { error: string } | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let current = true;
    setState(null);
    renderDiagram(format, source).then(
      (url) => current && setState({ url }),
      (error: unknown) => current && setState({ error: error instanceof Error ? error.message : String(error) }),
    );
    return () => { current = false; };
  }, [format, source]);
  return (
    <figure className="diagram">
      {state === null && <p className="hint">{tr("Rysuję diagram…", "Drawing the diagram…")}</p>}
      {state && "url" in state && <img src={state.url} alt={tr(`Diagram ${format}`, `Diagram ${format}`)} />}
      {state && "error" in state && <p className="error">{tr("Nie udało się narysować diagramu (", "The diagram could not be drawn (")}{format}): {state.error.split("\n")[0]}</p>}
      <details>
        <summary>{tr("Źródło (", "Source (")}{format === "mermaid" ? "Mermaid" : "SVG"})</summary>
        <pre><code>{source}</code></pre>
        <button type="button" onClick={() => void navigator.clipboard.writeText(source).then(() => setCopied(true))}>{copied ? tr("Skopiowano", "Copied") : tr("Kopiuj źródło", "Copy source")}</button>
      </details>
    </figure>
  );
}

/** Text with its diagrams drawn in place. */
export function RichText({ text }: { text: string }) {
  return (
    <>
      {splitDiagrams(text).map((segment, i) => (
        <Fragment key={i}>
          {segment.kind === "text" ? <Markdown text={segment.text} /> : <Diagram format={segment.format} source={segment.source} />}
        </Fragment>
      ))}
    </>
  );
}
