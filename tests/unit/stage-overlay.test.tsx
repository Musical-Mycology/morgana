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

  it("arrow keys do nothing while focus is inside the cue sheet or on a button", () => {
    act(() => useEditor.getState().selectAction(0));
    mount(1);
    const sheet = document.createElement("div");
    sheet.setAttribute("data-testid", "cue-sheet");
    const row = document.createElement("div");
    row.tabIndex = 0;
    sheet.appendChild(row);
    const btn = document.createElement("button");
    document.body.append(sheet, btn);
    fireEvent.keyDown(row, { key: "ArrowRight" });
    fireEvent.keyDown(btn, { key: "ArrowRight" });
    expect(pos()).toEqual({ x: 0.3, y: 0.4 });
    sheet.remove();
    btn.remove();
  });

  it("nudge ignores modifiers, a text action with no pos, and a camera action", () => {
    act(() => useEditor.getState().selectAction(0));
    mount(1);
    for (const m of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }]) fireEvent.keyDown(window, { key: "ArrowRight", ...m });
    expect(pos()).toEqual({ x: 0.3, y: 0.4 });
    const past = useEditor.getState().past.length;
    for (const i of [4, 3]) {
      act(() => useEditor.getState().selectAction(i));
      fireEvent.keyDown(window, { key: "ArrowRight" });
    }
    expect(useEditor.getState().past.length).toBe(past);
  });
});
