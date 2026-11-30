# Layer Editing UI (cue sheet + stage overlay) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make text and graphical-element placement editable by hand in the Morgana editor: a readable, filterable cue-sheet timeline with inline text/wait editing, plus draggable/resizable boxes on the canvas for tiles and positioned text, with start→end handles for `media_move` and `camera`.

**Architecture:** Three pure modules (`cue-rows`, `stage-items`, `stage-drag`) compute rows, on-screen geometry and drag math from the existing pure clocks. Two components render them: `CueSheet` (replaces the chip row inside `Timeline`) and `StageOverlay` (replaces `PosHandle` inside `DeckCanvas`). `DeckCanvas` stops resetting the playhead on every edit and publishes `{t, rev}` to the overlay. `seek.ts` gains one inert `data-action-index` attribute.

**Tech Stack:** Next.js 15, React 19, TypeScript, Zustand (`useEditor`), Vitest + Testing Library (jsdom), Playwright.

**Spec:** `docs/superpowers/specs/2026-11-30-layer-editing-ui-design.md` — read it before starting any task.

## Global Constraints

- No deck-format change; no engine behaviour change. The only engine edit is `el.dataset.actionIndex` on text lines in `engine/authoring/seek.ts`.
- Every write goes through `useEditor`'s `updateAction(beatIdx, actionIdx, path, value)` / `selectAction(i)`. No new store fields.
- One drag, one resize, one nudge keypress, one inline edit = exactly one `updateAction` call (one undo step). A drag that does not move (`moved === false`) or ends on the same value writes nothing.
- Positions are stage fractions: rounded to 3 decimals, clamped to [0, 1]. Snap to 0.5 within 0.01. Nudge 0.005, Shift 0.05.
- Tile width range 0.05–0.6 (registry `media.width`); `media_move.scale` range 0.2–3. Default tile width 0.18 (`CinematicSlide` `makeMediaEl`).
- Point handle default for an unset `pos`: `{ x: 0.1, y: 0.2 }` (today's `PosHandle`).
- New pure modules (`lib/editor/cue-rows.ts`, `lib/editor/stage-items.ts`, `lib/editor/stage-drag.ts`) must have a DOM-free runtime import graph and are added to `tests/unit/pure-import-graph.test.ts`.
- Every asset URL in the DOM goes through the deck asset resolver (`useAssetResolver()` from `@/engine/asset-resolver-react`), never a hand-built `/api/...` or `/storyboard/...` path. A tile `src` that is already a path (contains `/`) is used as-is, exactly as `CinematicSlide` does.
- Kept testids: `timeline`, `scrub`, `action-add`, `action-up`, `action-down`, `action-dupe`, `action-delete`, `pos-handle`. New testids: `cue-sheet`, `cue-row` (+ `data-index`), `cue-filter`, `cue-edit-text`, `cue-edit-ms`, `stage-overlay`, `stage-box` (+ `data-index`, `data-kind` = `tile` | `text`), `stage-box-resize`, `stage-move-ghost`, `stage-move-end`, `stage-cam-from`, `stage-cam-to`, `pair-<key>`.
- Commands: unit `npx vitest run <file>`; all unit `npm test`; types `npx tsc --noEmit`; lint `npm run lint`; e2e `npm run test:e2e -- <spec>` (always via the npm script — it builds first; see `docs/MM_MORGANA.md`). `e2e/library.spec.ts` "empty state" fails on WSL with `EXDEV`; that is environmental, ignore it.

## Review Focus

1. **Shift+Enter in the inline text editor** must insert a newline, not commit; a multi-line value must round-trip. → test in Task 4.
2. **Escape, then the textarea losing focus** must not commit the abandoned draft. → test in Task 4.
3. **Invalid `wait` input** (empty, negative) must leave `ms` unchanged rather than writing `NaN`/negative (validation would reject the save). → test in Task 4.
4. **Switching beats while an inline edit is open** must close the editor without writing into the new beat's action at the same index. → test in Task 4.
5. **Dragging a tile while the camera is zoomed** must move it by world fractions (screen delta ÷ zoom), not screen fractions. → `worldDelta`/`screenToWorld` tests in Task 5.

---

### Task 1: Playhead survives edits; DeckCanvas publishes paint `{t, rev}`

**Files:**
- Modify: `components/editor/DeckCanvas.tsx` (state + effects around lines 38–98)
- Test: `tests/unit/deck-canvas-playhead.test.tsx` (create)

**Interfaces:**
- Produces: inside `DeckCanvas`, a `paint` state `{ t: number; rev: number }` updated after every `draw()` (used by Task 6 to feed `StageOverlay`). No exported API change.

- [ ] **Step 1: Write the failing test**

```tsx
// tests/unit/deck-canvas-playhead.test.tsx
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, act, cleanup } from "@testing-library/react";
import { createRef } from "react";
import { DeckCanvas, type CanvasHandle } from "@/components/editor/DeckCanvas";
import { useEditor } from "@/lib/editor/store";
import { beatDuration } from "@/engine/authoring/beat-clock";
import type { DeckDoc } from "@/engine/deck-doc";

const doc = { version: 1, meta: { id: "d", title: "T" }, scenes: [{ id: "s", beats: [
  { id: "b0", timeline: [{ kind: "text", value: "One", in: "fade" }, { kind: "wait", ms: 3000 }] },
  { id: "b1", timeline: [{ kind: "wait", ms: 1000 }] },
] }] } as DeckDoc;

function mount() {
  const ref = createRef<CanvasHandle>();
  const times: number[] = [];
  function Host() {
    const beats = useEditor((s) => s.beats);
    const sel = useEditor((s) => s.selected);
    return <DeckCanvas ref={ref} flat={beats[sel] ?? null} onTime={(t) => times.push(t)} />;
  }
  const r = render(<Host />);
  return { ref, times, container: r.container };
}
const last = (xs: number[]) => xs[xs.length - 1];

describe("DeckCanvas playhead", () => {
  beforeEach(() => act(() => { useEditor.getState().load(doc); useEditor.getState().select(0); }));
  afterEach(cleanup);

  it("keeps t across an edit to the same beat and repaints the edit", () => {
    const { ref, times, container } = mount();
    act(() => ref.current!.seek(2));
    act(() => useEditor.getState().updateAction(0, 0, "value", "Two"));
    expect(last(times)).toBeCloseTo(2);
    expect(container.querySelector('[data-testid="canvas-text"]')!.textContent).toContain("Two");
  });

  it("clamps t when an edit shortens the beat", () => {
    const { ref, times } = mount();
    act(() => ref.current!.seek(3));
    act(() => useEditor.getState().updateAction(0, 1, "ms", 100));
    const tl = useEditor.getState().beats[0].beat.timeline;
    expect(last(times)).toBeCloseTo(beatDuration(tl));
  });

  it("resets t to 0 when another beat is selected", () => {
    const { ref, times } = mount();
    act(() => ref.current!.seek(2));
    act(() => useEditor.getState().select(1));
    expect(last(times)).toBe(0);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/unit/deck-canvas-playhead.test.tsx`
Expected: FAIL — first two tests report `0` instead of `2` / the clamped duration (the `[flat]` effect resets `t`).

- [ ] **Step 3: Implement**

In `components/editor/DeckCanvas.tsx`:

1. After `const [preview, setPreview] = useState(false);` add:

```tsx
    // What the overlay needs after each paint: the painted t, and a counter so it re-measures text.
    const [paint, setPaint] = useState({ t: 0, rev: 0 });
    const painted = () => setPaint((p) => ({ t: t.current, rev: p.rev + 1 }));
```

2. In `useImperativeHandle`, call `painted()` after `onTime?.(...)` in `seek` and in the `play` `step` function:

```tsx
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
```

3. Replace the three effects

```tsx
    useEffect(() => { cancel(); t.current = 0; setPreview(false); draw(); onTime?.(0, dur()); return cancel; }, [flat]);
    useEffect(() => { draw(); }, [scene, beatIndex, camEvents, beatStart, fadeEv]);
    // Picking pauses canvas playback: the pick reads against a still, full-frame stage.
    useEffect(() => { if (picking) cancel(); draw(); }, [picking]);
```

with

```tsx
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
```

`paint` is unused until Task 6; add `void paint;` directly after its declaration so lint does not flag it (Task 6 removes that line).

- [ ] **Step 4: Run tests**

Run: `npx vitest run tests/unit/deck-canvas-playhead.test.tsx tests/unit/deck-canvas-camera.test.tsx tests/unit/deck-canvas-fade.test.tsx tests/unit/deck-canvas-notes.test.tsx tests/unit/deck-canvas-objects.test.tsx`
Expected: all PASS. If an existing deck-canvas test relied on an edit resetting `t` to 0, update it to `seek(0)` explicitly and note it in the commit message.

- [ ] **Step 5: Commit**

```bash
git add components/editor/DeckCanvas.tsx tests/unit/deck-canvas-playhead.test.tsx
git commit -m "fix(editor): canvas playhead survives edits to the same beat"
```

---

### Task 2: `seek.ts` tags text lines with their action index

**Files:**
- Modify: `engine/authoring/seek.ts` (`renderBeatAt` loop and `applyAt` text case, ~lines 37–64)
- Test: `tests/unit/seek-action-index.test.ts` (create)

**Interfaces:**
- Produces: every `<p class="cin__line">` that `renderBeatAt` paints carries `data-action-index="<timeline index>"`. Task 6 queries `[data-testid="canvas-text"] [data-action-index]`.

- [ ] **Step 1: Write the failing test**

```ts
// tests/unit/seek-action-index.test.ts
import { it, expect } from "vitest";
import { renderBeatAt } from "@/engine/authoring/seek";
import type { Action } from "@/engine/deck/types";

it("tags each rendered text line with its timeline index", () => {
  const host = document.createElement("div");
  const timeline: Action[] = [
    { kind: "text", value: "A", in: "fade" },
    { kind: "wait", ms: 100 },
    { kind: "text", value: "B", in: "fade", pos: { x: 0.5, y: 0.5 } },
  ];
  renderBeatAt(timeline, 10, { textHost: host } as Parameters<typeof renderBeatAt>[2]);
  const tagged = [...host.querySelectorAll("[data-action-index]")].map((e) => [e.getAttribute("data-action-index"), e.textContent]);
  expect(tagged).toEqual([["0", "A"], ["2", "B"]]);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/unit/seek-action-index.test.ts`
Expected: FAIL — `tagged` is `[]`.

- [ ] **Step 3: Implement**

In `renderBeatAt` replace the loop with an indexed one and pass the index through:

```ts
  const windows = beatTimeline(timeline);
  for (let index = 0; index < windows.length; index++) {
    const { action, start, end } = windows[index];
    if (start > t) break;                       // not reached yet (strictly after t)
    const dur = end - start;
    const p = dur <= 0 ? 1 : Math.min(1, (t - start) / dur); // local progress 0..1
    applyAt(action, p, ctx, action.kind === "art" ? clips.step(action.art) : undefined, index);
  }
```

Change the signature to `function applyAt(a: Action, p: number, ctx: SeekCtx, artClips: ArtClips | undefined, index: number): void` and in the `case "text"` block add, after `el.textContent = a.value;`:

```ts
      el.dataset.actionIndex = String(index); // editor overlay: which action painted this line (inert)
```

- [ ] **Step 4: Run tests**

Run: `npx vitest run tests/unit/seek-action-index.test.ts tests/unit/seek*.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add engine/authoring/seek.ts tests/unit/seek-action-index.test.ts
git commit -m "feat(seek): tag editor text lines with their action index"
```

---

### Task 3: `cue-rows` — pure rows for the cue sheet

**Files:**
- Create: `lib/editor/cue-rows.ts`
- Modify: `tests/unit/pure-import-graph.test.ts` (add `"lib/editor/cue-rows.ts"` to the `test.each` list)
- Test: `tests/unit/cue-rows.test.ts` (create)

**Interfaces:**
- Consumes: `beatTimeline`, `AT_MS_KINDS` (`engine/authoring/beat-clock.ts`); `deckLayout` (`engine/authoring/deck-clock.ts`); `beatLocation` (`lib/editor/flatten-beats.ts`); `descriptorFor` (`lib/editor/registry.ts`).
- Produces:

```ts
export interface CueRow {
  index: number; kind: Action["kind"];
  start: number; deckStart: number; duration: number;
  label: string; thumbs: string[];
  editable?: "text" | "ms"; editValue?: string | number;
  search: string; anchored: boolean;
}
export function cueLabel(a: Action): Pick<CueRow, "label" | "thumbs" | "editable" | "editValue">;
export function cueRows(doc: DeckDoc, flatIdx: number): CueRow[];
```

- [ ] **Step 1: Write the failing test**

```ts
// tests/unit/cue-rows.test.ts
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
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/unit/cue-rows.test.ts`
Expected: FAIL — cannot resolve `@/lib/editor/cue-rows`.

- [ ] **Step 3: Implement**

```ts
// lib/editor/cue-rows.ts
/** Rows for the editor's cue sheet: one per timeline action, with when it starts (beat-local and
 *  deck time), how long it takes, and a label a person can recognise. Pure — no DOM (see
 *  tests/unit/pure-import-graph.test.ts). Spec: docs/superpowers/specs/2026-11-30-layer-editing-ui-design.md §5.1. */
import type { DeckDoc } from "@/engine/deck-doc";
import type { Action } from "@/engine/deck/types";
import { AT_MS_KINDS, beatTimeline } from "@/engine/authoring/beat-clock";
import { deckLayout } from "@/engine/authoring/deck-clock";
import { beatLocation } from "@/lib/editor/flatten-beats";
import { descriptorFor } from "@/lib/editor/registry";

export interface CueRow {
  index: number;
  kind: Action["kind"];
  /** Beat-local seconds (beatTimeline window start). */
  start: number;
  /** Deck seconds: scene start + beat start + start. */
  deckStart: number;
  duration: number;
  label: string;
  /** Asset refs to show as thumbnails (media refs, story keys or paths). */
  thumbs: string[];
  editable?: "text" | "ms";
  editValue?: string | number;
  /** Lowercase haystack for the filter box. */
  search: string;
  /** A zero-time cue placed by `atMs`. */
  anchored: boolean;
}

const f2 = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? n.toFixed(2) : "–");
const secs = (ms: number) => `${Number((ms / 1000).toFixed(2))}s`;

export function cueLabel(a: Action): Pick<CueRow, "label" | "thumbs" | "editable" | "editValue"> {
  switch (a.kind) {
    case "text": return { label: a.value, thumbs: [], editable: "text", editValue: a.value };
    case "wait": return { label: `wait ${secs(a.ms)}`, thumbs: [], editable: "ms", editValue: a.ms };
    case "media": return { label: a.label ?? a.id, thumbs: a.src ? [a.src] : [] };
    case "media_move":
      return { label: `${a.id} → (${f2(a.to.x)}, ${f2(a.to.y)})${a.scale != null ? ` ×${a.scale}` : ""}`, thumbs: [] };
    case "media_out": return { label: `out: ${a.id ?? "all"}`, thumbs: [] };
    case "camera": {
      const to = a.to ?? {};
      return { label: `zoom ${to.zoom ?? "–"} @ ${f2(to.x)}, ${f2(to.y)}`, thumbs: [] };
    }
    case "art": {
      const to = Array.isArray(a.art.to) ? a.art.to : [a.art.to];
      return { label: a.art.mode, thumbs: to.map(String) };
    }
    case "screen_fade": return { label: `fade → ${a.color ?? "#000"} ${Math.round(a.to * 100)}%`, thumbs: [] };
    case "credits": return { label: `credits (${a.items.length} entries)`, thumbs: [] };
    default:
      return { label: descriptorFor(a as unknown as Pick<Action, "kind"> & Record<string, unknown>).label, thumbs: [] };
  }
}

export function cueRows(doc: DeckDoc, flatIdx: number): CueRow[] {
  const loc = beatLocation(doc, flatIdx);
  if (!loc) return [];
  const timeline = doc.scenes[loc.sceneIdx].beats[loc.beatIdx].timeline;
  const span = deckLayout(doc).scenes[loc.sceneIdx];
  const base = span ? span.start + (span.beats[loc.beatIdx]?.start ?? 0) : 0;
  return beatTimeline(timeline).map((w, index) => {
    const a = w.action;
    const l = cueLabel(a);
    const rec = a as unknown as Record<string, unknown>;
    const ids = [rec.id, rec.target].filter((v): v is string => typeof v === "string");
    return {
      index,
      kind: a.kind,
      start: w.start,
      deckStart: base + w.start,
      duration: w.end - w.start,
      ...l,
      search: [l.label, a.kind, ...ids, ...l.thumbs].join(" ").toLowerCase(),
      anchored: w.end === w.start && AT_MS_KINDS.has(a.kind) && typeof rec.atMs === "number",
    };
  });
}
```

Add `"lib/editor/cue-rows.ts",` to the `test.each([...])` list in `tests/unit/pure-import-graph.test.ts`.

- [ ] **Step 4: Run tests**

Run: `npx vitest run tests/unit/cue-rows.test.ts tests/unit/pure-import-graph.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/editor/cue-rows.ts tests/unit/cue-rows.test.ts tests/unit/pure-import-graph.test.ts
git commit -m "feat(editor): pure cue-sheet rows with readable labels and deck times"
```

---

### Task 4: `CueSheet` component replaces the chip row

**Files:**
- Create: `components/editor/RefThumb.tsx`, `components/editor/CueSheet.tsx`
- Modify: `components/editor/Timeline.tsx` (whole file), `app/editor/editor.css`
- Modify (selector migration): `e2e/timeline-actions.spec.ts`, `e2e/camera-editor.spec.ts`, `e2e/credits-editor.spec.ts`, `e2e/media-library.spec.ts`, `e2e/inspector.spec.ts`, `e2e/persistence.spec.ts`, `e2e/drag-pos.spec.ts`
- Test: `tests/unit/cue-sheet.test.tsx` (create)

**Interfaces:**
- Consumes: `cueRows`, `CueRow` (Task 3); `formatClock` (`lib/timing/clock-format.ts`); store actions `selectAction`, `updateAction`, `addAction(beatIdx, afterIdx, kind)`, `moveAction(beatIdx, i, dir)`, `duplicateAction(beatIdx, i)`, `deleteAction(beatIdx, i)`; `CanvasHandle.seek`.
- Produces: `export function RefThumb({ refKey, className, style }: { refKey: string; className?: string; style?: CSSProperties })` (used again in Task 6); `export function CueSheet({ canvasRef, t }: { canvasRef: RefObject<CanvasHandle | null>; t: number })`; `export function playheadIndex(rows: CueRow[], t: number): number | null`.

- [ ] **Step 1: Write the failing test**

```tsx
// tests/unit/cue-sheet.test.tsx
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, act, cleanup } from "@testing-library/react";
import type { RefObject } from "react";
import { CueSheet, playheadIndex } from "@/components/editor/CueSheet";
import type { CanvasHandle } from "@/components/editor/DeckCanvas";
import { useEditor } from "@/lib/editor/store";
import { beatTimeline } from "@/engine/authoring/beat-clock";
import { cueRows } from "@/lib/editor/cue-rows";
import type { DeckDoc } from "@/engine/deck-doc";

const doc = { version: 1, meta: { id: "d", title: "T" }, scenes: [{ id: "s", beats: [
  { id: "b0", timeline: [
    { kind: "text", value: "Hello festival", in: "fade" },
    { kind: "wait", ms: 1000 },
    { kind: "media", id: "logo", pos: { x: 0.5, y: 0.5 }, label: "Logo" },
  ] },
  { id: "b1", timeline: [{ kind: "text", value: "Other beat", in: "fade" }] },
] }] } as DeckDoc;

const action = (i: number) => useEditor.getState().doc!.scenes[0].beats[0].timeline[i] as unknown as Record<string, unknown>;
const rows = () => screen.getAllByTestId("cue-row");

function setup() {
  const seek = vi.fn();
  const ref = { current: { seek, play: vi.fn(), pause: vi.fn() } } as unknown as RefObject<CanvasHandle | null>;
  render(<CueSheet canvasRef={ref} t={0} />);
  return { seek };
}

describe("CueSheet", () => {
  beforeEach(() => act(() => { useEditor.getState().load(doc); useEditor.getState().select(0); }));
  afterEach(cleanup);

  it("lists one row per action with readable labels and the raw kind", () => {
    setup();
    expect(rows()).toHaveLength(3);
    expect(rows()[0].textContent).toContain("Hello festival");
    expect(rows()[1].textContent).toContain("wait");
    expect(rows()[2].textContent).toContain("Logo");
  });

  it("click selects the action and seeks the canvas to its start", () => {
    const { seek } = setup();
    fireEvent.click(rows()[1]);
    expect(useEditor.getState().selectedAction).toBe(1);
    expect(seek).toHaveBeenCalledWith(beatTimeline(doc.scenes[0].beats[0].timeline)[1].start);
  });

  it("filters by text, case-insensitively, and says when nothing matches", () => {
    setup();
    fireEvent.change(screen.getByTestId("cue-filter"), { target: { value: "FEST" } });
    expect(rows()).toHaveLength(1);
    expect(rows()[0].getAttribute("data-index")).toBe("0");
    fireEvent.change(screen.getByTestId("cue-filter"), { target: { value: "zzz" } });
    expect(screen.queryAllByTestId("cue-row")).toHaveLength(0);
    expect(screen.getByTestId("cue-sheet").textContent).toContain("No matching actions");
  });

  it("inline text edit commits on Enter as one undo step", () => {
    setup();
    const past = useEditor.getState().past.length;
    fireEvent.doubleClick(rows()[0]);
    const box = screen.getByTestId("cue-edit-text");
    fireEvent.change(box, { target: { value: "Hi" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(action(0).value).toBe("Hi");
    expect(useEditor.getState().past.length).toBe(past + 1);
    expect(screen.queryByTestId("cue-edit-text")).toBeNull();
  });

  it("Shift+Enter keeps editing; blur commits a multi-line value", () => {
    setup();
    fireEvent.doubleClick(rows()[0]);
    const box = screen.getByTestId("cue-edit-text");
    fireEvent.keyDown(box, { key: "Enter", shiftKey: true });
    expect(screen.getByTestId("cue-edit-text")).toBeTruthy();
    expect(action(0).value).toBe("Hello festival");
    fireEvent.change(box, { target: { value: "a\nb" } });
    fireEvent.blur(box);
    expect(action(0).value).toBe("a\nb");
  });

  it("Escape cancels, and a later blur does not commit the draft", () => {
    setup();
    fireEvent.doubleClick(rows()[0]);
    const box = screen.getByTestId("cue-edit-text");
    fireEvent.change(box, { target: { value: "draft" } });
    fireEvent.keyDown(box, { key: "Escape" });
    fireEvent.blur(box);
    expect(action(0).value).toBe("Hello festival");
    expect(screen.queryByTestId("cue-edit-text")).toBeNull();
  });

  it("wait ms edit commits a valid number and ignores empty or negative input", () => {
    setup();
    fireEvent.doubleClick(rows()[1]);
    let box = screen.getByTestId("cue-edit-ms");
    fireEvent.change(box, { target: { value: "" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(action(1).ms).toBe(1000);
    fireEvent.doubleClick(screen.getAllByTestId("cue-row")[1]);
    box = screen.getByTestId("cue-edit-ms");
    fireEvent.change(box, { target: { value: "-5" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(action(1).ms).toBe(1000);
    fireEvent.doubleClick(screen.getAllByTestId("cue-row")[1]);
    box = screen.getByTestId("cue-edit-ms");
    fireEvent.change(box, { target: { value: "2500" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(action(1).ms).toBe(2500);
  });

  it("switching beats closes an open inline edit without writing", () => {
    setup();
    fireEvent.doubleClick(rows()[0]);
    act(() => useEditor.getState().select(1));
    expect(screen.queryByTestId("cue-edit-text")).toBeNull();
    expect((useEditor.getState().doc!.scenes[0].beats[1].timeline[0] as { value: string }).value).toBe("Other beat");
  });

  it("playheadIndex is the last row starting at or before t", () => {
    const r = cueRows(doc, 0);
    expect(playheadIndex(r, 0)).toBe(0);
    expect(playheadIndex(r, r[1].start + 0.01)).toBe(1);
    expect(playheadIndex(r, 999)).toBe(2);
    expect(playheadIndex([], 1)).toBeNull();
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/unit/cue-sheet.test.tsx`
Expected: FAIL — cannot resolve `@/components/editor/CueSheet`.

- [ ] **Step 3: Implement `RefThumb`**

```tsx
// components/editor/RefThumb.tsx
"use client";
import { useState, type CSSProperties } from "react";
import { useAssetResolver } from "@/engine/asset-resolver-react";
import { isMediaRef, isVideoRef } from "@/engine/deck/media-ref";
import type { StoryAsset } from "@/engine/deck/story-assets";

/** Thumbnail for a deck asset reference: an uploaded `media:<id>`, a built-in story key, or a
 *  literal path (used as-is, exactly as CinematicSlide uses a tile `src`). Uploaded and built-in
 *  refs resolve through the deck asset resolver — the one base-path seam. A load failure shows
 *  an empty placeholder of the same class. */
export function RefThumb({ refKey, className, style }: { refKey: string; className?: string; style?: CSSProperties }) {
  const resolve = useAssetResolver();
  const [broken, setBroken] = useState(false);
  const url = isMediaRef(refKey) ? resolve.media(refKey) : refKey.includes("/") ? refKey : resolve.story(refKey as StoryAsset);
  if (!url || broken) return <span aria-hidden className={className} style={style} data-thumb="empty" />;
  if (isVideoRef(refKey)) {
    return <video className={className} style={style} src={`${url}#t=0.001`} preload="metadata" muted playsInline onError={() => setBroken(true)} />;
  }
  return <img className={className} style={style} src={url} alt="" loading="lazy" draggable={false} onError={() => setBroken(true)} />;
}
```

- [ ] **Step 4: Implement `CueSheet`**

```tsx
// components/editor/CueSheet.tsx
"use client";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useEditor } from "@/lib/editor/store";
import { cueRows, type CueRow } from "@/lib/editor/cue-rows";
import { REGISTRY } from "@/lib/editor/registry";
import { formatClock } from "@/lib/timing/clock-format";
import type { CanvasHandle } from "./DeckCanvas";
import { RefThumb } from "./RefThumb";

