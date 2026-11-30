# Layer editing UI — cue sheet + stage overlay

**Status:** design approved in chat 2026-11-30; awaiting spec review.
**Driver:** the Alt-Ctrl 2027 festival deck (`alt-ctrl-2027`): 4 beats, ~130 timeline actions
(57 `wait`, 17 `media`, 13 `text`, 12 `camera`, 12 `fade_out`, 10 `media_out`, 8 `art`, fades,
credits), zero scene objects. Editing it through MCP / AI assist is too slow; the editor UI
must make it practical by hand.

## 1. Problem

1. **The timing sequence is unreadable.** `Timeline.tsx` renders a wrapping chip row
   (`text:fade (0.6s)`, `media (0.5s)`). Chips show neither the text, the tile, nor when the
   action starts, so 30+ chips per beat cannot be told apart.
2. **Positions are invisible.** Positions are `Pos X` / `Pos Y` number boxes; `PosHandle` shows
   one dot for the selected action only. Media `width` is a slider with no canvas handle.
3. **Tiles are not drawn in the editor at all.** `renderBeatAt` (`engine/authoring/seek.ts`)
   skips `media*` actions, so the deck's 17 tiles never appear on the editor canvas.
4. **Start/end of motion exists only as numbers** — `media_move.to`, `camera.to`.
5. `PosHandle` calls `updateAction` on every `pointermove`, so one drag is many undo steps.
6. **Every edit resets the canvas playhead to 0.** `DeckCanvas` resets `t` in an effect keyed on
   `flat`, and the store rebuilds `beats` (new `FlatBeat` objects) on every commit. Editing a tile
   or line mid-beat would make it vanish from under the cursor. Fixed here (§5.7).

## 2. Goals / success criteria

- Any text line or tile can be found in the sequence by its content and its start time.
- Text can be edited in place in the sequence.
- What is on screen at the playhead is visible on the canvas as labelled boxes, and each can be
  moved/resized by dragging; one drag = one undo step.
- A selected `media_move` or `camera` shows its start and end, and the end can be dragged.
- No deck-format change; no engine behaviour change (one inert `data-` attribute in `seek.ts`).

## 3. Non-goals

- Drag-to-retime / Gantt lanes (a possible later phase; the cue sheet is the first phase).
- Whole-deck continuous playback in the editor and pixel-exact tile rendering (§7c).
- Scene objects (`obj_*`) — they already have `ObjectsLayer` / `SelectionOverlay`.
- New handling for `atMs` going out of range after a `wait` edit — the existing save rejection
  and lint cover it.
- Making `seek.ts`'s positioned text match CinematicSlide's `cin__text--pos` layout exactly
  (pre-existing editor/player difference; the overlay measures whatever `seek.ts` renders).

## 4. Approach

**(chosen)** An editor-only overlay driven by the existing pure clocks (`beatTimeline`, `foldAt`,
`mediaStateAt`, `cameraAt`, `deckLayout`). Rejected: teaching `seek.ts` to render real tiles —
that is §7c engine work, larger and riskier, and not needed to make positions editable.

## 5. Components

### 5.1 `lib/editor/cue-rows.ts` (pure)

`cueRows(doc, flatBeatIdx): CueRow[]`

```ts
interface CueRow {
  index: number;          // action index in the beat timeline
  kind: Action["kind"];
  start: number;          // beat-local seconds (beatTimeline window start)
  deckStart: number;      // deck seconds (deckLayout scene start + beat start + start)
  duration: number;       // window end − start
  label: string;          // human label, see table
  thumbs: string[];       // media/art refs or asset ids to show as thumbnails (may be empty)
  editable?: "text" | "ms"; // inline edit kind
  search: string;         // lowercased haystack for the filter: label + kind + ids
  anchored: boolean;      // carries a valid atMs
}
```

Labels:

| kind | label | inline edit |
|---|---|---|
| text | the `value` (raw, incl. `**` markup) | `value` (text) |
| wait | `wait 1.5s` | `ms` |
| media | `label ?? id` (+ thumb of `src`) | — |
| media_move | `id → (0.50, 0.40) ×1.2` (scale only if set) | — |
| media_out | `out: id` / `out: all` | — |
| camera | `zoom 2.2 @ 0.50, 0.47` (missing keys shown as `–`) | — |
| art | `mode` + thumbs of `art.to` | — |
| screen_fade | `fade → #000 100%` | — |
| credits | `credits (N entries)` | — |
| other | `descriptorFor(a).label` | — |

Must import only pure modules (it is added to `tests/unit/pure-import-graph.test.ts`).

### 5.2 `components/editor/CueSheet.tsx` (replaces the chip row in `Timeline.tsx`)

- Vertical scrolling list, one row per action: deck time (`formatClock(deckStart, {tenths:true})`,
  `⚓` when anchored), kind icon, label (with thumbnails), duration.
