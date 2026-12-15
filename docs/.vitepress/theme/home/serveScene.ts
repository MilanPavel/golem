// The serve picture on the home page, in the style of the docs figures (images/intro-wake.svg):
// a parchment card on the left, a dark screen on the right, a torn edge between.
// Left: newMonday, an app that runs on golem, as its user sees it. The user presses "Score the best
// 10 here". Right: what `golem serve` gets and answers for that press, with the real paths, event
// names and fields of the Serve API (docs/api/serve.md) and newMonday's real workflow, score_one.
// `sceneSvg` draws the picture as a string, the same on the server and in the browser, in its end
// state. `playScene` runs the story in a browser.

import { GOLEM_CELLS } from "../../golem.ts";

const SERIF = "'Iowan Old Style','Palatino Linotype',Palatino,Georgia,serif";
const SANS = "'Inter Tight',system-ui,-apple-system,'Segoe UI',sans-serif";
const INK = "#3B2A1A";
const CREAM = "#FBF3E2";
// newMonday's own colors (web/src/styles.css in its repository)
const N = {
  bg: "#ecece8",
  paper: "#f6f6f3",
  ink: "#111311",
  muted: "#4e514d",
  faint: "#666962",
  line: "#d3d3cd",
  line2: "#a4a49d",
  accent: "#2747e6",
  amber: "#b45309",
};

const C = 16; // one golem cell
const GX = 540; // the golem's left edge
const GY = 478; // and its top
const BTN = { x: 40, y: 209, w: 146, h: 22 };

interface Row {
  title: string;
  letter: string;
  company: string;
  km: number;
}
const ROWS: Row[] = [
  { title: "Senior Developer / Agentic Experien…", letter: "Q", company: "Quenbly", km: 0 },
  { title: "Senior Backend Engineer, Platform…", letter: "Q", company: "Quenbly", km: 0 },
  { title: "Senior AI Engineer", letter: "Q", company: "Quenbly", km: 0 },
  { title: "AI Engineer", letter: "K", company: "Kovrenta", km: 2 },
  { title: "Senior Finance AI & Automation Sp…", letter: "Y", company: "Yarbello", km: 0 },
];
/** The ten runs of one press: the score each returns and what its model call cost. */
const RUNS: { score: number; cost: string }[] = [
  { score: 92, cost: "$0.019" },
  { score: 90, cost: "$0.018" },
  { score: 86, cost: "$0.016" },
  { score: 84, cost: "$0.017" },
  { score: 84, cost: "$0.018" },
  { score: 83, cost: "$0.016" },
  { score: 83, cost: "$0.017" },
  { score: 81, cost: "$0.015" },
  { score: 78, cost: "$0.018" },
  { score: 74, cost: "$0.016" },
];
const SCORED_BEFORE = 52;
const POSTINGS = 170;
/** A pin on the map turns blue when the run with this index is done. */
const PINS = [
  { k: "quenbly", x: 384, y: 322, letter: "Q", name: "Quenbly", more: "+14", run: 0 },
  { k: "kovrenta", x: 536, y: 190, letter: "K", name: "Kovrenta", more: "+5", run: 3 },
  { k: "yarbello", x: 334, y: 282, letter: "Y", name: "Yarbello", more: "+37", run: 4 },
];

interface Line {
  l: string;
  r?: string;
  c: string;
}
const SLOTS = 17;
const SLOTS_TALL = 9;
/** The prefix of the ids in <defs>: the page holds a wide and a tall picture. */
let P = "ss";

function runLines(i: number, upTo = 3): Line[] {
  const run = RUNS[i];
  if (!run) return [];
  return [
    { l: "POST /v1/workflows/score_one/runs", r: "202", c: "hi" },
    { l: "  step.finished  Judge the posting", r: run.cost, c: "dim" },
    { l: `  completed      {"score":${run.score},"verdict":"strong"}`, c: "" },
  ].slice(0, upTo);
}
const USAGE: Line[] = [
  { l: "GET /v1/usage?user=u_417", r: "200", c: "hi" },
  { l: '  {"cost_usd":0.17,"remaining_usd":1.83}', c: "" },
];
const allLines = (): Line[] => [...RUNS.flatMap((_, i) => runLines(i)), ...USAGE];

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const count = (done: number) =>
  `${SCORED_BEFORE + done} scored · ${POSTINGS - SCORED_BEFORE - done} not scored yet`;

