// Runs inside the page. Returns what is wrong with the layout as it is rendered right now.
(() => {
  const BASE = [7, 11, 28, 1];
  const parse = (value) => {
    const rgb = value.match(/rgba?\(([^)]+)\)/);
    if (rgb) {
      const p = rgb[1].split(/[ ,/]+/).filter(Boolean).map(Number);
      return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
    }
    const srgb = value.match(/color\(srgb ([^)]+)\)/);
    if (srgb) {
      const p = srgb[1].split(/[ /]+/).filter(Boolean).map(Number);
      return [p[0] * 255, p[1] * 255, p[2] * 255, p.length > 3 ? p[3] : 1];
    }
    return [0, 0, 0, 0];
  };
  const over = (top, bottom) => {
    const a = top[3];
    return [top[0] * a + bottom[0] * (1 - a), top[1] * a + bottom[1] * (1 - a), top[2] * a + bottom[2] * (1 - a), 1];
  };
  const luminance = ([r, g, b]) => {
    const f = (v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const ratio = (a, b) => {
    const l1 = luminance(a);
    const l2 = luminance(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };
  const background = (el) => {
    const chain = [];
    for (let n = el; n; n = n.parentElement) chain.push(n);
    let bg = BASE;
    for (let i = chain.length - 1; i >= 0; i--) {
      const c = parse(getComputedStyle(chain[i]).backgroundColor);
      if (c[3] > 0) bg = over(c, bg);
    }
    return bg;
  };
  const name = (el) => {
    const cls = typeof el.className === "string" ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).join(".") : "";
    const parent = el.parentElement && typeof el.parentElement.className === "string" ? el.parentElement.className.trim().split(/\s+/)[0] : "";
    return `${parent ? parent + " > " : ""}${el.tagName.toLowerCase()}${cls ? "." + cls : ""}`;
  };
  const snippet = (el) => (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 48);
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none";
  };
  const hasOwnText = (el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim() !== "");
  const isBox = (el) => {
    const cs = getComputedStyle(el);
    const border = ["Top", "Right", "Bottom", "Left"].some((s) => parseFloat(cs["border" + s + "Width"]) > 0 && parse(cs["border" + s + "Color"])[3] > 0.02);
    return border || parse(cs.backgroundColor)[3] > 0.02;
  };
  const inScroller = (el) => !!el.closest("pre, .scroll, .palette-list, .diff");

  const issues = { spill: [], exceeds: [], contrast: [], truncated: [] };
  const seen = new Set();
  const push = (list, key, item) => {
    if (seen.has(list + key)) return;
    seen.add(list + key);
    issues[list].push(item);
  };

  for (const el of document.querySelectorAll("body *")) {
    if (!visible(el) || el.closest("svg")) continue;
    const cs = getComputedStyle(el);

    if (el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1 && !inScroller(el)) {
      const ox = cs.overflowX;
      // A text field always reports "clip", and the ellipsis works there too.
      if (cs.textOverflow === "ellipsis" && (ox === "hidden" || ox === "clip")) {
        push("truncated", name(el) + snippet(el), { where: name(el), text: snippet(el), by: el.scrollWidth - el.clientWidth, titled: !!el.closest("[title]") });
      } else if (ox === "visible" || ox === "hidden" || ox === "clip") {
        push("spill", name(el), { where: name(el), text: snippet(el), by: el.scrollWidth - el.clientWidth });
      }
    }

    // A pane scrolls down, never sideways: wider content there is cut off or hidden behind a scrollbar.
    if (el.matches(".pane-body, .view") && el.scrollWidth > el.clientWidth + 1) {
      push("spill", "sideways " + name(el), { where: name(el), text: snippet(el), by: el.scrollWidth - el.clientWidth });
    }

    // A view taller than the window has to scroll, or its lower part cannot be reached.
    if (el.matches(".view") && cs.overflowY === "hidden" && el.scrollHeight > el.clientHeight + 1) {
      push("spill", "unreachable " + name(el), { where: name(el) + " (nie przewija się)", text: snippet(el), by: el.scrollHeight - el.clientHeight });
    }

    if (hasOwnText(el) && !inScroller(el)) {
      const clipped = cs.textOverflow === "ellipsis" && cs.overflowX === "hidden";
      const range = document.createRange();
      range.selectNodeContents(el);
      const text = range.getBoundingClientRect();
      let box = el.parentElement;
      while (box && box !== document.body && !isBox(box)) box = box.parentElement;
      if (box && box !== document.body && !clipped) {
        const b = box.getBoundingClientRect();
        const cut = getComputedStyle(box).overflowX !== "visible";
        if (text.width > 0 && (text.right > b.right + 1 || text.left < b.left - 1) && !(cut && box.scrollWidth <= box.clientWidth + 1)) {
          push("exceeds", name(el) + name(box), { where: name(el), inside: name(box), text: snippet(el), by: Math.round(Math.max(text.right - b.right, b.left - text.left)) });
        }
      }

      if (!el.closest("[aria-disabled='true'], option, button:disabled") && el.tagName !== "OPTION") {
        const color = parse(cs.color);
        const bg = background(el);
        const fg = over(color, bg);
        const size = parseFloat(cs.fontSize);
        const bold = parseInt(cs.fontWeight, 10) >= 600;
        const need = size >= 24 || (size >= 18.66 && bold) ? 3 : 4.5;
        const r = ratio(fg, bg);
        if (r < need) {
          push("contrast", name(el) + cs.color, { where: name(el), text: snippet(el), ratio: Math.round(r * 10) / 10, need });
        }
      }
    }
  }
  return issues;
})()