const ADD_KIND_OPTIONS = Object.values(REGISTRY).map((d) => ({ value: d.kind, label: d.label }));

/** The row the playhead is in: the last row starting at or before `t` (starts are non-decreasing). */
export function playheadIndex(rows: CueRow[], t: number): number | null {
  let hit: number | null = null;
  for (const r of rows) {
    if (r.start <= t + 1e-9) hit = r.index;
    else break;
  }
  return hit;
}

/** The selected beat's timeline as a list (spec §5.2): deck time, kind, a readable label, duration.
 *  Click selects + seeks; double-click (or Enter) edits text / wait ms in place. */
export function CueSheet({ canvasRef, t }: { canvasRef: RefObject<CanvasHandle | null>; t: number }) {
  const doc = useEditor((s) => s.doc);
  const selected = useEditor((s) => s.selected);
  const selectedAction = useEditor((s) => s.selectedAction);
  const selectAction = useEditor((s) => s.selectAction);
  const updateAction = useEditor((s) => s.updateAction);
  const addAction = useEditor((s) => s.addAction);
  const duplicateAction = useEditor((s) => s.duplicateAction);
  const deleteAction = useEditor((s) => s.deleteAction);
  const moveAction = useEditor((s) => s.moveAction);

  const rows = useMemo(() => (doc ? cueRows(doc, selected) : []), [doc, selected]);
  const [filter, setFilter] = useState("");
  // The open editor remembers the beat it was opened in: a commit can never land in another beat.
  const [editing, setEditing] = useState<{ beat: number; index: number } | null>(null);
  useEffect(() => setEditing(null), [selected]);

  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[data-testid="cue-row"][aria-current="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [selectedAction, selected]);

  const q = filter.trim().toLowerCase();
  const shown = q ? rows.filter((r) => r.search.includes(q)) : rows;
  const head = playheadIndex(rows, t);

  const open = (r: CueRow) => { if (r.editable) { selectAction(r.index); setEditing({ beat: selected, index: r.index }); } };
  const commit = (beat: number, r: CueRow, raw: string) => {
    if (beat !== useEditor.getState().selected) return; // beat switched under an open editor
    if (r.editable === "text") {
      if (raw !== r.editValue) updateAction(beat, r.index, "value", raw);
      return;
    }
    const n = Number(raw);
    if (raw.trim() === "" || !Number.isFinite(n) || n < 0) return;
    const ms = Math.round(n);
    if (ms !== r.editValue) updateAction(beat, r.index, "ms", ms);
  };

  return (
    <>
      <div className="ed__cue-bar">
        <input
          data-testid="cue-filter"
          className="ed__cue-filter"
          placeholder="Filter: text, tile id, kind…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <select
          data-testid="action-add"
          value=""
          onChange={(e) => { if (e.target.value) addAction(selected, selectedAction, e.target.value); }}
          style={{ fontSize: 12 }}
        >
          <option value="">＋ Add action…</option>
          {ADD_KIND_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </div>
      <div ref={listRef} className="ed__cues" data-testid="cue-sheet">
        {shown.map((r) => (
          <div
            key={r.index}
            data-testid="cue-row"
            data-index={r.index}
            tabIndex={0}
            className={`ed__cue${r.kind === "wait" ? " ed__cue--wait" : ""}${r.index === head ? " ed__cue--playhead" : ""}`}
            aria-current={r.index === selectedAction ? "true" : undefined}
            onClick={() => { selectAction(r.index); canvasRef.current?.seek(r.start); }}
            onDoubleClick={() => open(r)}
            onKeyDown={(e) => { if (e.key === "Enter" && e.target === e.currentTarget) { e.preventDefault(); open(r); } }}
          >
            <span className="ed__cue-time" title={`beat ${r.start.toFixed(2)}s`}>{r.anchored ? "⚓" : ""}{formatClock(r.deckStart)}</span>
            <span className="ed__cue-body">
              <span className="ed__cue-kind">{r.kind}</span>
              {r.thumbs.slice(0, 3).map((ref) => <RefThumb key={ref} refKey={ref} className="ed__cue-thumb" />)}
              {editing && editing.beat === selected && editing.index === r.index
                ? <InlineEdit row={r} onDone={(v) => { const e = editing; setEditing(null); if (v != null) commit(e.beat, r, v); }} />
                : <span className="ed__cue-label" title={r.label}>{r.label}</span>}
            </span>
            <span className="ed__cue-dur">{r.duration > 0 ? `${r.duration.toFixed(1)}s` : ""}</span>
            {r.index === selectedAction ? (
              <span className="ed__cue-actions" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
                <button className="ed__icon" title="Move up" data-testid="action-up" onClick={() => moveAction(selected, r.index, -1)}>↑</button>
                <button className="ed__icon" title="Move down" data-testid="action-down" onClick={() => moveAction(selected, r.index, 1)}>↓</button>
                <button className="ed__icon" title="Duplicate" data-testid="action-dupe" onClick={() => duplicateAction(selected, r.index)}>⧉</button>
                <button className="ed__icon" title="Delete" data-testid="action-delete" onClick={() => deleteAction(selected, r.index)}>✕</button>
              </span>
            ) : <span />}
          </div>
        ))}
        {!rows.length && <span className="ed__cue-empty">empty beat</span>}
        {rows.length > 0 && !shown.length && <span className="ed__cue-empty">No matching actions</span>}
      </div>
    </>
  );
}

/** In-place editor for one row. Commits once (Enter or blur), Escape cancels; a `done` latch makes
 *  sure a blur that follows Enter/Escape cannot commit a second time. */
function InlineEdit({ row, onDone }: { row: CueRow; onDone: (value: string | null) => void }) {
  const done = useRef(false);
  const finish = (v: string | null) => { if (done.current) return; done.current = true; onDone(v); };
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  if (row.editable === "text") {
    const text = String(row.editValue ?? "");
    return (
      <textarea
        data-testid="cue-edit-text"
        className="ed__cue-input"
        autoFocus
        rows={Math.min(4, Math.max(1, text.split("\n").length))}
        defaultValue={text}
        onClick={stop}
        onDoubleClick={stop}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); finish(e.currentTarget.value); }
          else if (e.key === "Escape") finish(null);
        }}
        onBlur={(e) => finish(e.currentTarget.value)}
      />
    );
  }
  return (
    <input
      type="number"
      data-testid="cue-edit-ms"
      className="ed__cue-input ed__cue-input--ms"
      autoFocus
      min={0}
      step={50}
      defaultValue={String(row.editValue ?? "")}
      onClick={stop}
      onDoubleClick={stop}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") { e.preventDefault(); finish(e.currentTarget.value); }
        else if (e.key === "Escape") finish(null);
      }}
      onBlur={(e) => finish(e.currentTarget.value)}
    />
  );
}
```

- [ ] **Step 5: Replace `Timeline.tsx`**

```tsx
// components/editor/Timeline.tsx
"use client";
import type { RefObject } from "react";
import type { CanvasHandle } from "./DeckCanvas";
import { DeckRuler } from "./DeckRuler";
import { CueSheet } from "./CueSheet";