// ---- the app window ----

function header(): string {
  const t = (x: number, s: string, w = 500, fill = N.muted) =>
    `<text class="nm" x="${x}" y="71" font-size="9.5" font-weight="${w}" fill="${fill}">${s}</text>`;
  return (
    `<rect x="28" y="50" width="652" height="34" fill="${N.paper}"/>` +
    `<rect x="40" y="58" width="18" height="18" rx="4.5" fill="${N.accent}"/>` +
    `<path d="M44.5 71.5v-6.2M44.5 67.6q0-2.4 2.2-2.4t2.2 2.4v3.9M48.9 67.6q0-2.4 2.2-2.4t2.2 2.4v3.9" fill="none" stroke="#fff" stroke-width="1.9" stroke-linecap="round"/>` +
    `<text x="64" y="72.5" font-family="${SANS}" font-size="17" letter-spacing="-.5" fill="${N.ink}"><tspan font-weight="300">new</tspan><tspan font-weight="800" fill="${N.accent}">Monday</tspan></text>` +
    t(164, "Today", 700, N.ink) +
    `<path d="M158 83H200" stroke="${N.accent}" stroke-width="2"/>` +
    t(214, "Pipeline") +
    t(276, "Interview prep") +
    `<rect x="484" y="60" width="118" height="16" rx="8" fill="none" stroke="${N.line2}"/>` +
    `<circle cx="494" cy="68" r="2.2" fill="${N.amber}"/>` +
    `<text class="nm" x="501" y="71" font-size="8.5" fill="${N.ink}">Admin · 1 needs you</text>` +
    `<circle cx="620" cy="68" r="5.5" fill="${N.ink}"/><circle cx="620" cy="66.4" r="1.9" fill="${N.paper}"/><path d="M616.4 71.6a3.6 2.6 0 0 1 7.2 0" fill="${N.paper}"/>` +
    `<text class="nm" x="630" y="71" font-size="8.5" fill="${N.muted}">Profile</text>` +
    `<path d="M28 84H680" stroke="${N.line2}"/>` +
    // On-site / Remote
    `<rect x="28" y="84.5" width="652" height="24" fill="${N.bg}"/>` +
    `<rect x="36" y="90" width="96" height="19" fill="${N.paper}" stroke="${N.line2}"/>` +
    `<path d="M36 90H132" stroke="${N.accent}" stroke-width="2"/>` +
    `<text class="nm" x="44" y="103" font-size="9" font-weight="700" fill="${N.ink}">On-site <tspan font-weight="400" font-size="8" fill="${N.faint}">22,597</tspan></text>` +
    `<text class="nm" x="146" y="103" font-size="9" font-weight="600" fill="${N.muted}">Remote <tspan font-weight="400" font-size="8" fill="${N.faint}">6,112</tspan></text>` +
    `<path d="M28 108.5H36M132 108.5H680" stroke="${N.line2}"/>`
  );
}

