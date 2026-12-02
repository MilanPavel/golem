import { CELLS } from "./pixel-golem.tsx";
import { cn } from "./cn.ts";

/**
 * Which picture: a golem beside a tall stack of pages, three small golems, a big golem with a small one, or one resting.
 * The last five are the golem's card on a workflow page: reading (all is well), puzzled (the last run failed), away (a run is
 * on), cheer (a run just finished) and sleep (it has never run).
 */
export type GolemSceneKind = "pages" | "team" | "pair" | "rest" | "read" | "puzzled" | "away" | "cheer" | "sleep";

const WIDTH = 88;
const HEIGHT = 64;
const GROUND = 61;

/** The scenes of the golem's card are wider, with room for a stack of pages and a word. */
const WIDE_KINDS: readonly GolemSceneKind[] = ["read", "puzzled", "away", "cheer", "sleep"];
const WIDE_WIDTH = 160;
const WIDE_HEIGHT = 72;
const WIDE_GROUND = 62;

/** The figure with both arms up. */
const CHEER_ART = ["b..bbb..b", "b.bdbdb.b", "bbbbbbbbb", "..bbbbb..", "..bbbbb..", "..bb.bb.."] as const;
const CHEER_CELLS = CHEER_ART.flatMap((row, y) => [...row].flatMap((char, x) => (char === "b" || char === "d" ? [{ x, y, eye: char === "d" }] : [])));

/** One golem from the figure's cells, each cell `s` wide. Closed eyes are a thin bar. */
function Golem({ x, y, s, closed = false, cheer = false }: { x: number; y: number; s: number; closed?: boolean; cheer?: boolean }) {
  return (
    <g>
      {(cheer ? CHEER_CELLS : CELLS).map((cell) =>
        cell.eye && closed ? (
          <rect key={`${cell.x}-${cell.y}`} x={x + cell.x * s} y={y + cell.y * s + s * 0.55} width={s} height={s * 0.25} className="fill-golem-eye" />
        ) : (
          <rect key={`${cell.x}-${cell.y}`} x={x + cell.x * s} y={y + cell.y * s} width={s} height={s} className={cell.eye ? "fill-golem-eye" : "fill-golem-body"} />
        ),
      )}
    </g>
  );
}

function Page({ x, y, w = 30 }: { x: number; y: number; w?: number }) {
  return (
    <g>
      <rect x={x} y={y} width={w} height={9} className="fill-surface stroke-line-strong" strokeWidth={1} />
      <rect x={x + 3} y={y + 3} width={w - 9} height={1.6} className="fill-line-strong" />
    </g>
  );
}

const PAGES: ReadonlyArray<readonly [number, number]> = [
  [52, 52],
  [50, 44],
  [53, 36],
  [50, 28],
  [52, 20],
  [50, 12],
  [53, 4],
];

const WIDE_STACK: ReadonlyArray<readonly [number, number]> = [
  [104, 52],
  [102, 42],
  [105, 32],
  [102, 22],
];

/** A short word or mark in the picture. */
function Mark({ x, y, size = 11, className = "fill-faint", children }: { x: number; y: number; size?: number; className?: string; children: string }) {
  return (
    <text x={x} y={y} fontSize={size} fontWeight={600} className={cn("font-ui", className)}>
      {children}
    </text>
  );
}

/** The scenes of the golem's card. Nothing moves in them, so nothing changes under reduced motion. */
function WideScene({ kind }: { kind: GolemSceneKind }) {
  const stack = WIDE_STACK.map(([x, y]) => <Page key={`${x}-${y}`} x={x} y={y} w={36} />);
  return (
    <>
      <rect x={0} y={WIDE_GROUND} width={WIDE_WIDTH} height={1.5} className="fill-line-strong" />
      {kind === "read" ? (
        <>
          {stack}
          <Golem x={24} y={32} s={5} />
        </>
      ) : null}
      {kind === "sleep" ? (
        <>
          <Golem x={52} y={32} s={5} closed />
          <Mark x={104} y={26} size={10}>
            z
          </Mark>
          <Mark x={112} y={17} size={8}>
            z
          </Mark>
        </>
      ) : null}
      {kind === "puzzled" ? (
        <>
          <g transform="rotate(-14 118 54)">
            <Page x={100} y={50} w={36} />
          </g>
          <Golem x={30} y={32} s={5} />
          <Mark x={80} y={24} size={15} className="fill-deny">
            ?
          </Mark>
        </>
      ) : null}
      {kind === "cheer" ? (
        <>
          <Page x={100} y={52} w={36} />
          <rect x={111} y={36} width={14} height={14} rx={7} className="fill-allow" />
          <path d="M114.5 43.2l2.6 2.6 4.6-5" className="stroke-bg" strokeWidth={1.8} fill="none" strokeLinecap="round" strokeLinejoin="round" shapeRendering="auto" />
          <Golem x={30} y={30} s={5} cheer />
        </>
      ) : null}
      {kind === "away" ? (
        <>
          {stack}
          {[30, 44, 58, 72].map((x, at) => (
            <rect key={x} x={x} y={WIDE_GROUND - 3 - (at % 2) * 2} width={4} height={2} className="fill-line-strong" />
          ))}
          <Mark x={22} y={34} size={9}>
            out on the path
          </Mark>
        </>
      ) : null}
    </>
  );
}

/**
 * A small picture made of the pixel golem, for a block that says what golem does. Decorative: the sentence beside it
 * carries the meaning. The colours come from the tokens, so it follows the theme.
 */
export function GolemScene({ kind, className }: { kind: GolemSceneKind; className?: string }) {
  if (WIDE_KINDS.includes(kind)) {
    return (
      <svg aria-hidden="true" focusable="false" viewBox={`0 0 ${WIDE_WIDTH} ${WIDE_HEIGHT}`} shapeRendering="crispEdges" data-scene={kind} className={cn("block h-auto w-full", className)}>
        <WideScene kind={kind} />
      </svg>
    );
  }
  return (
    <svg aria-hidden="true" focusable="false" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} shapeRendering="crispEdges" className={cn("block h-16 w-22 shrink-0", className)}>
      <rect x={0} y={GROUND} width={WIDTH} height={2} className="fill-line-strong" />
      {kind === "pages" ? (
        <>
          {PAGES.map(([x, y]) => (
            <Page key={`${x}-${y}`} x={x} y={y} />
          ))}
          <Golem x={4} y={35.8} s={4.2} />
        </>
      ) : null}
      {kind === "team" ? [2, 32, 62].map((x) => <Golem key={x} x={x} y={44.2} s={2.8} />) : null}
      {kind === "pair" ? (
        <>
          <Golem x={4} y={31} s={5} />
          <Golem x={58} y={44.2} s={2.8} />
        </>
      ) : null}
      {kind === "rest" ? <Golem x={14} y={25} s={6} closed /> : null}
    </svg>
  );
}
