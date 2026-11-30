/** Drag/nudge/resize math for the editor's stage overlay. Pure — no DOM.
 *  Spec: docs/superpowers/specs/2026-11-30-layer-editing-ui-design.md §5.4, §5.8. */
import type { Action, Framing, StagePoint } from "@/engine/deck/types";
import { descriptorFor } from "@/lib/editor/registry";

export const SNAP = 0.01;
export const NUDGE = 0.005;
export const NUDGE_BIG = 0.05;
/** Registry `media.width` range. */
export const TILE_WIDTH = { min: 0.05, max: 0.6 } as const;
/** Registry `media_move.scale` range. */
export const TILE_SCALE = { min: 0.2, max: 3 } as const;
/** Where an unset `pos` is drawn (the old PosHandle default). */
export const DEFAULT_HANDLE_POS: StagePoint = { x: 0.1, y: 0.2 };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** The point a drag on this action moves and the key it writes. `world`: the point lives in the
 *  camera world (tiles, note sources) rather than the fixed text layer. `set`: the key exists. */
export interface Anchor { key: "pos" | "to"; point: StagePoint; world: boolean; set: boolean }
export function anchorOf(a: Action | undefined): Anchor | null {
  if (!a) return null;
  if (a.kind === "media_move") return { key: "to", point: a.to, world: true, set: true };
  const d = descriptorFor(a as unknown as Pick<Action, "kind"> & Record<string, unknown>);
  if (!d.schema.some((f) => f.key === "pos.x")) return null;
  const pos = (a as { pos?: StagePoint }).pos;
  return { key: "pos", point: pos ?? DEFAULT_HANDLE_POS, world: a.kind === "media" || a.kind.startsWith("note_"), set: !!pos };
}

export function dragPoint(start: StagePoint, dx: number, dy: number, opts: { axisLock?: boolean; snap?: boolean } = {}): StagePoint {
  let ddx = dx, ddy = dy;
  if (opts.axisLock) { if (Math.abs(dx) >= Math.abs(dy)) ddy = 0; else ddx = 0; }
  let x = clamp(start.x + ddx, 0, 1);
  let y = clamp(start.y + ddy, 0, 1);
  if (opts.snap !== false) {
    if (Math.abs(x - 0.5) <= SNAP) x = 0.5;
    if (Math.abs(y - 0.5) <= SNAP) y = 0.5;
  }
  return { x: r3(x), y: r3(y) };
}

export function nudge(p: StagePoint, key: string, big: boolean): StagePoint | null {
  const d = big ? NUDGE_BIG : NUDGE;
  const v = key === "ArrowLeft" ? [-d, 0] : key === "ArrowRight" ? [d, 0] : key === "ArrowUp" ? [0, -d] : key === "ArrowDown" ? [0, d] : null;
  return v ? { x: r3(clamp(p.x + v[0], 0, 1)), y: r3(clamp(p.y + v[1], 0, 1)) } : null;
}

/** A centred tile's width when its corner is dragged to `pointerX` (world fractions). */
export function resizeTileWidth(centerX: number, pointerX: number): number {
  return r3(clamp(Math.abs(pointerX - centerX) * 2, TILE_WIDTH.min, TILE_WIDTH.max));
}

export function scaleForWidth(width: number, baseWidth: number): number {
  return Math.round(clamp(width / baseWidth, TILE_SCALE.min, TILE_SCALE.max) * 100) / 100;
}

/** Inverse of cameraTransform: a screen fraction to the world fraction under framing `f`. */
export function screenToWorld(f: Framing, sx: number, sy: number): StagePoint {
  return { x: (sx - 0.5) / f.zoom + f.x, y: (sy - 0.5) / f.zoom + f.y };
}

/** A pointer delta (px) as a stage-fraction delta in a space zoomed by `zoom` (1 = screen). */
export function worldDelta(dxPx: number, dyPx: number, rect: { width: number; height: number }, zoom: number): { dx: number; dy: number } {
  return { dx: dxPx / rect.width / zoom, dy: dyPx / rect.height / zoom };
}

export function samePoint(a: StagePoint, b: StagePoint): boolean {
  return Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9;
}