function row(i: number): string {
  const r = ROWS[i];
  const run = RUNS[i];
  if (!r || !run) return "";
  const y = 256 + i * 39;
  return (
    `<g data-k="row${i}" class="row scored">` +
    `<rect class="work" x="28" y="${y}" width="290" height="39" fill="${N.accent}" opacity="0"/>` +
    `<rect class="box" x="40" y="${y + 7}" width="34" height="25" fill="${N.paper}" stroke-width="1.3"/>` +
    `<g class="score"><text class="nm" x="57" y="${y + 20.5}" text-anchor="middle" font-size="12.5" font-weight="700" fill="${N.accent}">${run.score}</text>` +
    `<text class="nm" x="57" y="${y + 28.5}" text-anchor="middle" font-size="5.2" letter-spacing=".5" fill="${N.muted}">STRONG</text></g>` +
    `<text class="nm none" x="57" y="${y + 23.5}" text-anchor="middle" font-size="12" fill="${N.line2}">–</text>` +
    `<text class="nm" x="84" y="${y + 17}" font-size="9.5" font-weight="700" fill="${N.ink}">${esc(r.title)}</text>` +
    `<rect x="84" y="${y + 22.5}" width="10.5" height="10.5" rx="1.5" fill="#fff" stroke="${N.line2}" stroke-width=".8"/>` +
    `<text class="nm" x="89.25" y="${y + 30.6}" text-anchor="middle" font-size="7" font-weight="700" fill="${N.ink}">${r.letter}</text>` +
    `<text class="nm" x="100" y="${y + 31}" font-size="8.5" fill="${N.muted}">${r.company} · Prague · ${r.km} km</text>` +
    `<path d="M28 ${y + 39}H318" stroke="${N.line}"/>` +
    `</g>`
  );
}

function list(): string {
  return (
    `<rect x="28" y="109" width="290" height="343" fill="${N.paper}"/>` +
    `<text class="nm" x="40" y="130" font-size="13" font-weight="700" fill="${N.ink}">Three AI roles match your</text>` +
    `<text class="nm" x="40" y="146" font-size="13" font-weight="700" fill="${N.ink}">stack tonight.</text>` +
    `<text class="nm" x="40" y="160" font-size="7.2" letter-spacing=".7" fill="${N.faint}">SUNDAY 13 DECEMBER · BRIEF OF 3 DEC</text>` +
    `<rect x="28" y="170" width="290" height="70" fill="#f1f1ed"/>` +
    `<path d="M28 170H318" stroke="${N.ink}" stroke-width="1.2"/>` +
    `<text class="nm" x="40" y="188" font-size="11" font-weight="700" fill="${N.ink}">${POSTINGS} postings in this map area</text>` +
    `<text data-k="cnt" class="nm" x="40" y="201" font-size="8.5" fill="${N.muted}">${count(RUNS.length)}</text>` +
    `<g data-k="btn" class="btn2"><rect x="${BTN.x}" y="${BTN.y}" width="${BTN.w}" height="${BTN.h}" fill="${N.accent}"/>` +
    `<text class="nm" x="${BTN.x + 10}" y="${BTN.y + 14.5}" font-size="9.2" font-weight="600" fill="#fff">Score the best 10 here</text></g>` +
    `<rect x="28" y="240" width="290" height="16" fill="${N.bg}"/>` +
    `<path d="M28 240H318M28 256H318" stroke="${N.line}"/>` +
    `<text data-k="sec" class="nm" x="40" y="251" font-size="7.2" letter-spacing=".9" fill="${N.muted}">SCORED · BEST FIRST</text>` +
    [0, 1, 2, 3, 4].map(row).join("") +
    `<path d="M318 109V452" stroke="${N.line2}"/>`
  );
}

function pinBox(x: number, y: number, letter: string, label: string, kind: "on" | "off" | "maybe"): string {
  const w = 23 + label.length * 5.5;
  const look = {
    on: { fill: N.accent, stroke: N.accent, dash: "", text: "#fff", dot: N.accent },
    off: { fill: "#fff", stroke: "#8e8e97", dash: "2.5 2", text: N.muted, dot: "#6f6f78" },
    maybe: { fill: "#fdf7ef", stroke: N.amber, dash: "2.5 2", text: N.amber, dot: N.amber },
  }[kind];
  return (
    `<rect x="${x}" y="${y}" width="${w}" height="15" fill="${look.fill}" stroke="${look.stroke}" stroke-width="1"${look.dash ? ` stroke-dasharray="${look.dash}"` : ""}/>` +
    `<rect x="${x + 3.5}" y="${y + 3}" width="9" height="9" rx="1.2" fill="#fff" stroke="${kind === "on" ? "#fff" : N.line2}" stroke-width=".7"/>` +
    `<text x="${x + 8}" y="${y + 10.2}" text-anchor="middle" font-family="${SANS}" font-size="6.6" font-weight="700" fill="${N.ink}">${letter}</text>` +
    `<text x="${x + 17}" y="${y + 10.8}" font-family="${SANS}" font-size="8.6" font-weight="${kind === "off" ? 500 : 700}" fill="${look.text}">${label}</text>` +
    `<circle cx="${x + 20}" cy="${y + 24}" r="4.3" fill="#fff" stroke="${look.dot}" stroke-width="1.5"/>`
  );
}