export function Timeline({ canvasRef, time }: { canvasRef: RefObject<CanvasHandle | null>; time: { t: number; duration: number } }) {
  return (
    <div className="ed__timeline" data-testid="timeline">
      <DeckRuler canvasRef={canvasRef} beatT={time.t} />
      <div className="ed__transport">
        <button className="ed__pill ed__pill--ghost" onClick={() => canvasRef.current?.play()}>&#9654; Play</button>
        <button className="ed__pill ed__pill--ghost" onClick={() => canvasRef.current?.pause()}>&#9646;&#9646; Pause</button>
        <span className="ed__transport-time">{time.t.toFixed(2)}s / {time.duration.toFixed(2)}s</span>
        <input type="range" min={0} max={time.duration || 0} step={0.01} value={time.t}
          onChange={(e) => canvasRef.current?.seek(parseFloat(e.target.value))} style={{ flex: 1 }} data-testid="scrub" />
      </div>
      <CueSheet canvasRef={canvasRef} t={time.t} />
    </div>
  );
}
```

- [ ] **Step 6: CSS** — in `app/editor/editor.css`:

Change `grid-template-rows: 48px 1fr 216px;` to `grid-template-rows: 48px 1fr 300px;` (line 1) and replace the `.ed__timeline` rule (line 25) with:

```css
.ed__timeline { grid-area: timeline; background: var(--ed-bg-2); border-top: 1px solid var(--ed-line); padding: 10px 14px; display: flex; flex-direction: column; min-height: 0; overflow: hidden; }
```

Append:

```css
/* Cue sheet (spec §5.2) */
.ed__transport { display: flex; gap: 8px; align-items: center; margin-bottom: 6px; }
.ed__transport-time { font-family: var(--ed-mono); font-size: 12px; color: var(--ed-fg-muted); white-space: nowrap; }
.ed__cue-bar { display: flex; gap: 8px; align-items: center; margin-bottom: 4px; }
.ed__cue-filter { flex: 1; background: var(--ed-bg-1); border: 1px solid var(--ed-line); border-radius: 6px; color: var(--ed-fg); font-size: 12px; padding: 4px 8px; }
.ed__cues { flex: 1; min-height: 0; overflow: auto; display: flex; flex-direction: column; gap: 1px; }
.ed__cue { display: grid; grid-template-columns: 64px minmax(0, 1fr) 44px auto; gap: 8px; align-items: center; padding: 3px 8px; border-radius: 6px; cursor: pointer; font-size: 12px; border-left: 2px solid transparent; }
.ed__cue:hover { background: rgba(253,243,228,0.05); }
.ed__cue[aria-current="true"] { background: rgba(212,168,67,0.14); outline: 1px solid var(--ed-accent); }
.ed__cue--wait { opacity: 0.55; padding-block: 0; font-size: 11px; }
.ed__cue--playhead { border-left-color: var(--ed-accent); }
.ed__cue-time { font-family: var(--ed-mono); color: var(--ed-fg-muted); font-size: 11px; }
.ed__cue--playhead .ed__cue-time { color: var(--ed-accent); }
.ed__cue-body { display: flex; gap: 6px; align-items: center; min-width: 0; }
.ed__cue-kind { font-family: var(--ed-mono); font-size: 10px; color: var(--ed-fg-muted); flex: none; }
.ed__cue-thumb { width: 32px; height: 18px; object-fit: cover; border-radius: 3px; flex: none; display: inline-block; background: #0006; }
.ed__cue-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ed__cue-dur { font-family: var(--ed-mono); color: var(--ed-fg-muted); font-size: 11px; text-align: right; }
.ed__cue-actions { display: flex; gap: 2px; }
.ed__cue-input { flex: 1; min-width: 0; background: var(--ed-bg-1); border: 1px solid var(--ed-accent); border-radius: 4px; color: var(--ed-fg); font: inherit; padding: 2px 6px; resize: vertical; }
.ed__cue-input--ms { flex: none; width: 90px; }
.ed__cue-empty { color: var(--ed-fg-muted); padding: 6px 8px; font-size: 12px; }
```

- [ ] **Step 7: Migrate e2e selectors**

The chip class is gone; rows carry the raw kind text, so existing `toContainText("clear")` / `("wait")` assertions still hold.

```bash
sed -i 's/locator("\.ed__chip")/getByTestId("cue-row")/g' e2e/timeline-actions.spec.ts e2e/camera-editor.spec.ts e2e/credits-editor.spec.ts e2e/media-library.spec.ts e2e/inspector.spec.ts e2e/persistence.spec.ts e2e/drag-pos.spec.ts
grep -rn "ed__chip" e2e tests components app || echo "no chip references left"
```

Expected: `no chip references left` (the `.ed__chip` CSS rules in `editor.css` may stay if other code uses them; delete them only if the grep above shows nothing in `components/`).

- [ ] **Step 8: Run tests**

Run: `npx vitest run tests/unit/cue-sheet.test.tsx && npx tsc --noEmit && npm run lint`
Expected: PASS, no type or lint errors.

Run: `npm run test:e2e -- e2e/timeline-actions.spec.ts e2e/camera-editor.spec.ts e2e/credits-editor.spec.ts e2e/media-library.spec.ts e2e/inspector.spec.ts e2e/persistence.spec.ts e2e/drag-pos.spec.ts`
Expected: PASS.

- [ ] **Step 9: Commit**

```bash
git add components/editor/RefThumb.tsx components/editor/CueSheet.tsx components/editor/Timeline.tsx app/editor/editor.css tests/unit/cue-sheet.test.tsx e2e/
git commit -m "feat(editor): cue-sheet timeline with inline text and wait editing"
```

---

### Task 5: `stage-items` + `stage-drag` — pure geometry and drag math

**Files:**
- Create: `lib/editor/stage-items.ts`, `lib/editor/stage-drag.ts`
- Modify: `tests/unit/pure-import-graph.test.ts` (add both paths)
- Test: `tests/unit/stage-items.test.ts`, `tests/unit/stage-drag.test.ts` (create)

**Interfaces:**
- Consumes: `beatTimeline`, `foldAt` (`beat-clock`); `mediaStateAt` (`engine/deck/media-state.ts`); `cameraAt`, `clampFraming`, `CameraEvent` (`camera-clock`); `descriptorFor` (`registry`); types `Action`, `Framing`, `StagePoint` (`engine/deck/types.ts`).
- Produces (`stage-items.ts`):

```ts
export const DEFAULT_TILE_WIDTH = 0.18;
export interface TileGeom { id: string; x: number; y: number; scale: number; width: number; baseWidth: number; src?: string; label?: string; round?: boolean }
export interface TileItem extends TileGeom { opacity: number; ownerIndex: number }
export function tilesAt(timeline: Action[], t: number, opts?: { keep?: number }): TileItem[];
export function moveSpan(timeline: Action[], index: number): { from: TileGeom | null; to: TileGeom } | null;
export function cameraSpan(events: CameraEvent[], deckStart: number, to: { x?: number; y?: number }, zoom: number): { from: Framing; to: Framing };
export function frameRect(f: Framing): { left: number; top: number; width: number; height: number };
export function panFrame(f: Framing, dx: number, dy: number): Framing;
```

- Produces (`stage-drag.ts`):

```ts
export const SNAP = 0.01; export const NUDGE = 0.005; export const NUDGE_BIG = 0.05;
export const TILE_WIDTH: { min: 0.05; max: 0.6 }; export const TILE_SCALE: { min: 0.2; max: 3 };
export const DEFAULT_HANDLE_POS: StagePoint; // { x: 0.1, y: 0.2 }
export interface Anchor { key: "pos" | "to"; point: StagePoint; world: boolean; set: boolean }
export function anchorOf(a: Action | undefined): Anchor | null;
export function dragPoint(start: StagePoint, dx: number, dy: number, opts?: { axisLock?: boolean; snap?: boolean }): StagePoint;
export function nudge(p: StagePoint, key: string, big: boolean): StagePoint | null;
export function resizeTileWidth(centerX: number, pointerX: number): number;
export function scaleForWidth(width: number, baseWidth: number): number;
export function screenToWorld(f: Framing, sx: number, sy: number): StagePoint;
export function worldDelta(dxPx: number, dyPx: number, rect: { width: number; height: number }, zoom: number): { dx: number; dy: number };
export function samePoint(a: StagePoint, b: StagePoint): boolean;
```

- [ ] **Step 1: Write the failing tests**

```ts
// tests/unit/stage-items.test.ts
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
```

```ts
// tests/unit/stage-drag.test.ts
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
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run tests/unit/stage-items.test.ts tests/unit/stage-drag.test.ts`
Expected: FAIL — modules not found.

- [ ] **Step 3: Implement `stage-items.ts`**

```ts
// lib/editor/stage-items.ts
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
```

- [ ] **Step 4: Implement `stage-drag.ts`**

```ts
// lib/editor/stage-drag.ts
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
```

Add `"lib/editor/stage-items.ts",` and `"lib/editor/stage-drag.ts",` to the `test.each` list in `tests/unit/pure-import-graph.test.ts`.

- [ ] **Step 5: Run tests**

Run: `npx vitest run tests/unit/stage-items.test.ts tests/unit/stage-drag.test.ts tests/unit/pure-import-graph.test.ts && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add lib/editor/stage-items.ts lib/editor/stage-drag.ts tests/unit/stage-items.test.ts tests/unit/stage-drag.test.ts tests/unit/pure-import-graph.test.ts
git commit -m "feat(editor): pure stage geometry and drag math for the overlay"
```

---

### Task 6: `StageOverlay` — boxes, drag, resize, nudge, start→end (replaces `PosHandle`)

**Files:**
- Create: `components/editor/StageOverlay.tsx`
- Modify: `components/editor/DeckCanvas.tsx` (mount the overlay; delete `PosHandle` and its now-unused imports `descriptorFor`, `getPath`), `app/editor/editor.css`
- Test: `tests/unit/stage-overlay.test.tsx` (create); e2e in Task 8

**Interfaces:**
- Consumes: Task 1 `paint` state; Task 2 `data-action-index`; Task 5 `tilesAt`, `moveSpan`, `cameraSpan`, `frameRect`, `panFrame`, `TileGeom`, `anchorOf`, `dragPoint`, `nudge`, `resizeTileWidth`, `scaleForWidth`, `screenToWorld`, `worldDelta`, `samePoint`; Task 4 `RefThumb`; `effectiveZoom` (`components/editor/CameraPick.tsx`); `usePointerDrag`, `DragCtx` (`lib/editor/usePointerDrag.ts`); `cameraAt`, `cameraEvents`, `cameraTransform` (`camera-clock`).
- Produces: `export function StageOverlay(props: { hostRef: RefObject<HTMLDivElement | null>; t: number; rev: number; beatStart: number })`.

- [ ] **Step 1: Write the failing test** (jsdom has no layout, so this pins rendering and keyboard; dragging is covered by e2e in Task 8)

```tsx
// tests/unit/stage-overlay.test.tsx
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act, cleanup } from "@testing-library/react";
import { createRef } from "react";
import { StageOverlay } from "@/components/editor/StageOverlay";
import { useEditor } from "@/lib/editor/store";
import type { DeckDoc } from "@/engine/deck-doc";

