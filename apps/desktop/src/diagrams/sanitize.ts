import createDOMPurify, { type DOMPurify } from "dompurify";

/**
 * SVG from a model is untrusted content (ADR-025). Four layers keep it inert: this sanitizer, rendering through
 * an `<img>` (scripts and external loads never run in an image), the page's CSP, and the fact that the source
 * is shown as plain text next to the picture.
 */
const forbiddenTags = ["script", "foreignObject", "iframe", "object", "embed", "image", "a", "animate", "set", "animateMotion", "animateTransform", "audio", "video", "link", "meta", "base"];
const forbiddenAttributes = ["onload", "onerror", "onclick", "onmouseover", "onfocus", "onbegin", "onend", "onrepeat"];

/** Only references inside the document: `#id`. Anything else could reach out of the picture. */
const isLocalReference = (value: string) => /^#[\w.:-]+$/.test(value.trim());
const reachesOut = (css: string) => /@import|url\s*\(\s*(?!["']?#)|expression\s*\(|javascript:/i.test(css);

export function sanitizeSvg(svg: string, purifier: DOMPurify = createDOMPurify(window)): string {
  const instance = purifier;
  instance.addHook("uponSanitizeAttribute", (_node, data) => {
    const name = data.attrName.toLowerCase();
    if ((name === "href" || name === "xlink:href") && !isLocalReference(data.attrValue)) data.keepAttr = false;
    if (name === "style" && reachesOut(data.attrValue)) data.keepAttr = false;
    if (/^on/.test(name)) data.keepAttr = false;
  });
  instance.addHook("uponSanitizeElement", (node, data) => {
    if (data.tagName === "style" && reachesOut(node.textContent ?? "")) node.parentNode?.removeChild(node);
  });
  try {
    const clean = instance.sanitize(svg, {
      USE_PROFILES: { svg: true, svgFilters: true },
      FORBID_TAGS: forbiddenTags,
      FORBID_ATTR: forbiddenAttributes,
      ADD_TAGS: ["style"],
      RETURN_TRUSTED_TYPE: false,
    });
    return String(clean).trim().startsWith("<svg") ? String(clean).trim() : "";
  } finally {
    instance.removeAllHooks();
  }
}

/** The picture is shown through an `<img>`: nothing inside it can run scripts or load anything. */
export const svgDataUrl = (cleanSvg: string): string => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(cleanSvg)}`;
