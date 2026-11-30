// components/editor/StageOverlay.tsx
"use client";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import type { Action, Framing } from "@/engine/deck/types";
import { beatTimeline } from "@/engine/authoring/beat-clock";
import { cameraAt, cameraEvents, cameraTransform } from "@/engine/authoring/camera-clock";
import { useEditor } from "@/lib/editor/store";
import { usePointerDrag, type DragCtx } from "@/lib/editor/usePointerDrag";
import { cameraSpan, frameRect, moveSpan, panFrame, tilesAt, type TileGeom } from "@/lib/editor/stage-items";
import { anchorOf, dragPoint, nudge, resizeTileWidth, samePoint, scaleForWidth, screenToWorld, worldDelta } from "@/lib/editor/stage-drag";
import { effectiveZoom } from "./CameraPick";
import { RefThumb } from "./RefThumb";

export interface StageOverlayProps {
  hostRef: RefObject<HTMLDivElement | null>;
  /** Beat-local time the canvas last painted, and a counter bumped after every paint (re-measure text). */
  t: number;
  rev: number;
  /** The selected beat's deck start (s), for the camera clock. */
  beatStart: number;
}

interface TextBox { index: number; left: number; top: number; width: number; height: number }
/** A drag in flight: the action it edits, the offset so far in the box's own space, Shift, and (resize) the width. */
interface Preview { index: number; dx: number; dy: number; shift: boolean; width?: number }

const EMPTY: Action[] = [];
const pct = (v: number) => `${v * 100}%`;
const shiftOf = (c: DragCtx) => "shiftKey" in c.e && c.e.shiftKey;
const typing = (el: EventTarget | null) => {
  const n = el as HTMLElement | null;
  return !!n && (n.tagName === "INPUT" || n.tagName === "TEXTAREA" || n.tagName === "SELECT" || n.isContentEditable);
};
const rectStyle = (f: Framing): CSSProperties => {
  const r = frameRect(f);
  return { left: pct(r.left), top: pct(r.top), width: pct(r.width), height: pct(r.height) };
};

/** Editable outlines over the editor canvas (spec §5.4–5.9): tiles and positioned text on screen at
 *  the playhead, a point handle for other positioned actions, and start→end for a selected
 *  media_move or camera. Every gesture commits once, on release. */