function map(): string {
  let grid = "";
  for (let x = 150; x < 860; x += 23) grid += `M${x} -80V640`;
  for (let y = -80; y < 640; y += 19) grid += `M150 ${y}H860`;
  const place = (x: number, y: number, s: string, rot = 0) =>
    `<text x="${x}" y="${y}" font-family="${SANS}" font-size="6.6" font-style="italic" letter-spacing=".7" fill="#8b8c96"${rot ? ` transform="rotate(${rot} ${x} ${y})"` : ""}>${s}</text>`;
  const pins = PINS.map((p) => {
    const top = RUNS[p.run]?.score ?? 0;
    return (
      `<g data-k="pin-${p.k}" class="pin scored">` +
      `<g class="p-off">${pinBox(p.x, p.y, p.letter, `– ${p.name} ${p.more}`, "off")}</g>` +
      `<g class="p-on">${pinBox(p.x, p.y, p.letter, `${top} ${p.name} ${p.more}`, "on")}</g></g>`
    );
  }).join("");
  return (
    `<g clip-path="url(#${P}-map)">` +
    `<rect x="318" y="109" width="362" height="343" fill="#e7e7ec"/>` +
    // blocks, the small streets, the river, then the large streets over it
    `<g transform="rotate(-17 500 280)">` +
    `<path d="M380 150h69v57h-69zM541 264h46v38h-46zM334 321h69v38h-69zM610 131h46v76h-46zM472 378h92v38h-92zM288 207h46v57h-46z" fill="#dedfe5"/>` +
    `<path d="${grid}" stroke="#f3f3f6" stroke-width="1.1" fill="none"/></g>` +
    `<path d="M300 226C372 190 424 262 500 232S612 150 700 170" fill="none" stroke="#d3d6e6" stroke-width="27" stroke-linecap="round"/>` +
    `<path d="M318 204C440 180 560 300 680 284" fill="none" stroke="#bfc0cb" stroke-width="1.3" stroke-dasharray="4 3"/>` +
    `<path d="M318 306L680 252M468 109L502 452M318 404C420 380 560 424 680 384M590 109L628 452" fill="none" stroke="#fbfbfd" stroke-width="3.4"/>` +
    place(410, 231, "Vltava", -8) +
    place(610, 172, "KARLÍN") +
    place(332, 372, "OLD TOWN") +
    place(634, 346, "ŽIŽKOV") +
    place(520, 420, "VINOHRADY") +
    // the legend
    `<rect x="326" y="117" width="164" height="16" fill="#fff" opacity=".92"/>` +
    `<rect x="332" y="121.5" width="7" height="7" fill="${N.accent}"/><text class="nm" x="343" y="128" font-size="7.2" fill="${N.muted}">strong</text>` +
    `<rect x="376.5" y="122" width="6" height="6" fill="none" stroke="${N.amber}"/><text class="nm" x="387" y="128" font-size="7.2" fill="${N.muted}">maybe</text>` +
    `<rect x="416.5" y="122" width="6" height="6" fill="none" stroke="${N.line2}"/><text class="nm" x="427" y="128" font-size="7.2" fill="${N.muted}">not scored</text>` +
    pinBox(424, 246, "M", "69 Miskovia +5", "maybe") +
    pinBox(566, 268, "W", "– Wimbrix +2", "off") +
    `<circle cx="566" cy="216" r="4.3" fill="#fff" stroke="${N.accent}" stroke-width="1.5"/><circle cx="580" cy="220" r="4.3" fill="#fff" stroke="${N.accent}" stroke-width="1.5"/>` +
    pins +
    // the badge every app on golem shows
    `<g data-k="badge"><rect x="598" y="414" width="74" height="30" fill="#1a110a" stroke="#d8894a" stroke-width="1.4"/>` +
    `<g shape-rendering="crispEdges">${GOLEM_CELLS.map((c) => `<rect x="${604 + c.x * 2.8}" y="${420.5 + c.y * 2.8}" width="2.9" height="2.9" fill="#d8894a"/>`).join("")}` +
    `<rect x="${604 + 3 * 2.8}" y="${420.5 + 2.8}" width="2.9" height="2.9" fill="#1a110a"/><rect x="${604 + 5 * 2.8}" y="${420.5 + 2.8}" width="2.9" height="2.9" fill="#1a110a"/></g>` +
    `<text class="nm" x="636" y="425.5" font-size="5.2" letter-spacing="1" fill="#c9b59a">RUN BY</text>` +
    `<text class="nm" x="636" y="437.5" font-size="11" font-weight="700" fill="#fff">golem</text></g>` +
    `</g>`
  );
}

