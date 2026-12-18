import DOMPurify from "dompurify";
import type { SvgLayerItem, SvgTextItem } from "../types/chat";

export function sanitizeSvgMarkup(rawSvg: string): string {
  return DOMPurify.sanitize(rawSvg, {
    USE_PROFILES: { svg: true },
  });
}

function parseSanitizedSvgDoc(svgMarkup: string): { doc: Document; svgEl: SVGSVGElement } | null {
  const clean = sanitizeSvgMarkup(svgMarkup);
  if (!clean.trim()) return null;
  const parser = new DOMParser();
  const doc = parser.parseFromString(clean, "image/svg+xml");
  const svgEl = doc.querySelector("svg");
  if (!svgEl || doc.querySelector("parsererror")) return null;
  if (!svgEl.getAttribute("viewBox")) {
    const w = svgEl.getAttribute("width") || "400";
    const h = svgEl.getAttribute("height") || "400";
    const numW = parseFloat(w) || 400;
    const numH = parseFloat(h) || 400;
    svgEl.setAttribute("viewBox", `0 0 ${numW} ${numH}`);
  }
  return { doc, svgEl };
}

function serializeSvgDoc(svgEl: SVGSVGElement): string {
  const serializer = new XMLSerializer();
  const raw = serializer.serializeToString(svgEl);
  return sanitizeSvgMarkup(raw);
}

function normalizeColor(val: string | null): string {
  if (!val || val === "none" || val === "transparent" || val.startsWith("url(")) {
    return "#2563EB";
  }
  if (/^#[0-9a-fA-F]{3}$/.test(val)) {
    return `#${val[1]}${val[1]}${val[2]}${val[2]}${val[3]}${val[3]}`.toUpperCase();
  }
  if (/^#[0-9a-fA-F]{6}$/.test(val)) {
    return val.toUpperCase();
  }
  return "#2563EB";
}

function ensureTopLevelGroups(doc: Document, svgEl: SVGSVGElement): SVGGElement[] {
  const directGroups = Array.from(svgEl.children).filter(
    (el): el is SVGGElement => el.tagName.toLowerCase() === "g"
  );
  if (directGroups.length > 0) return directGroups;

  const drawableChildren = Array.from(svgEl.children).filter((el) => {
    const tag = el.tagName.toLowerCase();
    return tag !== "defs" && tag !== "title" && tag !== "desc" && tag !== "metadata";
  });
  if (drawableChildren.length === 0) return [];

  const wrapper = doc.createElementNS("http://www.w3.org/2000/svg", "g");
  wrapper.setAttribute("id", "layer-artwork");
  for (const child of drawableChildren) {
    wrapper.appendChild(child);
  }
  svgEl.appendChild(wrapper);
  return [wrapper];
}

export function extractSvgStructure(svgMarkup: string): {
  sanitizedSvg: string;
  layers: SvgLayerItem[];
  texts: SvgTextItem[];
} {
  const parsed = parseSanitizedSvgDoc(svgMarkup);
  if (!parsed) {
    return { sanitizedSvg: "", layers: [], texts: [] };
  }
  const { doc, svgEl } = parsed;
  const groups = ensureTopLevelGroups(doc, svgEl);

  const layers: SvgLayerItem[] = groups.map((g, index) => {
    const id = g.getAttribute("id") || `layer-${index + 1}`;
    const rawLabel =
      g.getAttribute("data-name") ||
      g.getAttribute("inkscape:label") ||
      g.getAttribute("id") ||
      `Layer ${index + 1}`;
    const label = rawLabel.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

    const styleAttr = g.getAttribute("style") || "";
    const displayAttr = g.getAttribute("display");
    const visible =
      displayAttr !== "none" && !/display\s*:\s*none/i.test(styleAttr);

    const firstPainted =
      g.querySelector("[fill]:not([fill='none'])") ||
      (g.getAttribute("fill") && g.getAttribute("fill") !== "none" ? g : null);
    const firstStroked =
      g.querySelector("[stroke]:not([stroke='none'])") ||
      (g.getAttribute("stroke") && g.getAttribute("stroke") !== "none" ? g : null);

    const fillColor = normalizeColor(firstPainted?.getAttribute("fill") ?? null);
    const strokeColor = normalizeColor(firstStroked?.getAttribute("stroke") ?? null);

    return {
      index,
      id,
      label,
      visible,
      fillColor,
      strokeColor,
      elementCount: g.querySelectorAll("path, circle, rect, polygon, polyline, ellipse, line, text").length || 1,
    };
  });

  const textEls = Array.from(svgEl.querySelectorAll("text"));
  const texts: SvgTextItem[] = textEls.map((el, index) => ({
    index,
    label: el.getAttribute("id") || `Text ${index + 1}`,
    content: (el.textContent || "").trim(),
  }));

  return {
    sanitizedSvg: serializeSvgDoc(svgEl),
    layers,
    texts,
  };
}

