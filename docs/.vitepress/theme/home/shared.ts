// Pieces the home page's sections share: the seeded random numbers, the torn-edge geometry,
// the code rain, and the download button's per-computer text. Nothing here touches `window`,
// `document` or `navigator` at import time, so VitePress can build the page to static HTML.

/** A small seeded random generator, so the server and the browser draw the same torn edge. */
export function seeded(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The motion setting, read in the browser only. */
export const reducedMotion = (): boolean => matchMedia("(prefers-reduced-motion: reduce)").matches;

// ---- torn edges ----

/** The jagged points of a horizontal torn edge `width` wide, as `x,y` pairs for a 30px-high box. */
export function hEdge(width: number, down: boolean): string[] {
  const rnd = seeded(down ? 11 : 23);
  const out: string[] = [];
  for (let x = -4; x < width + 14; x += 13) out.push(`${x},${((down ? 8 : 6) + rnd() * 16).toFixed(1)}`);
  return out;
}

/** The jagged points of a vertical torn edge `height` tall, for a 44px-wide box. */
export function vEdge(height: number): string[] {
  const rnd = seeded(5);
  const out: string[] = [];
  for (let y = -4; y < height + 14; y += 13) out.push(`${(14 + rnd() * 16).toFixed(1)},${y}`);
  return out;
}

// ---- the code rain ----

const GLYPHS = "0101010101ｱｶｻﾀﾅ$>golem";

/**
 * Falling green code on a canvas. Draws once, still, when motion is reduced. Returns a function
 * that stops everything it started.
 */
export function startRain(c: HTMLCanvasElement, reduced: boolean): () => void {
  const g = c.getContext("2d");
  if (!g) return () => {};
  let cols: number[] = [];
  let visible = false;

  const step = () => {
    g.globalCompositeOperation = "destination-out";
    g.fillStyle = "rgba(0,0,0,.085)";
    g.fillRect(0, 0, c.width, c.height);
    g.globalCompositeOperation = "source-over";
    g.font = '14px "Geist Mono Variable","Geist Mono",monospace';
    cols.forEach((y, i) => {
      g.fillStyle = Math.random() > 0.92 ? "#D9FFE0" : "#19F27A";
      g.fillText(GLYPHS[Math.floor(Math.random() * GLYPHS.length)] ?? "0", i * 16, y * 16);
      cols[i] = y * 16 > c.height && Math.random() > 0.975 ? 0 : y + 1;
    });
  };
  const size = () => {
    c.width = c.clientWidth;
    c.height = c.clientHeight;
    cols = Array.from({ length: Math.ceil(c.width / 16) }, () => Math.random() * -60);
    if (reduced) for (let i = 0; i < 70; i++) step();
  };
  size();
  const resize = new ResizeObserver(size);
  resize.observe(c);
  if (reduced) return () => resize.disconnect();

  const seen = new IntersectionObserver((e) => {
    visible = e[0]?.isIntersecting ?? false;
  });
  seen.observe(c);
  const timer = setInterval(() => {
    if (visible && !document.hidden) step();
  }, 75);
  return () => {
    clearInterval(timer);
    resize.disconnect();
    seen.disconnect();
  };
}

// ---- the download button ----

export type OS = "mac" | "linux" | "windows" | "other";

export interface Download {
  title: string;
  sub: string;
  /** a page of this site (made absolute with the base by the component) or an absolute URL */
  href: string;
  site: boolean;
  /** show the `brew install` line */
  cmd: boolean;
}

const RELEASES = "https://github.com/MilanPavel/golem/releases";

/** The button for each kind of computer. `v` is the build's version, such as `0.21.0`. */
export function downloads(v: string): Record<OS, Download> {
  const ver = v ? ` · v${v}` : "";
  return {
    mac: { title: "Download for macOS", sub: `Apple silicon${ver}`, href: "/install", site: true, cmd: true },
    linux: { title: "Download for Linux", sub: "servers and trying · x64 or arm64", href: `${RELEASES}/latest`, site: false, cmd: false },
    windows: { title: "Get golem for macOS", sub: "not on Windows yet", href: RELEASES, site: false, cmd: false },
    other: { title: "Get golem", sub: `macOS · Linux for servers${ver}`, href: RELEASES, site: false, cmd: false },
  };
}

/** Which computer is this? `?os=mac|linux|windows` overrides it, for testing. Browser only. */
export function whichOS(): OS {
  const q = new URLSearchParams(location.search).get("os");
  if (q === "mac" || q === "linux" || q === "windows") return q;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const p = `${nav.userAgentData?.platform ?? nav.platform ?? ""} ${nav.userAgent}`;
  if (/iPhone|iPad|Android/i.test(p)) return "other";
  if (/Mac/i.test(p)) return "mac";
  if (/Win/i.test(p)) return "windows";
  if (/Linux|X11|CrOS/i.test(p)) return "linux";
  return "other";
}

/** The real processor on Linux, when the browser says (Chromium only). */
export async function linuxArch(): Promise<"x64" | "arm64" | null> {
  const nav = navigator as Navigator & {
    userAgentData?: { getHighEntropyValues?: (h: string[]) => Promise<{ architecture?: string }> };
  };
  const v = await nav.userAgentData?.getHighEntropyValues?.(["architecture"]);
  if (!v?.architecture) return null;
  return v.architecture === "arm" ? "arm64" : "x64";
}
