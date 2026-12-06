// Draws the app icons from the pixel golem. Run with `just icons`; the PNGs are committed.
// `--desktop <file>` writes the 1024x1024 macOS source for the desktop app (`just desktop-icons`).
// `--tray <dir>` writes the black menu bar template images (22 and 44 px) into <dir>.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { FAVICON_COLORS } from "../src/features/tab-status/favicon-colors.ts";
import { ART, CELLS, WIDTH } from "../src/ui/pixel-golem.tsx";

export type Icon = { file: string; size: number; kind: "any" | "maskable" | "touch" };

export const ICONS: readonly Icon[] = [
  { file: "icon-192.png", size: 192, kind: "any" },
  { file: "icon-512.png", size: 512, kind: "any" },
  { file: "icon-maskable-512.png", size: 512, kind: "maskable" },
  { file: "apple-touch-icon.png", size: 180, kind: "touch" },
];

/** The sandstone tile: a vertical gradient from the top colour to the bottom one. */
export const SANDSTONE_TOP = "#EADBC4";
export const SANDSTONE_BOTTOM = "#D4BE9E";
/** The stone block shades: light top and left edges, dark bottom and right edges. */
export const STONE_LIGHT = "#B98552";
export const STONE_DARK = "#6B4322";

/** Share of the width the figure fills; the maskable one stays inside the 80% safe circle. */
export const FIGURE_SHARE = { any: 0.68, touch: 0.68, maskable: 0.6 } as const;
const BEVEL_SHARE = 0.16;

type Rgb = [number, number, number];

