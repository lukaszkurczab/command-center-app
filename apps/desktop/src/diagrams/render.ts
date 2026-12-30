import { tr } from "@command-center/contracts";
import { sanitizeSvg, svgDataUrl } from "./sanitize.ts";

let counter = 0;
let ready: Promise<typeof import("mermaid").default> | null = null;

/** Mermaid is bundled with the app and loaded when the first diagram appears. It never fetches anything. */
function mermaid() {
  ready ??= import("mermaid").then(({ default: m }) => {
    // `htmlLabels: false` makes labels plain SVG text, so no foreignObject is needed (it is removed by the sanitizer).
    // The option is missing from the published types of some versions, hence the widened type.
    const config: Parameters<typeof m.initialize>[0] & Record<string, unknown> = {
      startOnLoad: false,
      securityLevel: "strict",
      theme: "neutral",
      htmlLabels: false,
      flowchart: { htmlLabels: false } as Record<string, unknown>,
      fontFamily: "-apple-system, system-ui, sans-serif",
    };
    m.initialize(config);
    return m;
  });
  return ready;
}

/** Returns a data URL of the sanitized picture, or throws with a message that says what is wrong with the source. */
export async function renderDiagram(format: "mermaid" | "svg", source: string): Promise<string> {
  let svg = source;
  if (format === "mermaid") {
    const m = await mermaid();
    const id = `diagram-${++counter}`;
    try {
      svg = (await m.render(id, source)).svg;
    } catch (error) {
      document.getElementById(`d${id}`)?.remove(); // Mermaid leaves its error picture in the page
      throw error;
    }
  }
  const clean = sanitizeSvg(svg);
  if (!clean) throw new Error(tr("To nie jest poprawny obraz SVG.", "This is not a valid SVG image."));
  return svgDataUrl(clean);
}
