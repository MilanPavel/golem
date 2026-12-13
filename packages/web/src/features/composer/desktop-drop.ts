import { useEffect, useRef } from "react";

/** The event the desktop app raises on `window` for a file dragged over its window (it takes the drop before the page can). */
export const DESKTOP_DROP_EVENT = "golem-app-drop";

export type DesktopDrop = { phase: "enter" } | { phase: "leave" } | { phase: "drop"; paths: readonly string[] };

/** True inside the desktop app, which hands the page the paths of a dropped file (`window.__GOLEM_APP__.dropPaths`). */
export function canDropPaths(source: unknown = (globalThis as { __GOLEM_APP__?: unknown }).__GOLEM_APP__): boolean {
  return typeof source === "object" && source !== null && (source as { dropPaths?: unknown }).dropPaths === true;
}

/** What an event of the app says, or null for anything else. Only absolute paths count. */
export function readDesktopDrop(detail: unknown): DesktopDrop | null {
  if (typeof detail !== "object" || detail === null) return null;
  const { phase, paths } = detail as { phase?: unknown; paths?: unknown };
  if (phase === "enter" || phase === "leave") return { phase };
  if (phase !== "drop" || !Array.isArray(paths)) return null;
  const kept = paths.filter((path): path is string => typeof path === "string" && /^([/\\]|[A-Za-z]:[/\\])/.test(path));
  return kept.length === 0 ? null : { phase, paths: kept };
}

export type DropTarget = {
  /** The composer takes files: it has a draft and is not disabled. */
  accepting: boolean;
  setDragging: (on: boolean) => void;
  /** Runs when files are taken, to clear a notice about an earlier drop. */
  taken: () => void;
  addPaths: (paths: readonly string[]) => void;
};

/** One drag event of the app, for one composer: the highlight while it is over the window, the chips when it lands. */
export function handleDesktopDrop(drop: DesktopDrop, target: DropTarget): void {
  if (drop.phase === "enter" && target.accepting) return target.setDragging(true);
  target.setDragging(false);
  if (drop.phase !== "drop" || !target.accepting) return;
  target.taken();
  target.addPaths(drop.paths);
}

/** Listens for the desktop app's drag events while the composer is on screen. Does nothing in a browser. */
export function useDesktopDrop(target: DropTarget, enabled: boolean = canDropPaths()): void {
  const latest = useRef(target);
  useEffect(() => {
    latest.current = target;
  });
  useEffect(() => {
    if (!enabled) return;
    function onEvent(event: Event): void {
      const drop = readDesktopDrop((event as CustomEvent).detail);
      if (drop !== null) handleDesktopDrop(drop, latest.current);
    }
    window.addEventListener(DESKTOP_DROP_EVENT, onEvent);
    return () => window.removeEventListener(DESKTOP_DROP_EVENT, onEvent);
  }, [enabled]);
}