function appWindow(): string {
  return (
    `<rect x="35" y="37" width="652" height="424" rx="9" fill="${INK}" opacity=".16"/>` +
    `<rect x="28" y="28" width="652" height="424" rx="8" fill="${N.paper}"/>` +
    `<g clip-path="url(#${P}-win)">` +
    `<rect x="28" y="28" width="652" height="22" fill="#EFE3CB"/>` +
    [42, 54, 66].map((x) => `<circle cx="${x}" cy="39" r="3.3" fill="${CREAM}" stroke="${INK}" stroke-width="1.5"/>`).join("") +
    `<text class="nm" x="354" y="42.5" text-anchor="middle" font-size="9" fill="#5A3A1E">App</text>` +
    `<path d="M28 50H680" stroke="${INK}" stroke-width="2"/>` +
    header() +
    list() +
    map() +
    `</g>` +
    `<rect x="28" y="28" width="652" height="424" rx="8" fill="none" stroke="${INK}" stroke-width="2.6"/>`
  );
}

// ---- the golem under the window ----

const cellOutline = (x: number, y: number) =>
  `<rect x="${GX + x * C - 2.4}" y="${GY + y * C - 2.4}" width="${C + 4.8}" height="${C + 4.8}" fill="${INK}"/>`;
const cellFill = (x: number, y: number) =>
  `<rect x="${GX + x * C}" y="${GY + y * C}" width="${C}" height="${C}" fill="#9C6B3C" stroke="#7E5530" stroke-width="0.7"/>`;

function golem(): string {
  const isArm = (x: number, y: number) => (x === 0 || x === 8) && y > 2;
  const body = GOLEM_CELLS.filter((c) => !isArm(c.x, c.y));
  const arm = (x: number, k: string) =>
    `<g data-k="${k}" class="arm">${[3, 4].map((y) => cellOutline(x, y)).join("")}${[3, 4].map((y) => cellFill(x, y)).join("")}</g>`;
  const eye = (x: number) =>
    `<rect class="open" x="${GX + x * C}" y="${GY + C}" width="${C}" height="${C}" fill="#2A1408"/>` +
    `<path class="shut" d="M${GX + x * C + 3} ${GY + C + 9.5}h10" stroke="${INK}" stroke-width="2.6" stroke-linecap="round"/>`;
  return (
    `<ellipse cx="${GX + 4.5 * C}" cy="${GY + 6 * C + 3}" rx="92" ry="6" fill="${INK}" opacity=".13"/>` +
    `<g shape-rendering="crispEdges">${body.map((c) => cellOutline(c.x, c.y)).join("")}</g>` +
    arm(0, "armL") +
    arm(8, "armR") +
    `<g shape-rendering="crispEdges">${body.map((c) => cellFill(c.x, c.y)).join("")}</g>` +
    `<g data-k="eyes">${eye(3)}${eye(5)}</g>`
  );
}

