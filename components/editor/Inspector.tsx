"use client";
import type { ReactNode } from "react";
import { useEditor } from "@/lib/editor/store";
import { descriptorFor, REGISTRY } from "@/lib/editor/registry";
import { descriptorForObject } from "@/lib/editor/object-registry";
import { getObjectAt } from "@/lib/editor/object-tree";
import { getPath } from "@/lib/editor/paths";
import { primaryPath } from "@/lib/editor/selection";
import { objectRefOptions } from "@/lib/editor/object-gating";
import { DEFAULT_CREDITS_AREA } from "@/engine/deck/credits";
import { Field } from "./Field";
import { AnimationsPanel } from "./AnimationsPanel";

const CONVERT_KIND_OPTIONS = Object.values(REGISTRY).map((d) => ({ value: d.kind, label: d.label }));

/** Adjacent schema keys shown side by side: `p.x`+`p.y`, `p.w`+`p.h`. */
function pairs(a: string, b: string | undefined): boolean {
  if (!b) return false;
  const dot = a.lastIndexOf(".");
  if (dot < 0) return false;
  const pre = a.slice(0, dot + 1), end = a.slice(dot + 1);
  return (end === "x" && b === `${pre}y`) || (end === "w" && b === `${pre}h`);
}

export function Inspector() {
  const doc = useEditor((s) => s.doc);
  const beats = useEditor((s) => s.beats);
  const selected = useEditor((s) => s.selected);
  const selectedAction = useEditor((s) => s.selectedAction);
  const selectedObjectPaths = useEditor((s) => s.selectedObjectPaths);
  const selectedObjectPath = primaryPath(selectedObjectPaths);
  const updateAction = useEditor((s) => s.updateAction);
  const convertAction = useEditor((s) => s.convertAction);
  const updateObject = useEditor((s) => s.updateObject);
  const deleteObject = useEditor((s) => s.deleteObject);
  const cameraPick = useEditor((s) => s.cameraPick);
  const setCameraPick = useEditor((s) => s.setCameraPick);
  const sceneId = beats[selected]?.sceneId;

  // Object selection takes precedence (mutually exclusive with action selection).
  if (selectedObjectPaths.length > 1 && sceneId) {
    return (
      <div className="ed__inspector" data-testid="inspector">
        <div data-testid="inspector-multi" style={{ fontFamily: "var(--ed-disp)", fontSize: 14, marginBottom: 8 }}>
          {selectedObjectPaths.length} objects selected
        </div>
        <p style={{ opacity: 0.6, fontSize: 12 }}>Group or ungroup from the Layers panel toolbar.</p>
      </div>
    );
  }

  if (selectedObjectPath && sceneId) {
    const objects = doc?.scenes.find((sc) => sc.id === sceneId)?.objects ?? [];
    const obj = getObjectAt(objects, selectedObjectPath);
    if (obj) {
      const d = descriptorForObject(obj);
      return (
        <div className="ed__inspector" data-testid="inspector">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 11 }}>
            <div style={{ fontFamily: "var(--ed-disp)", fontSize: 14 }}>{d.label} object</div>
            <button className="ed__icon" data-testid="object-delete" title="Delete object" onClick={() => deleteObject(sceneId, selectedObjectPath)}>✕</button>
          </div>
          {d.schema.map((f) => (
            <Field key={f.key} spec={f} value={getPath(obj, f.key)} onChange={(v) => updateObject(sceneId, selectedObjectPath, f.key, v)} />
          ))}
          <AnimationsPanel sceneId={sceneId} objectPath={selectedObjectPath} />
        </div>
      );
    }
  }

  const action = selectedAction != null ? beats[selected]?.beat.timeline[selectedAction] : undefined;
  if (!action) return <div className="ed__inspector" data-testid="inspector"><p style={{ opacity: 0.6 }}>Select an object or action to edit.</p></div>;
  const d = descriptorFor(action);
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
  const rendered: ReactNode[] = [];
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i], g = fields[i + 1];
    if (pairs(f.key, g?.key)) {
      rendered.push(<div key={`${f.key}+`} className="ed__field-pair" data-testid={`pair-${f.key}`}>{renderField(f)}{renderField(g!)}</div>);
      i++;
    } else rendered.push(renderField(f));
  }
  return (
    <div className="ed__inspector" data-testid="inspector">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 11 }}>
        <div style={{ fontFamily: "var(--ed-disp)", fontSize: 14 }}>{d.label} action</div>
        <select
          data-testid="action-convert"
          value={action.kind}
          onChange={(e) => { if (e.target.value !== action.kind) convertAction(selected, selectedAction!, e.target.value); }}
          style={{ fontSize: 12 }}
        >
          {CONVERT_KIND_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
      </div>
      {d.schema.length === 0 && <p style={{ opacity: 0.6, fontSize: 12 }}>No editable fields.</p>}
      {rendered}
      {/* The canvas (DeckCanvas → CameraPick) owns the pick itself; this only enters/leaves the mode. */}
      {d.pick === "camera" && (
        <button
          className="ed__pill ed__pill--ghost"
          data-testid="camera-pick"
          aria-pressed={cameraPick}
          onClick={() => setCameraPick(!cameraPick)}
        >
          {cameraPick ? "Picking… (Esc cancels)" : "Pick on canvas"}
        </button>
      )}
    </div>
  );
}
