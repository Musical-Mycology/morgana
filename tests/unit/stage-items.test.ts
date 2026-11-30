import { describe, it, expect } from "vitest";
import { cameraSpan, frameRect, moveSpan, panFrame, tilesAt } from "@/lib/editor/stage-items";
import type { CameraEvent } from "@/engine/authoring/camera-clock";
import type { Action } from "@/engine/deck/types";

const T: Action[] = [
  { kind: "media", id: "logo", pos: { x: 0.3, y: 0.4 }, width: 0.2, durationMs: 500, label: "Logo" }, // 0: 0–0.5
  { kind: "wait", ms: 1000 },                                                                          // 1: 0.5–1.5
  { kind: "media_move", id: "logo", to: { x: 0.7, y: 0.4 }, scale: 1.5, durationMs: 800 },            // 2: 1.5–2.3
  { kind: "wait", ms: 500 },                                                                           // 3: 2.3–2.8
  { kind: "media_out", id: "logo", durationMs: 500 },                                                  // 4: 2.8–3.3
  { kind: "wait", ms: 1000 },                                                                          // 5
];

describe("tilesAt", () => {
  it("hides a tile at its own start (opacity 0) unless it is the kept (selected) owner", () => {
    expect(tilesAt(T, 0)).toEqual([]);
    expect(tilesAt(T, 0, { keep: 0 })).toMatchObject([{ id: "logo", ownerIndex: 0, x: 0.3 }]);
  });
  it("gives a shown tile's centre, width and owner", () => {
    expect(tilesAt(T, 1)).toMatchObject([{ id: "logo", x: 0.3, y: 0.4, width: 0.2, baseWidth: 0.2, scale: 1, opacity: 1, ownerIndex: 0, label: "Logo" }]);
  });
  it("hands ownership to the media_move once it is reached", () => {
    const mid = tilesAt(T, 2)[0];
    expect(mid.ownerIndex).toBe(2);
    expect(mid.x).toBeGreaterThan(0.3);
    expect(mid.x).toBeLessThan(0.7);
    const after = tilesAt(T, 2.5)[0];
    expect(after).toMatchObject({ x: 0.7, scale: 1.5, baseWidth: 0.2, ownerIndex: 2 });
    expect(after.width).toBeCloseTo(0.3);
  });
  it("drops a tile once media_out has finished", () => {
    expect(tilesAt(T, 4)).toEqual([]);
  });
  it("defaults the width to 0.18", () => {
    expect(tilesAt([{ kind: "media", id: "a", pos: { x: 0.5, y: 0.5 }, durationMs: 0 }], 1)[0].width).toBeCloseTo(0.18);
  });
});

describe("moveSpan", () => {
  it("gives the tile before the move and where the move ends", () => {
    const s = moveSpan(T, 2)!;
    expect(s.from).toMatchObject({ x: 0.3, y: 0.4, scale: 1, baseWidth: 0.2 });
    expect(s.from!.width).toBeCloseTo(0.2);
    expect(s.to).toMatchObject({ x: 0.7, y: 0.4, scale: 1.5, baseWidth: 0.2 });
    expect(s.to.width).toBeCloseTo(0.3);
  });
  it("is null for anything but a media_move", () => {
    expect(moveSpan(T, 0)).toBeNull();
  });
  it("has no ghost when the tile is not on screen at the move's start", () => {
    const s = moveSpan([{ kind: "media_move", id: "x", to: { x: 0.2, y: 0.2 } }], 0)!;
    expect(s.from).toBeNull();
    expect(s.to).toMatchObject({ x: 0.2, y: 0.2, scale: 1, baseWidth: 0.18 });
  });
});

describe("camera frames", () => {
  const events: CameraEvent[] = [{ start: 0, duration: 0, to: { zoom: 2, x: 0.3, y: 0.4 }, ease: "linear" }];
  it("starts from the framing in effect and targets `to` merged over it", () => {
    const s = cameraSpan(events, 1, { x: 0.6 }, 3);
    expect(s.from).toEqual({ zoom: 2, x: 0.3, y: 0.4 });
    expect(s.to.zoom).toBe(3);
    expect(s.to.x).toBeCloseTo(0.6);
    expect(s.to.y).toBeCloseTo(0.4);
  });
  it("ignores camera events at the action's own start", () => {
    expect(cameraSpan(events, 0, {}, 2).from).toEqual({ zoom: 1, x: 0.5, y: 0.5 });
  });
  it("frameRect is 1/zoom of the stage centred on x,y", () => {
    expect(frameRect({ x: 0.5, y: 0.5, zoom: 2 })).toEqual({ left: 0.25, top: 0.25, width: 0.5, height: 0.5 });
  });
  it("panFrame moves and clamps to the stage", () => {
    expect(panFrame({ x: 0.5, y: 0.5, zoom: 2 }, 0.1, 0).x).toBeCloseTo(0.6);
    expect(panFrame({ x: 0.5, y: 0.5, zoom: 2 }, 0.5, 0).x).toBeCloseTo(0.75);
  });
});