- `wait` rows are compact and dimmed.
- Click row → `selectAction(i)` and `canvasRef.seek(row.start)`.
- The row whose window contains the playhead `t` gets a playhead marker; the selected row is
  `aria-current` and scrolled into view (`scrollIntoView({block:"nearest"})`).
- Inline edit: double-click (or Enter on a focused selected row) on a `text` label opens a
  textarea; on a `wait` row a number box. Commit on blur / Enter (Shift+Enter = newline for
  text), Escape cancels. One commit = one `updateAction` = one undo step. Empty text is allowed.
- Filter box above the list matches `row.search`; non-matching rows hide (indices unchanged).
- Per-row actions for the selected row: existing ↑ ↓ ⧉ ✕ (same store calls, same testids).
  `＋ Add action…` select stays, inserting after the selected action as today.
- Play / Pause / time readout / scrub range / `DeckRuler` stay where they are.
- testids: `cue-sheet`, `cue-row` (with `data-index`), `cue-filter`, `cue-edit-text`, `cue-edit-ms`.

### 5.3 `lib/editor/stage-items.ts` (pure)

`stageItemsAt(timeline, t): StageItem[]` — media tiles on screen at beat-local `t`.

```ts
interface StageItem {
  kind: "tile";
  id: string;              // tile id
  x: number; y: number;    // centre, stage fractions (mediaStateAt)
  width: number;           // stage fraction: media.width ?? 0.18, × state.scale
  opacity: number;
  src?: string; label?: string; round?: boolean;
  ownerIndex: number;      // action the box edits: last reached media_move for this id, else the media action
}
```

- Built from `foldAt(timeline, t)` → `mediaStateAt`; items with `opacity <= 0` excluded.
- Height is not known purely: the overlay derives it from the image's natural aspect
  (round → 1:1; stub/unknown → 1:1).
- Also exports `moveStart(timeline, index)` — the tile state at a `media_move`'s start (fold at
  `start` excluding the move itself) — for the start ghost in §5.5.
- Pure; added to the pure-import-graph test.

### 5.4 `components/editor/StageOverlay.tsx` (replaces `PosHandle` in `DeckCanvas.tsx`)

Rendered inside `.ed__canvas-host`, z 5 (same slot as `PosHandle`), not shown while camera
picking. Receives the beat-local `t` as a prop: `DeckCanvas` keeps an overlay-`t` state, set at the same
points it already calls `onTime` (seek, play steps, beat change).

- **Tiles:** one box per `StageItem`, centred on `x,y`, width `width`, height from aspect. Draws
  a faint thumbnail (`mediaUrl(deckId, mediaId)` from `lib/api/media-client.ts` for `media:` refs, the asset resolver for built-ins — through
  `withBasePath`, never a raw path) and an id chip. Box opacity reflects `opacity` (min 0.35 so
  fading tiles stay grabbable).
- **Positioned text:** `seek.ts` sets `el.dataset.actionIndex = String(index)` on each text line it
  renders (inert attribute; `renderBeatAt` passes the window index into `applyAt`). The overlay
  measures `[data-action-index]` nodes in `canvas-text` after each draw and boxes those whose
  action has `pos`. Text without `pos` is not boxed (it flows in the shared box).
- **Selection:** click a box → `selectAction(ownerIndex)` (text: its own index). The box for the
  selected action is highlighted; others are thin outlines.
- **Drag body:** moves `pos` (`media`, `text`) or `to` (`media_move`). Live preview through local
  state; on pointerup a single `updateAction(..., "pos" | "to", {x, y})` — one undo step. Values
  rounded to 3 decimals, clamped 0–1. Shift = lock to the dominant axis; snap to 0.5 on either
  axis within 0.01.
- **Resize corner (tiles only):** writes `width` on a `media` owner (clamped 0.05–0.6, the
  registry range) or `scale` on a `media_move` owner (0.2–3). Same preview/commit rule.
- **Keyboard:** with a box-owning action selected and focus not in an input, arrows nudge by
  0.005 (Shift 0.05); each keypress is one commit.
- Uses `usePointerDrag` (as `SelectionOverlay` does) for pointer capture and the host rect.
- testids: `stage-box` (with `data-index`, `data-kind`), `stage-box-resize`.

### 5.5 Start → end display

