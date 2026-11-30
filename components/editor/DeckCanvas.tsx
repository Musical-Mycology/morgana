"use client";
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArtStage, type ArtStageHandle } from "@/engine/components/ArtStage";
import { NoteField, type NoteFieldHandle } from "@/engine/components/NoteField";
import { renderBeatAt } from "@/engine/authoring/seek";
import { beatDuration } from "@/engine/authoring/beat-clock";
import { deckLayout } from "@/engine/authoring/deck-clock";
import { cameraAt, cameraEvents, cameraTransform } from "@/engine/authoring/camera-clock";
import { fadeAt, fadeEvents } from "@/engine/authoring/fade-clock";
import { paintFadeOverlay } from "@/engine/components/fade-overlay";
import type { Action } from "@/engine/deck/types";
import { textScaleStyle } from "@/engine/deck-doc";
import { useEditor } from "@/lib/editor/store";
import { beatLocation, type FlatBeat } from "@/lib/editor/flatten-beats";
import { ObjectsLayer } from "./ObjectsLayer";
import { StageOverlay } from "./StageOverlay";
import { ObjectStage, type ObjectStageHandle } from "./ObjectStage";
import { CameraPick, effectiveZoom, type CameraPickPoint } from "./CameraPick";

/** The editor previews a screen fade at most this strong so the beat stays editable (spec §4). */
export const CANVAS_FADE_CAP = 0.5;

export interface CanvasHandle { seek: (t: number) => void; play: () => void; pause: () => void; }

