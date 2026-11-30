/** What the editor's stage overlay boxes at a beat-local time: media tiles from the pure media
 *  reducer, a media_move's start/end, and a camera move's start/target frames. Pure — no DOM.
 *  Spec: docs/superpowers/specs/2026-11-30-layer-editing-ui-design.md §5.3, §5.5. */
import type { Action, Framing } from "@/engine/deck/types";
import { beatTimeline, foldAt } from "@/engine/authoring/beat-clock";
import { mediaStateAt } from "@/engine/deck/media-state";
import { cameraAt, clampFraming, type CameraEvent } from "@/engine/authoring/camera-clock";

/** CinematicSlide makeMediaEl's `a.width ?? 0.18`. */
export const DEFAULT_TILE_WIDTH = 0.18;

export interface TileGeom { id: string; x: number; y: number; scale: number; width: number; baseWidth: number; src?: string; label?: string; round?: boolean }
/** `ownerIndex`: the action a drag on this box edits — the last reached media_move for the tile, else its media action. */
export interface TileItem extends TileGeom { opacity: number; ownerIndex: number }

type MediaAction = Extract<Action, { kind: "media" }>;

function geom(id: string, show: MediaAction | undefined, x: number, y: number, scale: number): TileGeom {
  const baseWidth = show?.width ?? DEFAULT_TILE_WIDTH;
  return { id, x, y, scale, baseWidth, width: baseWidth * scale, src: show?.src, label: show?.label, round: show?.round };
}

/** Tiles on screen at `t`. A tile whose owner is `keep` (the selected action) is kept even at
 *  opacity 0 — at a media action's own start its entrance has not begun, and selecting its row seeks there. */
export function tilesAt(timeline: Action[], t: number, opts: { keep?: number } = {}): TileItem[] {
  const fold = foldAt(timeline, t);
  const state = mediaStateAt(fold, t);
  const show = new Map<string, MediaAction>();
  const owner = new Map<string, number>();
  for (const f of fold) {
    const a = f.action;
    if (a.kind === "media") { show.set(a.id, a); owner.set(a.id, f.index); }
    else if (a.kind === "media_move" && show.has(a.id)) owner.set(a.id, f.index);
  }
  const out: TileItem[] = [];
  for (const [id, s] of state) {
    const ownerIndex = owner.get(id);
    if (ownerIndex == null) continue;
    if (s.opacity <= 0 && ownerIndex !== opts.keep) continue;
    out.push({ ...geom(id, show.get(id), s.x, s.y, s.scale), opacity: s.opacity, ownerIndex });
  }
  return out;
}

/** A media_move's start (the tile as it stands when the move begins; null when it is not on
 *  screen then) and its end (`to`, at the move's scale). */
export function moveSpan(timeline: Action[], index: number): { from: TileGeom | null; to: TileGeom } | null {
  const a = timeline[index];
  if (a?.kind !== "media_move") return null;
  const start = beatTimeline(timeline)[index].start;
  const before = foldAt(timeline, start).filter((f) => f.index < index);
  const cur = mediaStateAt(before, start).get(a.id);
  let show: MediaAction | undefined;
  for (let i = index - 1; i >= 0 && !show; i--) {
    const b = timeline[i];
    if (b.kind === "media" && b.id === a.id) show = b;
  }
  const from = cur && cur.opacity > 0 ? geom(a.id, show, cur.x, cur.y, cur.scale) : null;
  const scale = a.scale ?? cur?.scale ?? 1;
  return { from, to: geom(a.id, show, a.to.x, a.to.y, scale) };
}

/** A camera action's start framing (events strictly before its deck start, as effectiveZoom
 *  reads them) and its target (`to` over the start, at `zoom`). */
export function cameraSpan(events: CameraEvent[], deckStart: number, to: { x?: number; y?: number }, zoom: number): { from: Framing; to: Framing } {
  const from = cameraAt(events.filter((e) => e.start < deckStart - 1e-9), deckStart);
  return { from, to: clampFraming({ x: to.x ?? from.x, y: to.y ?? from.y, zoom }) };
}

/** A framing as a stage-fraction rect: 1/zoom of the stage, centred on x,y. */
export function frameRect(f: Framing): { left: number; top: number; width: number; height: number } {
  const s = 1 / f.zoom;
  return { left: f.x - s / 2, top: f.y - s / 2, width: s, height: s };
}

const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
/** Pan a framing by a world delta, clamped to the stage and rounded to 4 decimals. */
export function panFrame(f: Framing, dx: number, dy: number): Framing {
  const c = clampFraming({ zoom: f.zoom, x: f.x + dx, y: f.y + dy });
  return clampFraming({ zoom: c.zoom, x: r4(c.x), y: r4(c.y) });
}