/** A rolled scroll, drawn around 0,0: the order on its way to the golem. */
function scroll(): string {
  return (
    `<path d="M-22 -7H22V7H-22Z" fill="${CREAM}" stroke="${INK}" stroke-width="2.5"/>` +
    `<circle cx="-22" cy="0" r="8" fill="${CREAM}" stroke="${INK}" stroke-width="2.5"/>` +
    `<circle cx="22" cy="0" r="8" fill="${CREAM}" stroke="${INK}" stroke-width="2.5"/>` +
    `<path d="M-11 -2H11M-11 2.5H5" stroke="${INK}" stroke-width="1.75" stroke-linecap="round"/>`
  );
}

function parchment(): string {
  const star = (x: number, y: number, d: number) =>
    `<path class="star" style="animation-delay:${d}s" d="M${x - 6} ${y}H${x + 6}M${x} ${y - 6}V${y + 6}" stroke="#A8916F" stroke-width="1.6"/>`;
  return (
    `<rect width="730" height="600" fill="url(#${P}-paper)"/><rect width="730" height="600" fill="url(#${P}-hatch)"/>` +
    star(64, 492, 0) +
    star(486, 484, 1.3) +
    star(22, 566, 2.1) +
    `<path d="M24 ${GY + 6 * C + 3}H696" stroke="#7A5A3A" stroke-width="1.5" opacity=".55"/>` +
    golem() +
    appWindow() +
    `<text x="272" y="546" text-anchor="middle" font-family="${SERIF}" font-style="italic" font-size="40" fill="#5A3A1E">Golem, score these ten.</text>` +
    `<g data-k="fly" class="fly gone">${scroll()}</g>` +
    `<g data-k="ptr" class="ptr gone"><path d="M0 0V17L4.6 13.2L7.6 20L10.4 18.8L7.4 12.2H13Z" fill="#fff" stroke="${N.ink}" stroke-width="1.3" stroke-linejoin="round"/></g>`
  );
}

// ---- the screen ----

const TEAR: [number, number][] = [];
for (let y = 0, i = 0; y <= 600; y += 30, i++) TEAR.push([i % 2 ? 718 : 706, y + (i % 3) * 3]);
const tearPts = TEAR.map(([x, y]) => `${x},${y}`).join(" ");

function screen(): string {
  let grid = "";
  for (let x = 722; x < 1200; x += 34) grid += `<path d="M${x} 0V600"/>`;
  for (let y = 10; y < 600; y += 34) grid += `<path d="M706 ${y}H1200"/>`;
  const rain = [
    [1184, 470, "101", 0],
    [1150, 500, "01", 2.4],
    [1120, 520, "110", 4.1],
  ]
    .map(
      ([x, y, s, d]) =>
        `<g class="rain2" style="animation-delay:${d}s">${String(s)
          .split("")
          .map((ch, i) => `<text x="${x}" y="${Number(y) + i * 22}" text-anchor="middle">${ch}</text>`)
          .join("")}</g>`,
    )
    .join("");
  return (
    `<polygon points="${tearPts} 1200,600 1200,0" fill="#0B1311"/>` +
    `<polyline points="${tearPts}" fill="none" stroke="#00000033" stroke-width="5" transform="translate(-3 0)"/>` +
    `<polyline points="${tearPts}" fill="none" stroke="#FFFFFF22" stroke-width="1.2"/>` +
    `<g clip-path="url(#${P}-screen)"><g stroke="#15241F" stroke-width="1">${grid}</g>${rain}</g>` +
    screenText(SLOTS, 552)
  );
}

/** What the screen says: the caption, the log lines and the prompt. */
function screenText(slotCount: number, promptY: number): string {
  const shown = allLines().slice(-slotCount);
  let slots = "";
  for (let i = 0; i < slotCount; i++) {
    const y = 128 + i * 21;
    const ln = shown[i];
    slots +=
      `<text data-k="l${i}" class="ln ${ln?.c ?? ""}" x="748" y="${y}" xml:space="preserve">${esc(ln?.l ?? "")}</text>` +
      `<text data-k="r${i}" class="ln ${ln?.c ?? ""}" x="1166" y="${y}" text-anchor="end">${esc(ln?.r ?? "")}</text>`;
  }
  return (
    `<text class="ln title" x="748" y="70">ON YOUR SERVER</text>` +
    `<path d="M748 90H1166" stroke="#1D3A2E" stroke-width="1"/>` +
    slots +
    `<text class="prompt" x="748" y="${promptY}"><tspan fill="#E8FFF2">$</tspan> golem serve<tspan class="cursor"> ▮</tspan></text>`
  );
}