export function toggleSvgLayerVisibility(svgMarkup: string, layerIndex: number): string {
  const parsed = parseSanitizedSvgDoc(svgMarkup);
  if (!parsed) return svgMarkup;
  const { doc, svgEl } = parsed;
  const groups = ensureTopLevelGroups(doc, svgEl);
  const target = groups[layerIndex];
  if (!target) return svgMarkup;

  const isHidden = target.getAttribute("display") === "none";
  if (isHidden) {
    target.removeAttribute("display");
  } else {
    target.setAttribute("display", "none");
  }
  return serializeSvgDoc(svgEl);
}

export function reorderSvgLayer(
  svgMarkup: string,
  fromIndex: number,
  direction: "up" | "down"
): string {
  const parsed = parseSanitizedSvgDoc(svgMarkup);
  if (!parsed) return svgMarkup;
  const { doc, svgEl } = parsed;
  const groups = ensureTopLevelGroups(doc, svgEl);
  // Note: SVG renders earlier DOM nodes behind later DOM nodes.
  // "up" moves layer forward in visual stack (higher index), "down" moves backward (lower index).
  const toIndex = direction === "up" ? fromIndex + 1 : fromIndex - 1;
  if (fromIndex < 0 || toIndex < 0 || fromIndex >= groups.length || toIndex >= groups.length) {
    return svgMarkup;
  }

  const moving = groups[fromIndex];
  const anchor = groups[toIndex];
  if (direction === "up") {
    svgEl.insertBefore(moving, anchor.nextSibling);
  } else {
    svgEl.insertBefore(moving, anchor);
  }

  return serializeSvgDoc(svgEl);
}

