import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, act, cleanup } from "@testing-library/react";
import type { RefObject } from "react";
import { CueSheet, playheadIndex } from "@/components/editor/CueSheet";
import type { CanvasHandle } from "@/components/editor/DeckCanvas";
import { useEditor } from "@/lib/editor/store";
import { beatTimeline } from "@/engine/authoring/beat-clock";
import { DeckAssetsProvider } from "@/engine/asset-resolver-react";
import { mediaUrl } from "@/lib/api/media-client";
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

  it("playheadIndex honours an atMs-anchored row", () => {
    const d = { version: 1, meta: { id: "d", title: "T" }, scenes: [{ id: "s", beats: [{ id: "b0", timeline: [
      { kind: "wait", ms: 1000 },
      { kind: "screen_fade", to: 1, durationMs: 0, atMs: 500 },
      { kind: "wait", ms: 1000 },
    ] }] }] } as unknown as DeckDoc;
    const r = cueRows(d, 0);
    expect(r[1].anchored).toBe(true);
    expect(playheadIndex(r, r[1].start - 0.01)).toBe(0);
    expect(playheadIndex(r, r[1].start + 0.01)).toBe(1);
    expect(playheadIndex(r, r[2].start + 0.01)).toBe(2);
  });

  it("renders uploaded-media thumbnails through the deck asset resolver", () => {
    const id = "0123456789abcdef.png";
    const d = { version: 1, meta: { id: "d", title: "T" }, scenes: [{ id: "s", beats: [{ id: "b0", timeline: [
      { kind: "media", id: "pic", src: `media:${id}`, pos: { x: 0.5, y: 0.5 } },
    ] }] }] } as unknown as DeckDoc;
    act(() => { useEditor.getState().load(d); useEditor.getState().select(0); });
    const ref = { current: { seek: vi.fn(), play: vi.fn(), pause: vi.fn() } } as unknown as RefObject<CanvasHandle | null>;
    const { container } = render(<DeckAssetsProvider deckId="deck1"><CueSheet canvasRef={ref} t={0} /></DeckAssetsProvider>);
    const img = container.querySelector("img.ed__cue-thumb");
    expect(img?.getAttribute("src")).toBe(mediaUrl("deck1", id));
  });
});
