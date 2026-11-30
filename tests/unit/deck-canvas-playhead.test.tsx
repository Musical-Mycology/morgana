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