export function recolorSvgLayer(
  svgMarkup: string,
  layerIndex: number,
  channel: "fill" | "stroke",
  color: string
): string {
  if (!/^#[0-9a-fA-F]{6}$/.test(color)) return svgMarkup;
  const parsed = parseSanitizedSvgDoc(svgMarkup);
  if (!parsed) return svgMarkup;
  const { doc, svgEl } = parsed;
  const groups = ensureTopLevelGroups(doc, svgEl);
  const target = groups[layerIndex];
  if (!target) return svgMarkup;

  const nodes = [target, ...Array.from(target.querySelectorAll("*"))];
  let updated = false;
  for (const node of nodes) {
    const existing = node.getAttribute(channel);
    if (existing && existing !== "none" && !existing.startsWith("url(")) {
      node.setAttribute(channel, color);
      updated = true;
    }
  }
  if (!updated && channel === "fill") {
    const firstShape = target.querySelector("path, rect, circle, polygon, ellipse, text");
    if (firstShape) {
      firstShape.setAttribute("fill", color);
    } else {
      target.setAttribute("fill", color);
    }
  }

  return serializeSvgDoc(svgEl);
}

export function updateSvgTextContent(
  svgMarkup: string,
  textIndex: number,
  nextValue: string
): string {
  const parsed = parseSanitizedSvgDoc(svgMarkup);
  if (!parsed) return svgMarkup;
  const { svgEl } = parsed;
  const textEls = Array.from(svgEl.querySelectorAll("text"));
  const target = textEls[textIndex];
  if (!target) return svgMarkup;

  target.textContent = nextValue;
  return serializeSvgDoc(svgEl);
}

export const STARTER_LAYERED_SVGS: Array<{
  id: string;
  title: string;
  subtitle: string;
  svg: string;
}> = [
  {
    id: "signal-badge",
    title: "Cipher Note",
    subtitle: "4 editable layers",
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 280" width="400" height="280">
  <g id="background-card">
    <rect x="12" y="12" width="376" height="256" rx="24" fill="#0F172A" stroke="#1E293B" stroke-width="2" />
  </g>
  <g id="ambient-rings">
    <circle cx="318" cy="76" r="54" fill="none" stroke="#2563EB" stroke-width="2" opacity="0.45" />
    <circle cx="318" cy="76" r="34" fill="none" stroke="#38BDF8" stroke-width="2" opacity="0.7" />
    <circle cx="318" cy="76" r="10" fill="#2563EB" />
  </g>
  <g id="wave-ribbon">
    <path d="M28 192 C95 148, 165 224, 240 176 C295 142, 336 168, 372 152 L372 248 L28 248 Z" fill="#1D4ED8" opacity="0.28" />
    <path d="M28 206 C104 166, 174 232, 248 188 C300 156, 338 182, 372 168" fill="none" stroke="#60A5FA" stroke-width="3" stroke-linecap="round" />
  </g>
  <g id="headline-copy">
    <text id="card-kicker" x="36" y="72" font-family="sans-serif" font-size="14" font-weight="600" fill="#93C5FD">ENCRYPTED GREETING</text>
    <text id="card-title" x="36" y="116" font-family="sans-serif" font-size="28" font-weight="700" fill="#F8FAFC">Hello, Stranger</text>
    <text id="card-subtitle" x="36" y="146" font-family="sans-serif" font-size="15" font-weight="400" fill="#CBD5E1">Zero logs. Pure signal.</text>
  </g>
</svg>`,
  },
  {
    id: "geometric-emblem",
    title: "Orbit Emblem",
    subtitle: "4 editable layers",
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 360" width="360" height="360">
  <g id="canvas-backdrop">
    <rect x="16" y="16" width="328" height="328" rx="32" fill="#F8FAFC" stroke="#CBD5E1" stroke-width="2" />
  </g>
  <g id="orbital-geometry">
    <circle cx="180" cy="158" r="88" fill="#DBEAFE" />
    <ellipse cx="180" cy="158" rx="112" ry="42" transform="rotate(-24 180 158)" fill="none" stroke="#2563EB" stroke-width="4" />
    <ellipse cx="180" cy="158" rx="112" ry="42" transform="rotate(24 180 158)" fill="none" stroke="#0F172A" stroke-width="3" />
  </g>
  <g id="center-prism">
    <polygon points="180,104 222,158 180,212 138,158" fill="#2563EB" />
    <polygon points="180,104 222,158 180,158" fill="#60A5FA" />
  </g>
  <g id="caption-layer">
    <text id="emblem-title" x="180" y="294" text-anchor="middle" font-family="sans-serif" font-size="22" font-weight="700" fill="#0F172A">Verified Link</text>
    <text id="emblem-note" x="180" y="318" text-anchor="middle" font-family="sans-serif" font-size="13" font-weight="500" fill="#475569">AES-256-GCM Tunnel</text>
  </g>
</svg>`,
  },
  {
    id: "night-horizon",
    title: "Night Horizon",
    subtitle: "4 editable layers",
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 280" width="400" height="280">
  <g id="sky-backdrop">
    <rect x="10" y="10" width="380" height="260" rx="22" fill="#1E293B" />
  </g>
  <g id="crescent-moon">
    <circle cx="300" cy="78" r="32" fill="#FDE68A" />
    <circle cx="314" cy="70" r="28" fill="#1E293B" />
  </g>
  <g id="mountain-ridge">
    <polygon points="10,270 118,142 224,270" fill="#334155" />
    <polygon points="145,270 264,126 390,270" fill="#475569" />
  </g>
  <g id="message-banner">
    <rect x="34" y="36" width="196" height="62" rx="12" fill="#0F172A" opacity="0.85" />
    <text id="horizon-line-1" x="50" y="64" font-family="sans-serif" font-size="17" font-weight="700" fill="#F8FAFC">Late Night Chat</text>
    <text id="horizon-line-2" x="50" y="84" font-family="sans-serif" font-size="12" font-weight="500" fill="#94A3B8">End-to-end private</text>
  </g>
</svg>`,
  },
];