const LABEL =
  "the window of newMonday, a job-search app, with a list of job postings, a map and the button Score the best 10 here. A small badge in its corner says run by golem. Under the window stands the clay golem. On a dark screen: what golem serve gets and answers when the button is pressed. Ten calls start the workflow score_one, each with one step, its cost and the score it returns, and one call reads how much the user has spent today.";

function defs(w: number, h: number): string {
  return (
    `<linearGradient id="${P}-paper" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#F1E6D2"/><stop offset="1" stop-color="#E6D6BA"/></linearGradient>` +
    `<pattern id="${P}-hatch" width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(35)"><path d="M0 0V9" stroke="#DCCAAB" stroke-width="0.8" opacity="0.55"/></pattern>` +
    `<clipPath id="${P}-card"><rect width="${w}" height="${h}" rx="22"/></clipPath>` +
    `<clipPath id="${P}-win"><rect x="28" y="28" width="652" height="424" rx="8"/></clipPath>` +
    `<clipPath id="${P}-map"><rect x="318.5" y="109" width="361.5" height="343"/></clipPath>` +
    `<clipPath id="${P}-screen"><polygon points="${tearPts} 1200,600 1200,0"/></clipPath>`
  );
}

/** The whole picture, in its end state: ten postings scored. The page reads without the script. */
export function sceneSvg(): string {
  P = "ss";
  return (
    `<svg class="wide" viewBox="0 0 1200 600" role="img" aria-label="Left, on parchment: ${LABEL}">` +
    `<defs>${defs(1200, 600)}</defs>` +
    `<g clip-path="url(#${P}-card)">${parchment()}${screen()}</g>` +
    `</svg>`
  );
}

/** The same picture for a narrow screen: the app on top, the screen under it. */
export function sceneSvgTall(): string {
  P = "st";
  const S = 1.56;
  const top = 592;
  const H = 1210;
  const pts: string[] = [];
  for (let x = 0, i = 0; x <= 720; x += 30, i++) pts.push(`${x + (i % 3) * 3},${i % 2 ? top + 12 : top}`);
  let grid = "";
  for (let x = 20; x < 708; x += 44) grid += `M${x} ${top}V${H}`;
  for (let y = top + 30; y < H; y += 44) grid += `M0 ${y}H708`;
  return (
    `<svg class="tall" viewBox="0 0 708 ${H}" role="img" aria-label="On top, on parchment: ${LABEL}">` +
    `<defs>${defs(708, H)}</defs>` +
    `<g clip-path="url(#${P}-card)">${parchment()}` +
    `<polygon points="${pts.join(" ")} 720,${H} 0,${H}" fill="#0B1311"/>` +
    `<polyline points="${pts.join(" ")}" fill="none" stroke="#FFFFFF22" stroke-width="1.2"/>` +
    `<path d="${grid}" stroke="#15241F" stroke-width="1" fill="none"/>` +
    `<g transform="translate(${28 - 748 * S} ${top + 10}) scale(${S})">${screenText(SLOTS_TALL, 352)}</g>` +
    `</g></svg>`
  );
}

// ---- the story ----

type Els = Record<string, SVGGraphicsElement>;

function collect(root: Element): Els {
  const out: Els = {};
  root.querySelectorAll<SVGGraphicsElement>("[data-k]").forEach((el) => (out[el.dataset.k ?? ""] = el));
  return out;
}

const at = (el: SVGGraphicsElement | undefined, x: number, y: number, s = 1) => {
  if (el) el.style.transform = `translate(${x}px,${y}px) scale(${s})`;
};
const show = (el: SVGGraphicsElement | undefined, on: boolean) => el?.classList.toggle("gone", !on);