export const DeckCanvas = forwardRef<CanvasHandle, { flat: FlatBeat | null; onTime?: (t: number, duration: number) => void }>(
  function DeckCanvas({ flat, onTime }, ref) {
    const host = useRef<HTMLDivElement>(null);
    const art = useRef<ArtStageHandle>(null);
    const textHost = useRef<HTMLDivElement>(null);
    const objStage = useRef<ObjectStageHandle>(null);
    const notes = useRef<NoteFieldHandle>(null);
    const notesWorld = useRef<HTMLDivElement>(null);
    const fadeEl = useRef<HTMLDivElement>(null);
    const lastFade = useRef("");
    const lastCamera = useRef("none"); // last transform written to the notes world ("none" = never written)
    const t = useRef(0);
    const raf = useRef<number | null>(null);
    const [night, setNight] = useState(0.6);
    const [preview, setPreview] = useState(false);
    // What the overlay needs after each paint: the painted t, and a counter so it re-measures text.
    const [paint, setPaint] = useState({ t: 0, rev: 0 });
    const painted = () => setPaint((p) => ({ t: t.current, rev: p.rev + 1 }));
    const doc = useEditor((s) => s.doc);
    const selected = useEditor((s) => s.selected);
    const loc = doc ? beatLocation(doc, selected) : null;
    const scene = loc && doc ? doc.scenes[loc.sceneIdx] : null;
    const beatIndex = loc ? loc.beatIdx : 0;
    // Camera preview (spec §4): the deck-time framing at this beat's deck start + local t, on the art
    // and note worlds only. While picking, the full frame, so the pick rect reads against the stage.
    const selectedAction = useEditor((s) => s.selectedAction);
    const cameraPick = useEditor((s) => s.cameraPick);
    const pickAction = cameraPick && selectedAction != null && flat ? flat.beat.timeline[selectedAction] : undefined;
    const picking = pickAction?.kind === "camera";
    const sceneIdx = loc?.sceneIdx ?? -1;
    const camEvents = useMemo(() => (doc ? cameraEvents(doc) : []), [doc]);
    const beatStart = useMemo(() => {
      const span = doc && sceneIdx >= 0 ? deckLayout(doc).scenes[sceneIdx] : undefined;
      const b = span?.beats[beatIndex];
      return span && b ? span.start + b.start : 0;
    }, [doc, sceneIdx, beatIndex]);
    // draw() reads the camera inputs through a ref refreshed every render: play()'s rAF loop closes
    // over the draw from the render that started it, and must still see a pick or a doc edit.
    const fadeEv = useMemo(() => (doc ? fadeEvents(doc) : []), [doc]);
    const cam = useRef({ picking, camEvents, beatStart, fadeEv });
    useLayoutEffect(() => { cam.current = { picking, camEvents, beatStart, fadeEv }; });
    const dur = () => (flat ? beatDuration(flat.beat.timeline) : 0);
    const draw = () => {
      const c = cam.current;
      const tf = c.picking ? "none" : cameraTransform(cameraAt(c.camEvents, c.beatStart + t.current));
      if (tf !== lastCamera.current && notesWorld.current) { lastCamera.current = tf; notesWorld.current.style.transform = tf; }
      art.current?.setCamera(tf);
      if (fadeEl.current) lastFade.current = paintFadeOverlay(fadeEl.current, fadeAt(c.fadeEv, c.beatStart + t.current), lastFade.current, CANVAS_FADE_CAP);
      if (textHost.current && flat) renderBeatAt(flat.beat.timeline, t.current, { textHost: textHost.current, art: art.current, setNight, entryArt: flat.beat.art });
      if (scene) objStage.current?.renderAt(scene, beatIndex, t.current);
      if (scene) notes.current?.renderAt(scene, beatIndex, t.current);
    };
    const cancel = () => { if (raf.current != null) cancelAnimationFrame(raf.current); raf.current = null; };

    useImperativeHandle(ref, () => ({
      seek: (to) => { cancel(); t.current = Math.max(0, Math.min(dur(), to)); setPreview(t.current > 0); draw(); onTime?.(t.current, dur()); painted(); },
      pause: () => cancel(),
      play: () => {
        cancel(); setPreview(true);
        let last = performance.now();
        const step = (now: number) => {
          t.current = Math.min(dur(), t.current + (now - last) / 1000); last = now;
          draw(); onTime?.(t.current, dur()); painted();
          if (t.current < dur()) raf.current = requestAnimationFrame(step); else raf.current = null;
        };
        raf.current = requestAnimationFrame(step);
      },
    }), [flat, onTime]);

    // A different beat starts at 0. Keyed on the beat's identity, not on `flat`: the store rebuilds
    // `beats` on every commit, so `flat` changes on every edit. Declared first so a beat switch resets
    // before the [flat] effect below repaints.
    const beatKey = flat ? `${selected}:${flat.sceneId}/${flat.beat.id}` : "";
    useEffect(() => { cancel(); t.current = 0; setPreview(false); return cancel; }, [beatKey]);
    // Same beat, new content (an edit): pause, keep the playhead clamped to the new length, repaint there.
    useEffect(() => {
      cancel();
      t.current = Math.min(t.current, dur());
      setPreview(t.current > 0);
      draw(); onTime?.(t.current, dur()); painted();
    }, [flat]);
    useEffect(() => { draw(); painted(); }, [scene, beatIndex, camEvents, beatStart, fadeEv]);
    // Picking pauses canvas playback: the pick reads against a still, full-frame stage.
    useEffect(() => { if (picking) cancel(); draw(); painted(); }, [picking]);

    return (
      // Exactly 16:9 in any pane shape: the width is the smaller of the parent's width and the pane's
      // height x 16/9 (the editor's .ed__canvas is a size container; with none, cqh is the viewport
      // height), and the height follows from aspect-ratio. (A 100% width with a max-height cap went
      // wider than 16:9 in a short pane, so picks landed off.)
      <div ref={host} className="ed__canvas-host" style={{ position: "relative", flex: "none", width: "min(100%, 100cqh * 16 / 9)", aspectRatio: "16 / 9", margin: "auto", containerType: "size", overflow: "hidden", background: "var(--color-mm-dark-brown)", boxShadow: "0 4px 24px rgba(0,0,0,0.4)", ...textScaleStyle(doc?.meta) }}>
        {/* clipPlayback off: the editor paints through seek.ts (no deck clock), so a clip shows its
            in-point frame, paused (spec §4 "Editor canvas", §6). */}
        <ArtStage ref={art} nightlight={night} reduced={false} transparentBg clipPlayback={false} />
        {/* The camera's note world, as in BeatStage: carries NoteField's own z (2), display-only. The
            editor ObjectStage below stays unwrapped at full frame — its drag/resize handles' pointer
            math assumes an untransformed stage (spec §4). */}
        <div className="beat__world" ref={notesWorld} style={{ position: "absolute", inset: 0, transformOrigin: "0 0", pointerEvents: "none", zIndex: 2 }}>
          <NoteField ref={notes} reduced={false} />
        </div>
        {/* CinematicSlide's own `.cin` rule (position:relative) + `.cin__stage` (z-index:2) never apply here —
            CinematicSlide isn't mounted on this route, so this wrapper is otherwise static and paints BELOW
            NoteField's positioned z-index:2 regardless of DOM order. Pin it explicitly above notes (z-index:2)
            and below StageOverlay (5) / ObjectStage (6), matching BeatStage's effective art -> notes -> text -> objects order. */}
        {/* Display-only caption layer: renderBeatAt only ever paints text nodes here, nothing
            interactive. Every sibling layer in this stack states its pointer-events intent
            explicitly (NoteField, ObjectStage, ObjectsLayer, StageOverlay) — match that convention
            so this box doesn't silently swallow clicks meant for a future lower layer. */}
        <div className="cin" style={{ position: "absolute", inset: 0, zIndex: 3, pointerEvents: "none" }}><div className="cin__stage"><div ref={textHost} className="cin__text" style={{ position: "absolute", inset: 0, maxWidth: "none" }} data-testid="canvas-text" /></div></div>
        {/* Screen fade preview, capped at 50% so the beat stays editable (spec §4). z 4: over art, notes and
            text; under the pos handle (5) and objects (6). */}
        <div className="deck__fade" ref={fadeEl} aria-hidden style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 4 }} />
        <ObjectStage ref={objStage} scene={scene ?? { id: "", beats: [] }} active={preview} />
        {/* Editable outlines (spec §5.4). z 5: over art/notes/text/fade, under ObjectStage (6). Hidden
            while picking: the pick reads against a bare full-frame stage. */}
        {!picking && <StageOverlay hostRef={host} t={paint.t} rev={paint.rev} beatStart={beatStart} />}
        {!preview && <ObjectsLayer hostRef={host} />}
        {picking && <PickLayer action={pickAction} zoom={effectiveZoom(flat!.beat.timeline, selectedAction!, beatStart, camEvents)} />}
      </div>
    );
  },
);

/** Pick on canvas for the selected camera action: one click writes `to` whole ({...to, x, y}) — one
 *  undo step — and leaves pick mode; Esc just leaves it. `zoom` is the action's effective zoom. */
function PickLayer({ action, zoom }: { action: Extract<Action, { kind: "camera" }>; zoom: number }) {
  const selected = useEditor((s) => s.selected);
  const selectedAction = useEditor((s) => s.selectedAction);
  const updateAction = useEditor((s) => s.updateAction);
  const setCameraPick = useEditor((s) => s.setCameraPick);
  const to = action.to ?? {};
  const onPick = (p: CameraPickPoint) => {
    // A pick that lands on the current centre writes nothing (no undo entry).
    if (selectedAction != null && (p.x !== to.x || p.y !== to.y)) updateAction(selected, selectedAction, "to", { ...to, x: p.x, y: p.y });
    setCameraPick(false);
  };
  // A `to` without zoom keeps the zoom in effect: frame the pick rect at that (effectiveZoom).
  return <CameraPick zoom={zoom} at={to} onPick={onPick} onCancel={() => setCameraPick(false)} />;
}
