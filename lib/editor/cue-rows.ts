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
    const atMs = rec.atMs;
    return {
      index,
      kind: a.kind,
      start: w.start,
      deckStart: base + w.start,
      duration: w.end - w.start,
      ...l,
      search: [l.label, a.kind, ...ids, ...l.thumbs].join(" ").toLowerCase(),
      anchored: w.end === w.start && AT_MS_KINDS.has(a.kind) && typeof atMs === "number" && Number.isFinite(atMs) && atMs >= 0,
    };
  });
}