function rgb(hex: string): Rgb {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = (CRC_TABLE[(c ^ b) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

export type Layout = { cell: number; bevel: number; left: number; top: number };

/** Whole-pixel geometry of the figure: cell size, bevel width and the top-left corner. */
export function layout(size: number, kind: Icon["kind"]): Layout {
  const cell = Math.max(1, Math.round((FIGURE_SHARE[kind] * size) / WIDTH));
  const bevel = Math.max(1, Math.round(BEVEL_SHARE * cell));
  const left = Math.floor((size - WIDTH * cell) / 2);
  const top = Math.floor((size - ART.length * cell) / 2);
  return { cell, bevel, left, top };
}

function lerp(a: Rgb, b: Rgb, t: number): Rgb {
  return a.map((v, i) => Math.round(v + ((b[i] as number) - v) * t)) as Rgb;
}

/** The stone figure's colour at pixel (x, y) of a tile of `size` pixels, or the gradient behind it. */
function tilePainter(size: number, kind: Icon["kind"]): (x: number, y: number) => Rgb {
  const { cell, bevel, left, top } = layout(size, kind);
  const [skyTop, skyBottom] = [rgb(SANDSTONE_TOP), rgb(SANDSTONE_BOTTOM)];
  const body = rgb(FAVICON_COLORS["golem-body"][0]);
  const eye = rgb(FAVICON_COLORS["golem-eye"][0]);
  const [light, dark] = [rgb(STONE_LIGHT), rgb(STONE_DARK)];
  return (x, y) => {
    const tile = lerp(skyTop, skyBottom, y / (size - 1));
    const cx = Math.floor((x - left) / cell);
    const cy = Math.floor((y - top) / cell);
    const hit = x >= left && y >= top ? CELLS.find((c) => c.x === cx && c.y === cy) : undefined;
    if (hit === undefined) return tile;
    if (hit.eye) return eye;
    const u = x - left - cx * cell;
    const v = y - top - cy * cell;
    const [dl, dt, dr, db] = [u, v, cell - 1 - u, cell - 1 - v];
    // The nearest edge wins; on a corner diagonal the light edge does.
    if (Math.min(dl, dt, dr, db) >= bevel) return body;
    return Math.min(dl, dt) <= Math.min(dr, db) ? light : dark;
  };
}

function png(size: number, colorType: 2 | 6, raw: Buffer): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.set([8, colorType, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** An 8-bit RGB PNG of the stone pixel golem on a sandstone gradient: whole pixels, no blur. */
export function renderIcon(size: number, kind: Icon["kind"]): Buffer {
  const paint = tilePainter(size, kind);
  const rowLen = 1 + size * 3;
  const raw = Buffer.alloc(rowLen * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) raw.set(paint(x, y), y * rowLen + 1 + x * 3);
  }
  return png(size, 2, raw);
}

/** macOS icon grid: the tile fills 824 of the 1024 pixels, with a transparent margin around it. */
export const DESKTOP_CANVAS = 1024;
export const DESKTOP_TILE = 824;
/** Corner radius of the macOS tile (about 22.4% of its side). */
const DESKTOP_RADIUS = 184;

/** How much of pixel (x, y) the rounded tile covers, 0 to 1, from a 4x4 sample grid. */
function tileCoverage(x: number, y: number): number {
  const [r, s] = [DESKTOP_RADIUS, DESKTOP_TILE];
  let hits = 0;
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      const px = x + (i + 0.5) / 4;
      const py = y + (j + 0.5) / 4;
      const dx = Math.max(r - px, px - (s - r), 0);
      const dy = Math.max(r - py, py - (s - r), 0);
      if (dx * dx + dy * dy <= r * r) hits++;
    }
  }
  return hits / 16;
}

/** The 1024x1024 RGBA source for `tauri icon`: the stone tile as a rounded square with margin. */
export function renderDesktopIcon(): Buffer {
  const paint = tilePainter(DESKTOP_TILE, "any");
  const inset = (DESKTOP_CANVAS - DESKTOP_TILE) / 2;
  const rowLen = 1 + DESKTOP_CANVAS * 4;
  const raw = Buffer.alloc(rowLen * DESKTOP_CANVAS);
  for (let y = 0; y < DESKTOP_CANVAS; y++) {
    for (let x = 0; x < DESKTOP_CANVAS; x++) {
      const [tx, ty] = [x - inset, y - inset];
      if (tx < 0 || ty < 0 || tx >= DESKTOP_TILE || ty >= DESKTOP_TILE) continue;
      const alpha = Math.round(255 * tileCoverage(tx, ty));
      if (alpha > 0) raw.set([...paint(tx, ty), alpha], y * rowLen + 1 + x * 4);
    }
  }
  return png(DESKTOP_CANVAS, 6, raw);
}

/** Menu bar image sizes: 22 pt at 1x and 2x. The figure uses 2 px cells at 22 px, 4 px at 44 px. */
export const TRAY_FILES = [
  { file: "tray-template.png", size: 22 },
  { file: "tray-template@2x.png", size: 44 },
] as const;

/** An RGBA template PNG for the macOS menu bar: black golem silhouette, eyes cut out, transparent elsewhere. */
export function renderTrayTemplate(size: number): Buffer {
  const cell = Math.floor(size / (WIDTH + 2));
  const left = Math.floor((size - WIDTH * cell) / 2);
  const top = Math.floor((size - ART.length * cell) / 2);
  const rowLen = 1 + size * 4;
  const raw = Buffer.alloc(rowLen * size);
  for (const { x, y, eye } of CELLS) {
    if (eye) continue;
    for (let v = 0; v < cell; v++) {
      for (let u = 0; u < cell; u++) {
        raw.set([0, 0, 0, 255], (top + y * cell + v) * rowLen + 1 + (left + x * cell + u) * 4);
      }
    }
  }
  return png(size, 6, raw);
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === "--tray") {
  const dir = process.argv[3] ?? ".";
  for (const { file, size } of TRAY_FILES) writeFileSync(`${dir}/${file}`, renderTrayTemplate(size));
} else if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === "--desktop") {
  writeFileSync(process.argv[3] ?? "icon-1024.png", renderDesktopIcon());
} else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const { file, size, kind } of ICONS) {
    writeFileSync(new URL(`../public/${file}`, import.meta.url), renderIcon(size, kind));
  }
}
