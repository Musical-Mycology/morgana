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
  renderBeatAt(timeline, 10, { textHost: host, art: null });
  const tagged = [...host.querySelectorAll("[data-action-index]")].map((e) => [e.getAttribute("data-action-index"), e.textContent]);
  expect(tagged).toEqual([["0", "A"], ["2", "B"]]);
});