function paint(e: Els, lines: Line[]) {
  let n = 0;
  while (e[`l${n}`]) n++;
  const shown = lines.slice(-n);
  for (let i = 0; i < n; i++) {
    const ln = shown[i];
    const l = e[`l${i}`];
    const r = e[`r${i}`];
    if (l) {
      l.textContent = ln?.l ?? "";
      l.setAttribute("class", `ln ${ln?.c ?? ""}`);
    }
    if (r) {
      r.textContent = ln?.r ?? "";
      r.setAttribute("class", `ln ${ln?.c ?? ""}`);
    }
  }
}

/** The picture at rest: the end state, with the golem awake. Also what reduced motion shows. */
export function stillScene(root: Element): void {
  root.classList.add("awake");
}

/** Runs the story in a loop while the picture is on screen. Returns a function that stops it. */
export function playScene(root: Element): () => void {
  const e = collect(root);
  let dead = false;
  let visible = false;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const wait = (ms: number) =>
    new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => {
        timers.delete(t);
        if (dead) reject(new Error("stopped"));
        else resolve();
      }, ms);
      timers.add(t);
    });
  const seen = new IntersectionObserver((x) => (visible = x[0]?.isIntersecting ?? false), { threshold: 0.25 });
  seen.observe(root);

  let lines: Line[] = [];
  const say = (ln: Line | undefined) => {
    if (!ln) return;
    lines.push(ln);
    paint(e, lines);
  };
  const scored = (done: number) => {
    ROWS.forEach((_, i) => e[`row${i}`]?.classList.toggle("scored", i < done));
    PINS.forEach((p) => e[`pin-${p.k}`]?.classList.toggle("scored", p.run < done));
    if (e.cnt) e.cnt.textContent = count(done);
    if (e.sec) e.sec.textContent = done >= ROWS.length ? "SCORED · BEST FIRST" : "NOT SCORED YET";
  };

  function reset() {
    root.classList.remove("awake");
    lines = [];
    paint(e, lines);
    scored(0);
    ROWS.forEach((_, i) => e[`row${i}`]?.classList.remove("working"));
    show(e.fly, false);
    e.ptr?.classList.add("jump");
    at(e.ptr, 262, 318);
    show(e.ptr, false);
  }

  async function story() {
    reset();
    await wait(1300);
    // the user presses the button
    e.ptr?.classList.remove("jump");
    show(e.ptr, true);
    await wait(60);
    at(e.ptr, BTN.x + 104, BTN.y + 11);
    await wait(950);
    e.btn?.classList.add("down");
    await wait(170);
    e.btn?.classList.remove("down");
    // the order goes to the golem, and the golem wakes
    e.fly?.classList.add("jump");
    at(e.fly, BTN.x + BTN.w / 2, BTN.y + BTN.h / 2, 0.7);
    show(e.fly, true);
    await wait(60);
    e.fly?.classList.remove("jump");
    at(e.fly, GX + 4.5 * C, GY + 1.5 * C, 0.4);
    await wait(380);
    show(e.ptr, false);
    await wait(420);
    show(e.fly, false);
    root.classList.add("awake");
    await wait(450);
    // ten runs: the first five are the rows on screen
    for (let i = 0; i < RUNS.length; i++) {
      const fast = i >= ROWS.length;
      const [post, step, end] = runLines(i);
      e[`row${i}`]?.classList.add("working");
      say(post);
      await wait(fast ? 150 : 300);
      e.armR?.classList.add("up");
      await wait(fast ? 180 : 420);
      e.armR?.classList.remove("up");
      say(step);
      await wait(fast ? 130 : 300);
      say(end);
      e[`row${i}`]?.classList.remove("working");
      scored(i + 1);
      await wait(fast ? 150 : 380);
    }
    await wait(500);
    say(USAGE[0]);
    await wait(350);
    say(USAGE[1]);
    await wait(5200);
  }

  void (async () => {
    try {
      for (;;) {
        while (!visible || document.hidden) await wait(400);
        await story();
      }
    } catch {
      // stopped
    }
  })();

  return () => {
    dead = true;
    seen.disconnect();
    timers.forEach(clearTimeout);
    timers.clear();
  };
}
