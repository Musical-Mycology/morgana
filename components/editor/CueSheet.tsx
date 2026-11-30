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
              {r.thumbs.slice(0, 3).map((ref, i) => <RefThumb key={`${i}:${ref}`} refKey={ref} className="ed__cue-thumb" />)}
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
