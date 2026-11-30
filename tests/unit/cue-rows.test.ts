import { describe, it, expect } from "vitest";
import { cueRows } from "@/lib/editor/cue-rows";
import type { DeckDoc } from "@/engine/deck-doc";

const doc = { version: 1, meta: { id: "d", title: "T" }, scenes: [
  { id: "s0", beats: [{ id: "b0", timeline: [{ kind: "wait", ms: 2000 }] }] },
  { id: "s1", beats: [{ id: "b1", timeline: [
    { kind: "media", id: "logo", pos: { x: 0.5, y: 0.4 }, src: "media:5ccc7685b082c702.png", label: "Logo", durationMs: 1000 }, // 0: 0–1
    { kind: "screen_fade", to: 1, color: "#000", durationMs: 0, atMs: 500 },                                              // 1: 0.5 anchored
    { kind: "wait", ms: 1500 },                                                                                           // 2: 1–2.5
    { kind: "text", value: "Hello **there**", in: "fade" },                                                               // 3: 2.5
    { kind: "camera", to: { x: 0.5, zoom: 2.2 }, durationMs: 1000 },                                                      // 4
    { kind: "media_move", id: "logo", to: { x: 0.7, y: 0.4 }, scale: 1.2 },                                               // 5
    { kind: "media_out" },                                                                                                // 6
    { kind: "art", art: { to: ["1.01", "media:635bc0253112e013.jpg"], mode: "crossfade" } },                              // 7
    { kind: "credits", items: [{ names: ["A"] }, { role: "R", names: ["B"] }], durationMs: 5000 },                         // 8
    { kind: "clear" },                                                                                                    // 9
  ] }] },
] } as DeckDoc;

describe("cueRows", () => {
  const rows = cueRows(doc, 1);

  it("gives one row per action with beat-local and deck start times", () => {
    expect(rows).toHaveLength(10);
    expect(rows[0]).toMatchObject({ index: 0, kind: "media", duration: 1 });
    expect(rows[0].start).toBeCloseTo(0);
    expect(rows[0].deckStart).toBeCloseTo(2); // scene s0 is 2 s long
    expect(rows[2].start).toBeCloseTo(1);
    expect(rows[3].start).toBeCloseTo(2.5);
    expect(rows[3].deckStart).toBeCloseTo(4.5);
  });

  it("marks atMs-anchored cues", () => {
    expect(rows[1].anchored).toBe(true);
    expect(rows[1].start).toBeCloseTo(0.5);
    expect(rows[0].anchored).toBe(false);
  });

  it("labels each kind readably", () => {
    expect(rows.map((r) => r.label)).toEqual([
      "Logo",
      "fade → #000 100%",
      "wait 1.5s",
      "Hello **there**",
      "zoom 2.2 @ 0.50, –",
      "logo → (0.70, 0.40) ×1.2",
      "out: all",
      "crossfade",
      "credits (2 entries)",
      "Clear",
    ]);
    expect(rows[0].thumbs).toEqual(["media:5ccc7685b082c702.png"]);
    expect(rows[7].thumbs).toEqual(["1.01", "media:635bc0253112e013.jpg"]);
  });

  it("marks text and wait rows editable with their current value", () => {
    expect(rows[3]).toMatchObject({ editable: "text", editValue: "Hello **there**" });
    expect(rows[2]).toMatchObject({ editable: "ms", editValue: 1500 });
    expect(rows[0].editable).toBeUndefined();
  });

  it("builds a lowercase search haystack from label, kind and ids", () => {
    expect(rows[3].search).toContain("hello");
    expect(rows[3].search).toContain("text");
    expect(rows[5].search).toContain("logo");
    expect(rows[5].search).toContain("media_move");
  });

  it("returns [] for a beat index that does not exist", () => {
    expect(cueRows(doc, 9)).toEqual([]);
  });

  it("adds a pinned scene's durationSec, not its content, to later scenes' deck times", () => {
    const pinned = { version: 1, meta: { id: "d", title: "T" }, scenes: [
      { id: "s0", durationSec: 5, beats: [{ id: "b0", timeline: [{ kind: "wait", ms: 2000 }] }] },
      { id: "s1", beats: [
        { id: "b1", timeline: [{ kind: "wait", ms: 1500 }] },
        { id: "b2", timeline: [
          { kind: "wait", ms: 500 },                                                      // 0: 0–0.5
          { kind: "screen_fade", to: 0, color: "#fff", durationMs: 0, atMs: 250 },        // 1: 0.25 anchored
          { kind: "wait", ms: 1000 },                                                     // 2: 0.5–1.5
        ] },
      ] },
    ] } as DeckDoc;
    // Flat order: s0/b0 = 0, s1/b1 = 1, s1/b2 = 2. Scene 1 starts at the pinned 5 s, beat b2 at +1.5 s.
    const r = cueRows(pinned, 2);
    expect(r).toHaveLength(3);
    expect(r[0].start).toBeCloseTo(0);
    expect(r[0].deckStart).toBeCloseTo(6.5);
    expect(r[1].start).toBeCloseTo(0.25);
    expect(r[1].deckStart).toBeCloseTo(6.75);
    expect(r[1].anchored).toBe(true);
    expect(r[2].start).toBeCloseTo(0.5);
    expect(r[2].deckStart).toBeCloseTo(7.0);
  });

  it("does not anchor an atMs that is negative", () => {
    const neg = { version: 1, meta: { id: "d", title: "T" }, scenes: [
      { id: "s0", beats: [{ id: "b0", timeline: [
        { kind: "wait", ms: 1000 },
        { kind: "screen_fade", to: 1, color: "#000", durationMs: 0, atMs: -5 },
      ] }] },
    ] } as DeckDoc;
    const r = cueRows(neg, 0);
    expect(r[1].anchored).toBe(false);
  });
});
