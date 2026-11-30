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
