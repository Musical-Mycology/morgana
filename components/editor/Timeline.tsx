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
