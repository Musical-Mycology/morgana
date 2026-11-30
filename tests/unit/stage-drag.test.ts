import { describe, it, expect } from "vitest";
import { anchorOf, dragPoint, nudge, resizeTileWidth, samePoint, scaleForWidth, screenToWorld, worldDelta, DEFAULT_HANDLE_POS } from "@/lib/editor/stage-drag";

describe("dragPoint", () => {
  it("adds the delta, rounded to 3 decimals", () => {
    expect(dragPoint({ x: 0.3, y: 0.4 }, 0.1, 0.02)).toEqual({ x: 0.4, y: 0.42 });
  });
  it("locks to the dominant axis", () => {
    expect(dragPoint({ x: 0.3, y: 0.4 }, 0.1, 0.02, { axisLock: true })).toEqual({ x: 0.4, y: 0.4 });
  });
  it("snaps to the centre lines within 0.01, unless snapping is off", () => {
    expect(dragPoint({ x: 0.3, y: 0.4 }, 0.205, 0).x).toBe(0.5);
    expect(dragPoint({ x: 0.3, y: 0.4 }, 0.205, 0, { snap: false }).x).toBe(0.505);
  });
  it("clamps to the stage", () => {
    expect(dragPoint({ x: 0.95, y: 0.4 }, 0.2, 0).x).toBe(1);
    expect(dragPoint({ x: 0.05, y: 0.4 }, -0.2, 0).x).toBe(0);
  });
});

describe("nudge", () => {
  it("moves 0.005, or 0.05 with Shift", () => {
    expect(nudge({ x: 0.5, y: 0.5 }, "ArrowRight", false)).toEqual({ x: 0.505, y: 0.5 });
    expect(nudge({ x: 0.5, y: 0.5 }, "ArrowUp", true)).toEqual({ x: 0.5, y: 0.45 });
  });
  it("ignores other keys", () => {
    expect(nudge({ x: 0.5, y: 0.5 }, "a", false)).toBeNull();
  });
});

describe("tile sizing", () => {
  it("resize width is twice the pointer's distance from centre, clamped 0.05–0.6", () => {
    expect(resizeTileWidth(0.5, 0.65)).toBe(0.3);
    expect(resizeTileWidth(0.5, 0.95)).toBe(0.6);
    expect(resizeTileWidth(0.5, 0.51)).toBe(0.05);
  });
  it("scaleForWidth converts to a media_move scale, clamped 0.2–3", () => {
    expect(scaleForWidth(0.3, 0.2)).toBe(1.5);
    expect(scaleForWidth(10, 0.2)).toBe(3);
  });
});

describe("camera space", () => {
  it("screenToWorld is identity at full frame", () => {
    expect(screenToWorld({ x: 0.5, y: 0.5, zoom: 1 }, 0.3, 0.7)).toEqual({ x: 0.3, y: 0.7 });
  });
  it("screenToWorld inverts cameraTransform at zoom 2", () => {
    expect(screenToWorld({ x: 0.5, y: 0.5, zoom: 2 }, 0.75, 0.5).x).toBeCloseTo(0.625);
  });
  it("worldDelta divides a pixel delta by the stage size and the zoom", () => {
    expect(worldDelta(100, 50, { width: 1000, height: 500 }, 2)).toEqual({ dx: 0.05, dy: 0.05 });
  });
});

describe("anchorOf", () => {
  it("maps each positionable action to the key a drag writes", () => {
    expect(anchorOf({ kind: "text", value: "x", in: "fade" })).toEqual({ key: "pos", point: DEFAULT_HANDLE_POS, world: false, set: false });
    expect(anchorOf({ kind: "media", id: "m", pos: { x: 0.2, y: 0.3 } })).toEqual({ key: "pos", point: { x: 0.2, y: 0.3 }, world: true, set: true });
    expect(anchorOf({ kind: "media_move", id: "m", to: { x: 0.6, y: 0.3 } })).toEqual({ key: "to", point: { x: 0.6, y: 0.3 }, world: true, set: true });
    expect(anchorOf({ kind: "note_emitter", color: "#fff", pos: { x: 0.5, y: 0.5 }, dir: 0, decay: 1000, freq: 2 })!.world).toBe(true);
    expect(anchorOf({ kind: "counter_show", pos: { x: 0.5, y: 0.5 } })!.world).toBe(false);
  });
  it("is null for actions without a point", () => {
    expect(anchorOf({ kind: "wait", ms: 1 })).toBeNull();
    expect(anchorOf({ kind: "camera", to: {} })).toBeNull();
    expect(anchorOf(undefined)).toBeNull();
  });
  it("samePoint compares within 1e-9", () => {
    expect(samePoint({ x: 0.1, y: 0.2 }, { x: 0.1, y: 0.2 })).toBe(true);
    expect(samePoint({ x: 0.1, y: 0.2 }, { x: 0.1001, y: 0.2 })).toBe(false);
  });
});