- **media_move selected:** a dashed ghost box at `moveStart(...)`, an arrow to the end box (the
  `to` position at the move's scale). The end box is the draggable one; the ghost is display-only.
  Shown regardless of the playhead.
- **camera selected:** a dashed rect for the framing in effect at the action's start
  (`cameraAt` on events strictly before it, as `effectiveZoom` does) and a solid rect for its
  target (`to` merged over that, zoom via `effectiveZoom`). Rect = `1/zoom` of the stage, centred
  on `x,y`, clamped with `clampFraming`. Dragging the solid rect writes `to: {...to, x, y}` once on
  release (zoom stays in the Inspector field). The existing "Pick on canvas" stays.

### 5.6a Point handle (kept)

`PosHandle`'s job survives inside `StageOverlay` for a selected action with a `pos` field that has
no box: text without `pos` (default `{0.1, 0.2}`, as today), `note_emitter`, `note_circle`,
`counter_show`. Same `pos-handle` testid; it now commits once on release. Note sources are in the
camera world (§5.8); text and counters are not.

### 5.6 Inspector tidy

- Fields whose keys are a `*.x` / `*.y` pair (`pos`, `to`, `area`) render side by side in one row.
  Implemented in `Inspector.tsx` by pairing adjacent schema entries; `Field` is unchanged.
- `media` gains nothing new (width already exists); the text `Value` textarea gets a taller
  min-height (96px).

### 5.7 Playhead survives edits

`DeckCanvas` resets `t` to 0 only when the selected beat changes (key: flat index + scene id +
beat id). A content edit to the same beat pauses playback, clamps `t` to the new duration and
redraws at it. `DeckCanvas` also publishes `{t, rev}` (bumped after every draw) to the overlay so
text boxes are re-measured after each paint.

### 5.8 Camera-aware overlay

Tiles live in the camera world in the player (`.cin__world`), so tile boxes, move ghosts/ends,
camera frames and note-source handles render inside a wrapper carrying the editor's current
camera transform (`cameraAt(events, beatStart + t)`), exactly like the canvas notes world. Drag
math converts screen fractions to world fractions (divide deltas by zoom; invert the transform for
absolute points). Text boxes and text/counter handles stay in screen space (text never moves).

### 5.9 Tile visible at its own start

At a `media` action's start its entrance opacity is 0. `tilesAt` keeps a tile whose owner index is
the selected action even at opacity 0, so clicking a tile's row (which seeks to its start) still
shows its box.

### 5.10 Layout

The editor grid's timeline row grows from 216px to 300px; `.ed__timeline` becomes a flex column
and the cue list scrolls inside it.

## 6. Data flow

Store (`useEditor`) stays the only writer. Overlay and cue sheet read `beats[selected]` and write
through `updateAction` / `selectAction`. `DeckCanvas` owns `t` and passes it to `StageOverlay`;
overlay preview state is local and discarded on commit. No new store fields.

## 7. Error handling / edge cases

- Image aspect unknown until load → 1:1 box, re-render on `load`; load error → 1:1 stub box.
- A `media_move` whose tile is not shown at its start → no ghost, end box still draggable.
- Hidden filter matches → "No matching actions".
- Empty beat → existing "empty beat" message.
- A drag that ends where it began writes nothing (no undo entry).
- Overlay hidden while `cameraPick` is active.

## 8. Testing

- Unit (vitest): `cue-rows` (times incl. `atMs` anchors and deck offset, every label row,
  `editable`, `search`); `stage-items` (visibility, `ownerIndex` after a move, width × scale,
  `moveStart` chaining); `seek.ts` tags text lines with `data-action-index`; pure-import-graph
  covers both new modules.
- e2e (Playwright), on a fixture deck with a tile, a `media_move`, a positioned text line and a
  camera move:
  - filter finds a text line; clicking it seeks and selects;
  - inline text edit persists after reload;
  - inline `wait` ms edit changes later rows' start times;
  - dragging a tile box changes `pos`, and one undo restores it;
  - resizing a tile changes `width`;
  - selecting the `media_move` shows the ghost; dragging the end changes `to`;
  - selecting a camera shows both rects; dragging the target changes `to.x/y`.
- `.ed__chip` selectors in existing e2e specs become `getByTestId("cue-row")`; rows contain the
  raw kind string (`clear`, `wait`) so existing `toContainText` assertions hold.
- Existing tests that use the chip-row testids (`action-up`, `action-down`, `action-dupe`,
  `action-delete`, `action-add`, `pos-handle`) are migrated — known users: `e2e/timeline-actions.spec.ts`,
  `e2e/drag-pos.spec.ts`, `e2e/camera-editor.spec.ts`, `e2e/credits-editor.spec.ts`,
  `e2e/media-library.spec.ts`; the four action buttons and
  `action-add` keep their testids.

## 9. Files

New: `lib/editor/cue-rows.ts`, `lib/editor/stage-items.ts`, `components/editor/CueSheet.tsx`,
`components/editor/StageOverlay.tsx`, their unit tests, `e2e/layer-editing.spec.ts`.
Changed: `components/editor/Timeline.tsx` (chip row → `CueSheet`), `components/editor/DeckCanvas.tsx`
(`PosHandle` → `StageOverlay`, pass `t`), `engine/authoring/seek.ts` (`data-action-index`),
`components/editor/Inspector.tsx` (x/y pairing), editor CSS, `tests/unit/pure-import-graph.test.ts`.
Docs: `docs/MM_MORGANA.md` gets a short "Editor: cue sheet + stage overlay" bullet at closeout.