export function StageOverlay({ hostRef, t, rev, beatStart }: StageOverlayProps) {
  const doc = useEditor((s) => s.doc);
  const beats = useEditor((s) => s.beats);
  const selected = useEditor((s) => s.selected);
  const selectedAction = useEditor((s) => s.selectedAction);
  const selectAction = useEditor((s) => s.selectAction);
  const updateAction = useEditor((s) => s.updateAction);

  const timeline = beats[selected]?.beat.timeline ?? EMPTY;
  const sel: Action | undefined = selectedAction != null ? timeline[selectedAction] : undefined;
  const events = useMemo(() => (doc ? cameraEvents(doc) : []), [doc]);
  const cam = cameraAt(events, beatStart + t);
  const tiles = useMemo(() => tilesAt(timeline, t, { keep: selectedAction ?? undefined }), [timeline, t, selectedAction]);

  const [texts, setTexts] = useState<TextBox[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const startDrag = usePointerDrag(hostRef);
  const origin = useRef({ x: 0, y: 0 });

  // Positioned text: measure the lines the canvas just painted (seek.ts tags each with its index).
  useLayoutEffect(() => {
    const host = hostRef.current;
    const hr = host?.getBoundingClientRect();
    if (!host || !hr || hr.width === 0 || hr.height === 0) { setTexts((p) => (p.length ? [] : p)); return; }
    const out: TextBox[] = [];
    host.querySelectorAll<HTMLElement>('[data-testid="canvas-text"] [data-action-index]').forEach((el) => {
      const index = Number(el.dataset.actionIndex);
      const a = timeline[index];
      if (a?.kind !== "text" || !a.pos) return;
      const r = el.getBoundingClientRect();
      out.push({ index, left: (r.left - hr.left) / hr.width, top: (r.top - hr.top) / hr.height, width: r.width / hr.width, height: r.height / hr.height });
    });
    setTexts(out);
  }, [rev, timeline, hostRef]);

  // Arrow keys nudge the selected action's point: one press, one write. Only a point that is set.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as EventTarget | null;
      // Window/document/body, or inside the canvas host; anywhere else (cue sheet, panels, buttons) keeps its own keys.
      const global = !(t instanceof Node) || t === document || t === document.body;
      if (!global && !hostRef.current?.contains(t as Node)) return;
      if (typing(e.target) || e.metaKey || e.ctrlKey || e.altKey || selectedAction == null) return;
      const anc = anchorOf(timeline[selectedAction]);
      if (!anc || !anc.set) return;
      const p = nudge(anc.point, e.key, e.shiftKey);
      if (!p) return;
      e.preventDefault();
      if (!samePoint(p, anc.point)) updateAction(selected, selectedAction, anc.key, p);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [timeline, selected, selectedAction, updateAction, hostRef]);

  /** The offset a move drag in flight gives `index`'s box: the same snapped/locked point the commit will write. */
  const dragged = (index: number): { ox: number; oy: number } => {
    if (!preview || preview.index !== index || preview.width != null) return { ox: 0, oy: 0 };
    const anc = anchorOf(timeline[index]);
    if (!anc) return { ox: 0, oy: 0 };
    const p = dragPoint(anc.point, preview.dx, preview.dy, { axisLock: preview.shift });
    return { ox: p.x - anc.point.x, oy: p.y - anc.point.y };
  };

  const commitPoint = (index: number, dx: number, dy: number, shift: boolean) => {
    const anc = anchorOf(timeline[index]);
    if (!anc) return;
    const p = dragPoint(anc.point, dx, dy, { axisLock: shift });
    if (!anc.set || !samePoint(p, anc.point)) updateAction(selected, index, anc.key, p);
  };

  /** Pointer-down that moves `index`'s point. A world box's pixel delta is divided by the current zoom. */
  const moveDown = (index: number, world: boolean) => (e: ReactPointerEvent) => {
    if (index !== selectedAction) selectAction(index);
    const zoom = world ? cam.zoom : 1;
    const delta = (c: DragCtx) => worldDelta(c.clientX - origin.current.x, c.clientY - origin.current.y, c.rect, zoom);
    startDrag(e, {
      onStart: (c) => { origin.current = { x: c.clientX, y: c.clientY }; },
      onMove: (c) => setPreview({ index, shift: shiftOf(c), ...delta(c) }),
      onCommit: (c) => {
        setPreview(null);
        if (!c.moved) return;
        const d = delta(c);
        commitPoint(index, d.dx, d.dy, shiftOf(c));
      },
    });
  };

  /** Corner drag on a tile box: `width` on a media owner, `scale` on a media_move owner. */
  const resizeDown = (index: number, g: TileGeom) => (e: ReactPointerEvent) => {
    const a = timeline[index];
    const widthAt = (c: DragCtx) => {
      const px = screenToWorld(cam, (c.clientX - c.rect.left) / c.rect.width, 0.5).x;
      const w = resizeTileWidth(g.x, px);
      return a?.kind === "media_move" ? scaleForWidth(w, g.baseWidth) * g.baseWidth : w;
    };
    startDrag(e, {
      onMove: (c) => setPreview({ index, dx: 0, dy: 0, shift: false, width: widthAt(c) }),
      onCommit: (c) => {
        setPreview(null);
        if (!c.moved) return;
        const w = widthAt(c);
        if (a?.kind === "media" && w !== (a.width ?? g.baseWidth)) updateAction(selected, index, "width", w);
        if (a?.kind === "media_move") {
          const s = scaleForWidth(w, g.baseWidth);
          if (s !== (a.scale ?? g.scale)) updateAction(selected, index, "scale", s);
        }
      },
    });
  };

  /** Drag the camera target frame: pans `to`, keeps its zoom, one write on release. */
  const camDown = (index: number, a: Extract<Action, { kind: "camera" }>, to: Framing) => (e: ReactPointerEvent) => {
    const delta = (c: DragCtx) => worldDelta(c.clientX - origin.current.x, c.clientY - origin.current.y, c.rect, cam.zoom);
    startDrag(e, {
      onStart: (c) => { origin.current = { x: c.clientX, y: c.clientY }; },
      onMove: (c) => setPreview({ index, shift: false, ...delta(c) }),
      onCommit: (c) => {
        setPreview(null);
        if (!c.moved) return;
        const d = delta(c);
        const f = panFrame(to, d.dx, d.dy);
        if (f.x !== to.x || f.y !== to.y) updateAction(selected, index, "to", { ...a.to, x: f.x, y: f.y });
      },
    });
  };

  const tileBox = (g: TileGeom, o: { index: number; testId: string; opacity?: number; active: boolean; ghost?: boolean; resizable?: boolean }) => {
    const off = o.ghost ? { ox: 0, oy: 0 } : dragged(o.index);
    const width = !o.ghost && preview?.index === o.index && preview.width != null ? preview.width : g.width;
    const style: CSSProperties = {
      left: pct(g.x + off.ox), top: pct(g.y + off.oy), width: pct(width),
      opacity: o.ghost ? 0.5 : Math.max(0.35, o.opacity ?? 1),
      pointerEvents: o.ghost ? "none" : "auto",
    };
    const cls = `ed__stage-box ed__stage-box--tile${o.active ? " ed__stage-box--active" : ""}${o.ghost ? " ed__stage-box--ghost" : ""}`;
    return (
      <div key={`${o.testId}-${g.id}-${o.index}`} data-testid={o.testId} data-index={o.index} data-kind="tile"
        className={cls} style={style} onPointerDown={o.ghost ? undefined : moveDown(o.index, true)}>
        {g.src
          ? <RefThumb refKey={g.src} className={`ed__stage-thumb${g.round ? " ed__stage-thumb--round" : ""}`} />
          : <div className="ed__stage-stub" />}
        <span className="ed__stage-tag">{g.label ?? g.id}</span>
        {o.resizable && <div data-testid="stage-box-resize" className="ed__stage-resize" onPointerDown={resizeDown(o.index, g)} />}
      </div>
    );
  };

  const moveSel = sel?.kind === "media_move" ? sel : undefined;
  const span = moveSel && selectedAction != null ? moveSpan(timeline, selectedAction) : null;
  const camSel = sel?.kind === "camera" ? sel : undefined;
  const frames = camSel && selectedAction != null
    ? cameraSpan(events, beatStart + beatTimeline(timeline)[selectedAction].start, camSel.to ?? {}, effectiveZoom(timeline, selectedAction, beatStart, events))
    : null;
  const anc = anchorOf(sel);
  const boxedText = sel?.kind === "text" && texts.some((b) => b.index === selectedAction);
  const showPoint = !!anc && selectedAction != null && sel?.kind !== "media" && sel?.kind !== "media_move" && !boxedText;
  const pointHandle = (world: boolean) => {
    if (!showPoint || anc!.world !== world) return null;
    const o = dragged(selectedAction!);
    return (
      <button data-testid="pos-handle" className="ed__pos-handle"
        style={{ left: pct(anc!.point.x + o.ox), top: pct(anc!.point.y + o.oy) }}
        onPointerDown={moveDown(selectedAction!, world)} />
    );
  };
  const endOff = span ? dragged(selectedAction!) : { ox: 0, oy: 0 };

  return (
    <div className="ed__stage" data-testid="stage-overlay">
      {/* Tiles, move paths, camera frames and note handles live in the camera world, as in the player. */}
      <div className="ed__stage-world" style={{ transform: cameraTransform(cam) }}>
        {/* Camera frames first, so tile boxes paint above and take clicks where they overlap. */}
        {frames && <div data-testid="stage-cam-from" className="ed__stage-frame ed__stage-frame--from" style={rectStyle(frames.from)} />}
        {frames && (
          <div data-testid="stage-cam-to" className="ed__stage-frame"
            style={rectStyle(preview?.index === selectedAction ? panFrame(frames.to, preview.dx, preview.dy) : frames.to)}
            onPointerDown={camDown(selectedAction!, camSel!, frames.to)} />
        )}
        {tiles.filter((g) => !(moveSel && g.id === moveSel.id)).map((g) =>
          tileBox(g, { index: g.ownerIndex, testId: "stage-box", opacity: g.opacity, active: g.ownerIndex === selectedAction, resizable: g.ownerIndex === selectedAction }))}
        {span?.from && (
          <svg className="ed__stage-path" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
            <line x1={span.from.x * 100} y1={span.from.y * 100} x2={(span.to.x + endOff.ox) * 100} y2={(span.to.y + endOff.oy) * 100} vectorEffect="non-scaling-stroke" />
          </svg>
        )}
        {span?.from && tileBox(span.from, { index: selectedAction!, testId: "stage-move-ghost", active: false, ghost: true })}
        {span && tileBox(span.to, { index: selectedAction!, testId: "stage-move-end", active: true, resizable: true })}
        {pointHandle(true)}
      </div>
      {texts.map((b) => {
        const o = dragged(b.index);
        return (
          <div key={b.index} data-testid="stage-box" data-index={b.index} data-kind="text"
            className={`ed__stage-box${b.index === selectedAction ? " ed__stage-box--active" : ""}`}
            style={{ left: pct(b.left + o.ox), top: pct(b.top + o.oy), width: pct(b.width), height: pct(b.height) }}
            onPointerDown={moveDown(b.index, false)} />
        );
      })}
      {pointHandle(false)}
    </div>
  );
}