const doc = { version: 1, meta: { id: "d", title: "T" }, scenes: [{ id: "s", beats: [{ id: "b", timeline: [
  { kind: "media", id: "logo", pos: { x: 0.3, y: 0.4 }, width: 0.2, durationMs: 500, label: "Logo" }, // 0
  { kind: "wait", ms: 1000 },                                                                          // 1
  { kind: "media_move", id: "logo", to: { x: 0.7, y: 0.4 }, durationMs: 800 },                        // 2
  { kind: "camera", to: { zoom: 2, x: 0.5, y: 0.5 }, durationMs: 1000 },                               // 3
  { kind: "text", value: "Free line", in: "fade" },                                                    // 4
  { kind: "wait", ms: 1000 },                                                                          // 5
] }] }] } as DeckDoc;

const pos = () => (useEditor.getState().doc!.scenes[0].beats[0].timeline[0] as { pos: { x: number; y: number } }).pos;
function mount(t: number) {
  const host = createRef<HTMLDivElement>();
  render(<div ref={host}><StageOverlay hostRef={host} t={t} rev={0} beatStart={0} /></div>);
}

describe("StageOverlay", () => {
  beforeEach(() => act(() => { useEditor.getState().load(doc); useEditor.getState().select(0); }));
  afterEach(cleanup);

  it("boxes a tile on screen, labelled, owned by its media action", () => {
    mount(1);
    const box = screen.getByTestId("stage-box");
    expect(box.getAttribute("data-kind")).toBe("tile");
    expect(box.getAttribute("data-index")).toBe("0");
    expect(box.textContent).toContain("Logo");
  });

  it("selecting the tile's media action shows a resize handle", () => {
    act(() => useEditor.getState().selectAction(0));
    mount(1);
    expect(screen.getByTestId("stage-box-resize")).toBeTruthy();
  });

  it("a selected media_move shows its start ghost and end box instead of the playhead box", () => {
    act(() => useEditor.getState().selectAction(2));
    mount(1);
    expect(screen.getByTestId("stage-move-ghost")).toBeTruthy();
    expect(screen.getByTestId("stage-move-end").getAttribute("data-index")).toBe("2");
    expect(screen.queryAllByTestId("stage-box")).toHaveLength(0);
  });

  it("a selected camera shows its start and target frames", () => {
    act(() => useEditor.getState().selectAction(3));
    mount(1.5);
    expect(screen.getByTestId("stage-cam-from")).toBeTruthy();
    expect(screen.getByTestId("stage-cam-to").style.width).toBe("50%");
  });

  it("a selected text line without pos gets the point handle", () => {
    act(() => useEditor.getState().selectAction(4));
    mount(2);
    expect(screen.getByTestId("pos-handle")).toBeTruthy();
  });

  it("arrow keys nudge the selected action's point, one write per press", () => {
    act(() => useEditor.getState().selectAction(0));
    mount(1);
    const past = useEditor.getState().past.length;
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(pos()).toEqual({ x: 0.305, y: 0.4 });
    fireEvent.keyDown(window, { key: "ArrowDown", shiftKey: true });
    expect(pos()).toEqual({ x: 0.305, y: 0.45 });
    expect(useEditor.getState().past.length).toBe(past + 2);
  });

  it("arrow keys do nothing while typing in an input", () => {
    act(() => useEditor.getState().selectAction(0));
    mount(1);
    const input = document.createElement("input");
    document.body.appendChild(input);
    fireEvent.keyDown(input, { key: "ArrowRight" });
    expect(pos()).toEqual({ x: 0.3, y: 0.4 });
    input.remove();
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/unit/stage-overlay.test.tsx`
Expected: FAIL — cannot resolve `@/components/editor/StageOverlay`.

- [ ] **Step 3: Implement `StageOverlay.tsx`**

```tsx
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
  }, [timeline, selected, selectedAction, updateAction]);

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
        {tiles.filter((g) => !(moveSel && g.id === moveSel.id)).map((g) =>
          tileBox(g, { index: g.ownerIndex, testId: "stage-box", opacity: g.opacity, active: g.ownerIndex === selectedAction, resizable: g.ownerIndex === selectedAction }))}
        {span?.from && (
          <svg className="ed__stage-path" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
            <line x1={span.from.x * 100} y1={span.from.y * 100} x2={(span.to.x + endOff.ox) * 100} y2={(span.to.y + endOff.oy) * 100} vectorEffect="non-scaling-stroke" />
          </svg>
        )}
        {span?.from && tileBox(span.from, { index: selectedAction!, testId: "stage-move-ghost", active: false, ghost: true })}
        {span && tileBox(span.to, { index: selectedAction!, testId: "stage-move-end", active: true, resizable: true })}
        {frames && <div data-testid="stage-cam-from" className="ed__stage-frame ed__stage-frame--from" style={rectStyle(frames.from)} />}
        {frames && (
          <div data-testid="stage-cam-to" className="ed__stage-frame"
            style={rectStyle(preview?.index === selectedAction ? panFrame(frames.to, preview.dx, preview.dy) : frames.to)}
            onPointerDown={camDown(selectedAction!, camSel!, frames.to)} />
        )}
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
```

- [ ] **Step 4: Mount it in `DeckCanvas.tsx`**

1. Add `import { StageOverlay } from "./StageOverlay";`.
2. Delete the `void paint;` line added in Task 1.
3. Replace `<PosHandle hostRef={host} redraw={draw} />` with:

```tsx
        {/* Editable outlines (spec §5.4). z 5: over art/notes/text/fade, under ObjectStage (6). Hidden
            while picking: the pick reads against a bare full-frame stage. */}
        {!picking && <StageOverlay hostRef={host} t={paint.t} rev={paint.rev} beatStart={beatStart} />}
```

4. Delete the whole `PosHandle` function and its doc comment. Remove `descriptorFor` and `getPath` imports if nothing else in the file uses them (`npx tsc --noEmit` + `npm run lint` will tell you).

- [ ] **Step 5: CSS** — append to `app/editor/editor.css`:

```css
/* Stage overlay (spec §5.4–5.8) */
.ed__stage { position: absolute; inset: 0; z-index: 5; pointer-events: none; }
.ed__stage-world { position: absolute; inset: 0; transform-origin: 0 0; pointer-events: none; }
.ed__stage-box { position: absolute; box-sizing: border-box; border: 1px dashed rgba(253,243,228,0.55); pointer-events: auto; cursor: move; touch-action: none; }
.ed__stage-box--tile { transform: translate(-50%, -50%); }
.ed__stage-box--active { border: 2px solid var(--ed-accent); }
.ed__stage-box--ghost { border-style: dotted; cursor: default; }
.ed__stage-thumb { display: block; width: 100%; height: auto; opacity: 0.45; pointer-events: none; }
span.ed__stage-thumb, .ed__stage-stub { display: block; width: 100%; aspect-ratio: 1 / 1; background: rgba(0,0,0,0.25); }
.ed__stage-thumb--round { aspect-ratio: 1 / 1; border-radius: 50%; object-fit: cover; }
.ed__stage-tag { position: absolute; left: 0; top: 0; transform: translateY(-100%); font: 10px var(--ed-mono); background: var(--ed-bg-2); color: var(--ed-fg); padding: 1px 4px; border-radius: 3px; white-space: nowrap; pointer-events: none; }
.ed__stage-resize { position: absolute; right: -6px; bottom: -6px; width: 12px; height: 12px; background: var(--ed-accent); border-radius: 2px; cursor: nwse-resize; pointer-events: auto; touch-action: none; }
.ed__stage-frame { position: absolute; box-sizing: border-box; border: 2px solid var(--ed-accent); cursor: move; pointer-events: auto; touch-action: none; }
.ed__stage-frame--from { border: 2px dashed rgba(253,243,228,0.6); pointer-events: none; }
.ed__stage-path { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; pointer-events: none; }
.ed__stage-path line { stroke: var(--ed-accent); stroke-width: 2; stroke-dasharray: 6 4; }
.ed__pos-handle { position: absolute; transform: translate(-50%, -50%); width: 18px; height: 18px; border-radius: 50%; border: 2px solid var(--ed-accent); background: rgba(212,168,67,0.35); cursor: grab; pointer-events: auto; padding: 0; touch-action: none; }
```

- [ ] **Step 6: Run tests**

Run: `npx vitest run tests/unit/stage-overlay.test.tsx tests/unit/deck-canvas-*.test.tsx tests/unit/camera-pick.test.tsx && npx tsc --noEmit && npm run lint`
Expected: PASS.

Run: `npm run test:e2e -- e2e/drag-pos.spec.ts e2e/camera-editor.spec.ts e2e/deck-canvas.spec.ts e2e/object-drag.spec.ts`
Expected: PASS (`drag-pos` now drags the overlay's `pos-handle` and commits once on release).

- [ ] **Step 7: Commit**

```bash
git add components/editor/StageOverlay.tsx components/editor/DeckCanvas.tsx app/editor/editor.css tests/unit/stage-overlay.test.tsx
git commit -m "feat(editor): stage overlay with draggable tile/text boxes and start→end handles"
```

---

### Task 7: Inspector — x/y and w/h fields side by side; taller text value

**Files:**
- Modify: `components/editor/Inspector.tsx` (action branch, the `d.schema.filter(...).map(...)` block ~lines 79–98), `components/editor/Field.tsx` (textarea `minHeight`), `app/editor/editor.css`
- Test: `tests/unit/inspector-pairs.test.tsx` (create)

**Interfaces:**
- Produces: a `div.ed__field-pair` with `data-testid="pair-<first key>"` wrapping each adjacent `*.x`/`*.y` or `*.w`/`*.h` pair.

- [ ] **Step 1: Write the failing test**

```tsx
// tests/unit/inspector-pairs.test.tsx
import { it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, act, cleanup } from "@testing-library/react";
import { Inspector } from "@/components/editor/Inspector";
import { useEditor } from "@/lib/editor/store";
import type { DeckDoc } from "@/engine/deck-doc";

const doc = { version: 1, meta: { id: "d", title: "T" }, scenes: [{ id: "s", beats: [{ id: "b", timeline: [
  { kind: "text", value: "x", in: "fade", pos: { x: 0.2, y: 0.3 } },
  { kind: "obj_move", target: "", to: {} },
] }] }] } as DeckDoc;

beforeEach(() => act(() => { useEditor.getState().load(doc); useEditor.getState().select(0); }));
afterEach(cleanup);

it("puts Pos X and Pos Y in one row", () => {
  act(() => useEditor.getState().selectAction(0));
  render(<Inspector />);
  const pair = screen.getByTestId("pair-pos.x");
  expect(pair.querySelector('[data-testid="field-pos.x"]')).toBeTruthy();
  expect(pair.querySelector('[data-testid="field-pos.y"]')).toBeTruthy();
});

it("pairs To X/Y and To W/H separately", () => {
  act(() => useEditor.getState().selectAction(1));
  render(<Inspector />);
  expect(screen.getByTestId("pair-to.x").querySelector('[data-testid="field-to.y"]')).toBeTruthy();
  expect(screen.getByTestId("pair-to.w").querySelector('[data-testid="field-to.h"]')).toBeTruthy();
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/unit/inspector-pairs.test.tsx`
Expected: FAIL — no `pair-pos.x`.

- [ ] **Step 3: Implement**

In `Inspector.tsx`, add above `export function Inspector()`:

```tsx
/** Adjacent schema keys shown side by side: `p.x`+`p.y`, `p.w`+`p.h`. */
function pairs(a: string, b: string | undefined): boolean {
  if (!b) return false;
  const dot = a.lastIndexOf(".");
  if (dot < 0) return false;
  const pre = a.slice(0, dot + 1), end = a.slice(dot + 1);
  return (end === "x" && b === `${pre}y`) || (end === "w" && b === `${pre}h`);
}
```

Replace the `{d.schema.filter((f) => !f.showIf || !!getPath(action, f.showIf)).map((f) => { ... })}` expression with a precomputed list. Move the existing per-field body, unchanged, into a local `renderField`:

```tsx
  const fields = d.schema.filter((f) => !f.showIf || !!getPath(action, f.showIf));
  const renderField = (f: (typeof fields)[number]) => {
    const spec = f.type === "objectRef"
      ? { ...f, options: objectRefOptions(doc?.scenes.find((sc) => sc.id === sceneId)) }
      : f;
    // Clip options are written whole at clipKey (art.clips is keyed by media refs, whose ids contain a ".").
    const clipKey = f.type === "asset" ? f.clipKey : undefined;
    const extra = clipKey
      ? { clips: getPath(action, clipKey), onClipsChange: (v: unknown) => updateAction(selected, selectedAction!, clipKey, v) }
      : undefined;
    // A credits action with no `area` runs on DEFAULT_CREDITS_AREA. A partial area would fail
    // validation (and the deck would not save), so the first edit of any Area sub-field seeds the
    // whole area from the default, then applies that edit — in one write (one undo step).
    // A cleared Area box (NaN) writes nothing, so it can neither seed nor store a NaN.
    const isArea = action.kind === "credits" && f.key.startsWith("area.");
    const areaKey = isArea && !getPath(action, "area") ? f.key.slice(5) : null;
    const value = areaKey ? (DEFAULT_CREDITS_AREA as unknown as Record<string, number>)[areaKey] : getPath(action, f.key);
    const onChange = (v: unknown) => {
      if (isArea && !(typeof v === "number" && Number.isFinite(v))) return;
      if (areaKey) updateAction(selected, selectedAction!, "area", { ...DEFAULT_CREDITS_AREA, [areaKey]: v });
      else updateAction(selected, selectedAction!, f.key, v);
    };
    return <Field key={f.key} spec={spec} value={value} onChange={onChange} extra={extra} />;
  };
  const rendered: React.ReactNode[] = [];
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i], g = fields[i + 1];
    if (pairs(f.key, g?.key)) {
      rendered.push(<div key={`${f.key}+`} className="ed__field-pair" data-testid={`pair-${f.key}`}>{renderField(f)}{renderField(g!)}</div>);
      i++;
    } else rendered.push(renderField(f));
  }
```

Place this block after `const d = descriptorFor(action);` and render `{rendered}` where the old `.map(...)` expression was. (If `React` is not in scope for the `React.ReactNode` type, add `import type { ReactNode } from "react";` and use `ReactNode[]`.)

In `Field.tsx`, change the textarea `minHeight: 48` to `minHeight: 96` (the only `textarea` field is text `value`).

Append to `app/editor/editor.css`:

```css
.ed__field-pair { display: flex; gap: 8px; }
.ed__field-pair > * { flex: 1; min-width: 0; }
```

- [ ] **Step 4: Run tests**

Run: `npx vitest run tests/unit/inspector-pairs.test.tsx tests/unit/inspector-*.test.tsx tests/unit/field-*.test.tsx && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add components/editor/Inspector.tsx components/editor/Field.tsx app/editor/editor.css tests/unit/inspector-pairs.test.tsx
git commit -m "feat(editor): inspector shows x/y and w/h pairs side by side"
```

---

### Task 8: End-to-end layer editing + docs

**Files:**
- Create: `e2e/layer-editing.spec.ts`
- Modify: `docs/MM_MORGANA.md` (one bullet, after the "Credits, drawn titles…" bullet)

**Interfaces:**
- Consumes: every testid listed in Global Constraints.

- [ ] **Step 1: Write the e2e spec**

```ts
// e2e/layer-editing.spec.ts
import { expect, test, type Page, type APIRequestContext } from "@playwright/test";

let id = "";
test.beforeEach(({}, info) => { id = `e2e-layer-editing-${info.parallelIndex}`; });
test.afterEach(async ({ request }) => { await request.delete(`/api/decks/${id}`); });

const timeline = [
  { kind: "media", id: "logo", pos: { x: 0.3, y: 0.4 }, label: "Logo", width: 0.2, in: "fade", durationMs: 500 }, // 0
  { kind: "wait", ms: 1000 },                                                                                    // 1
  { kind: "text", value: "Hello festival", in: "fade", pos: { x: 0.5, y: 0.7 } },                               // 2
  { kind: "wait", ms: 1000 },                                                                                    // 3
  { kind: "media_move", id: "logo", to: { x: 0.7, y: 0.4 }, durationMs: 800 },                                  // 4
  { kind: "wait", ms: 500 },                                                                                     // 5
  { kind: "camera", to: { zoom: 2, x: 0.5, y: 0.5 }, durationMs: 1000 },                                         // 6
  { kind: "wait", ms: 1500 },                                                                                    // 7
];

async function open(page: Page, request: APIRequestContext) {
  await request.delete(`/api/decks/${id}`).catch(() => {});
  await request.post("/api/decks", { data: { id, title: "Layer editing" } });
  await request.put(`/api/decks/${id}`, { data: { version: 1, meta: { id, title: "Layer editing" }, scenes: [{ id: "s", beats: [{ id: "a", timeline }] }] } });
  await page.goto(`/editor?deck=${id}`);
  await expect(page.getByTestId("cue-row")).toHaveCount(timeline.length);
}
async function saved(request: APIRequestContext, i: number): Promise<Record<string, any>> {
  return (await (await request.get(`/api/decks/${id}`)).json()).scenes[0].beats[0].timeline[i];
}
/** Drag the centre of `loc` by a fraction of the canvas size. */
async function dragBy(page: Page, loc: ReturnType<Page["getByTestId"]>, fx: number, fy: number) {
  const host = (await page.locator(".ed__canvas-host").boundingBox())!;
  const b = (await loc.boundingBox())!;
  const x = b.x + b.width / 2, y = b.y + b.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + fx * host.width, y + fy * host.height, { steps: 8 });
  await page.mouse.up();
}
const clockSec = (s: string) => { const m = s.match(/(\d+):(\d+(?:\.\d+)?)/)!; return Number(m[1]) * 60 + Number(m[2]); };

test("filter finds a text line; clicking selects it and boxes it on the canvas", async ({ page, request }) => {
  await open(page, request);
  await page.getByTestId("cue-filter").fill("festival");
  await expect(page.getByTestId("cue-row")).toHaveCount(1);
  await page.getByTestId("cue-row").click();
  await expect(page.getByTestId("inspector")).toContainText("Text action");
  await expect(page.locator('[data-testid="stage-box"][data-kind="text"][data-index="2"]')).toBeVisible();
});

test("inline text edit persists", async ({ page, request }) => {
  await open(page, request);
  await page.getByTestId("cue-row").nth(2).dblclick();
  await page.getByTestId("cue-edit-text").fill("Hello world");
  await page.getByTestId("cue-edit-text").press("Enter");
  await expect(page.getByTestId("cue-row").nth(2)).toContainText("Hello world");
  await expect.poll(async () => (await saved(request, 2)).value).toBe("Hello world");
  await page.reload();
  await expect(page.getByTestId("cue-row").nth(2)).toContainText("Hello world");
});

test("inline wait edit shifts later start times", async ({ page, request }) => {
  await open(page, request);
  const time = page.getByTestId("cue-row").nth(2).locator(".ed__cue-time");
  const before = clockSec(await time.innerText());
  await page.getByTestId("cue-row").nth(1).dblclick();
  await page.getByTestId("cue-edit-ms").fill("2000");
  await page.getByTestId("cue-edit-ms").press("Enter");
  await expect.poll(async () => clockSec(await time.innerText()) - before).toBeCloseTo(1, 1);
});

test("drag a tile, one undo restores it; resize changes width", async ({ page, request }) => {
  await open(page, request);
  await page.getByTestId("cue-row").nth(0).click();
  const box = page.locator('[data-testid="stage-box"][data-index="0"]');
  await expect(box).toBeVisible();
  await dragBy(page, box, 0.1, 0);
  await expect.poll(async () => (await saved(request, 0)).pos.x).toBeCloseTo(0.4, 1);
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(async () => (await saved(request, 0)).pos.x).toBeCloseTo(0.3, 2);

  await dragBy(page, page.getByTestId("stage-box-resize"), 0.05, 0);
  await expect.poll(async () => (await saved(request, 0)).width).toBeCloseTo(0.3, 1);
});

test("media_move shows start ghost; dragging the end changes `to`", async ({ page, request }) => {
  await open(page, request);
  await page.getByTestId("cue-row").nth(4).click();
  await expect(page.getByTestId("stage-move-ghost")).toBeVisible();
  await dragBy(page, page.getByTestId("stage-move-end"), -0.1, 0);
  await expect.poll(async () => (await saved(request, 4)).to.x).toBeCloseTo(0.6, 1);
});

test("camera shows start and target frames; dragging the target pans `to`", async ({ page, request }) => {
  await open(page, request);
  await page.getByTestId("cue-row").nth(6).click();
  await expect(page.getByTestId("stage-cam-from")).toBeVisible();
  await dragBy(page, page.getByTestId("stage-cam-to"), 0.1, 0);
  await expect.poll(async () => (await saved(request, 6)).to.x).toBeCloseTo(0.6, 1);
  expect((await saved(request, 6)).to.zoom).toBe(2);
});
```

Note on the undo step: `ControlOrMeta+z` is handled by the editor page's window `keydown` handler, which ignores events whose target is an input — the body click makes sure focus is not left in the filter box.

- [ ] **Step 2: Run it**

Run: `npm run test:e2e -- e2e/layer-editing.spec.ts`
Expected: all 6 PASS. If a drag lands short, check that the box is not covered by another element (`page.locator('[data-testid="stage-box"]').evaluate(e => getComputedStyle(e).pointerEvents)` must be `auto`) before changing tolerances.

- [ ] **Step 3: Full suite**

Run: `npm test && npx tsc --noEmit && npm run lint && npm run test:e2e`
Expected: PASS, except the known WSL-only `library.spec.ts` "empty state" `EXDEV` failure.

- [ ] **Step 4: Deep-dive bullet**

Add to `docs/MM_MORGANA.md`, after the "Credits, drawn titles, text particles, fade to black (sub-project 6)" bullet block:

```markdown
- **Editor: cue sheet + stage overlay (2026-11-30).** The timeline under the canvas is a cue sheet
  (`components/editor/CueSheet.tsx`, rows from pure `lib/editor/cue-rows.ts`): deck time, kind,
  readable label, duration; click selects + seeks; double-click edits text `value` / wait `ms` in
  place. The canvas carries `StageOverlay` (replaced `PosHandle`): boxes for tiles (from
  `mediaStateAt` via pure `lib/editor/stage-items.ts`, drawn by the overlay because `seek.ts` does not
  render tiles) and for positioned text (measured from `seek.ts` lines tagged `data-action-index`),
  start→end for a selected `media_move`/`camera`, and a point handle for other `pos` actions. Tile,
  move and camera geometry sits in a camera-transformed world wrapper like `.cin__world`; drag math is
  in pure `lib/editor/stage-drag.ts`. Every gesture commits once on release (one undo step).
  **Gotcha:** the store rebuilds `beats` on every commit, so `DeckCanvas` must key its playhead reset
  on the beat's identity (`beatKey`), never on `flat` — otherwise every edit jumps the canvas to t = 0.
  Spec: `docs/superpowers/specs/2026-11-30-layer-editing-ui-design.md`.
```

- [ ] **Step 5: Commit**

```bash
git add e2e/layer-editing.spec.ts docs/MM_MORGANA.md
git commit -m "test(e2e): layer editing via cue sheet and stage overlay; deep-dive note"
```
