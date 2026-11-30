"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./editor.css";
import { useEditor } from "@/lib/editor/store";
import { loadDeck, saveDeck } from "@/lib/api/decks-client";
import { useAutosave, type SaveStatus } from "@/lib/editor/use-autosave";
import { DeckCanvas, type CanvasHandle } from "@/components/editor/DeckCanvas";
import { Filmstrip } from "@/components/editor/Filmstrip";
import { LayersPanel } from "@/components/editor/LayersPanel";
import { Timeline } from "@/components/editor/Timeline";
import { Inspector } from "@/components/editor/Inspector";
import { DeckSettings } from "@/components/editor/DeckSettings";
import { FlushSaveContext, PlayLink } from "@/components/editor/PlayLink";
import { ExportPanel } from "@/components/editor/ExportPanel";
import { McpPanel } from "@/components/editor/McpPanel";
import { LintPanel } from "@/components/editor/LintPanel";
import { useLint } from "@/lib/editor/use-lint";
import { DeckMediaContext, useDeckMediaState } from "@/lib/editor/use-deck-media";
import { releaseSoundtracksExcept, useSoundtrack } from "@/lib/audio/use-soundtrack";
import { DeckAssetsProvider } from "@/engine/asset-resolver-react";
import { lintCounts } from "@/lib/editor/lint";
import { primaryPath } from "@/lib/editor/selection";
import { useExternalChangePoll } from "@/lib/editor/use-external-change-poll";
import { CanvasPlaceholderCard, EmptyBeatHint } from "@/components/editor/EmptyStates";
import { canvasPlaceholder, isBeatEmpty } from "@/lib/editor/empty-state";

const STATUS_LABEL: Record<SaveStatus, string> = { idle: "", saving: "Saving…", saved: "Saved", error: "Save failed" };

export default function Editor() {
  const doc = useEditor((s) => s.doc);
  const beats = useEditor((s) => s.beats);
  const selected = useEditor((s) => s.selected);
  const revision = useEditor((s) => s.revision);
  const load = useEditor((s) => s.load);
  const undo = useEditor((s) => s.undo);
  const redo = useEditor((s) => s.redo);
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const deleteObject = useEditor((s) => s.deleteObject);
  const exitGroup = useEditor((s) => s.exitGroup);
  const selectedObjectPaths = useEditor((s) => s.selectedObjectPaths);
  const selectedObjectPath = primaryPath(selectedObjectPaths);
  const canvasRef = useRef<CanvasHandle>(null);
  const [time, setTime] = useState({ t: 0, duration: 0 });
  type Panel = "inspector" | "settings" | "export" | "mcp" | "lint";
  const [panel, setPanel] = useState<Panel>("inspector");
  const togglePanel = (p: Panel) => setPanel((cur) => (cur === p ? "inspector" : p));
  const [loadError, setLoadError] = useState(false);
  const [status, setStatus] = useState<SaveStatus>("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [deckId, setDeckId] = useState<string | null>(null);
  const deckMedia = useDeckMediaState(deckId);
  const soundtrackMedia = doc?.meta.soundtrack?.media;
  const sound = useSoundtrack(deckId, soundtrackMedia);
  const lintCtx = useMemo(() => ({
    mediaIds: deckMedia.media?.map((m) => m.id),
    media: deckMedia.media ?? undefined,
    soundtrackSec: sound.status === "ready" ? sound.track.duration : undefined,
  }), [deckMedia.media, sound]);
  const issues = useLint(lintCtx);
  const counts = lintCounts(issues);
  // Replacing or removing the soundtrack frees the old decode (up to ~90 MB each).
  useEffect(() => { if (deckId) releaseSoundtracksExcept(deckId, soundtrackMedia); }, [deckId, soundtrackMedia]);
  const loadDeckById = useCallback((id: string) => {
    setLoadError(false);
    loadDeck(id).then(load).catch((e) => { console.error("failed to load deck", e); setLoadError(true); });
  }, [load]);

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("deck") ?? "demo";
    setDeckId(id);
    loadDeckById(id);
  }, [loadDeckById]);

  const externalChange = useExternalChangePoll(deckId);
  const onStatus = useCallback((s: SaveStatus, error?: string) => {
    setStatus(s);
    setSaveError(s === "error" ? (error ?? "unknown error") : null);
    if (s === "saved") externalChange.resync();
  }, [externalChange]);
  const { markSaved, flush } = useAutosave(doc, revision, onStatus);

  const retrySave = useCallback(() => {
    if (!doc) return;
    // Capture the revision this retry is for at click time. A newer autosave (or another
    // retry) can be in flight by the time this one settles, and it can resolve after that
    // newer attempt — checking the store's *current* revision against the one captured here
    // stops a stale response from calling onStatus("saved") over a genuinely-still-failing
    // (or still-in-progress) latest edit.
    const rev = revision;
    onStatus("saving");
    saveDeck(doc)
      .then(() => {
        if (useEditor.getState().revision !== rev) return;
        markSaved(rev);
        onStatus("saved");
      })
      .catch((e) => {
        if (useEditor.getState().revision !== rev) return;
        onStatus("error", e instanceof Error ? e.message : String(e));
      });
  }, [doc, revision, onStatus, markSaved]);

  const selectedFlat = beats[selected] ?? null;
  const sceneId = selectedFlat?.sceneId ?? null;
  const placeholder = canvasPlaceholder({ loadError, doc, selectedFlat });
  const beatEmpty = doc && selectedFlat ? isBeatEmpty(doc, selectedFlat) : false;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return; // let native text undo win
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redo(); else undo();
      }
      if ((e.key === "Delete" || e.key === "Backspace") && selectedObjectPath && sceneId) {
        e.preventDefault();
        deleteObject(sceneId, selectedObjectPath);
      }
      if (e.key === "Escape" && (selectedObjectPaths.length > 0)) {
        exitGroup();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo, selectedObjectPath, sceneId, deleteObject, exitGroup, selectedObjectPaths]);

  const onTime = useCallback((t: number, duration: number) => setTime({ t, duration }), []);
  const onReloadExternal = useCallback(() => {
    if (!deckId) return;
    loadDeck(deckId).then(load).then(() => externalChange.resync());
  }, [deckId, load, externalChange]);
  return (
    <FlushSaveContext.Provider value={flush}>
    <DeckMediaContext.Provider value={deckMedia}>
    <div className="ed">
      {externalChange.changed && (
        <div className="ed__pill ed__pill--ghost" data-testid="external-change-banner" style={{ position: "absolute", top: 8, left: "50%", transform: "translateX(-50%)", zIndex: 10 }}>
          Deck changed externally.{" "}
          <button data-testid="external-change-reload" onClick={onReloadExternal}>Reload</button>{" "}
          <button data-testid="external-change-dismiss" onClick={externalChange.dismiss}>Dismiss</button>
        </div>
      )}
      <div className="ed__bar">
        <span className="ed__brand">Morgana</span>
        <span style={{ color: "var(--ed-fg-muted)" }}>{doc?.meta.title ?? "no deck"}</span>
        <button className="ed__pill ed__pill--ghost" data-testid="undo" disabled={!canUndo} onClick={() => undo()}>↶ Undo</button>
        <button className="ed__pill ed__pill--ghost" data-testid="redo" disabled={!canRedo} onClick={() => redo()}>↷ Redo</button>
        <button className="ed__pill ed__pill--ghost" data-testid="deck-settings-toggle" onClick={() => togglePanel("settings")}>Deck settings</button>
        <button className="ed__pill ed__pill--ghost" data-testid="export-toggle" onClick={() => togglePanel("export")}>Export</button>
        <button className="ed__pill ed__pill--ghost" data-testid="mcp-toggle" onClick={() => togglePanel("mcp")}>Connect Claude</button>
        <button className="ed__pill ed__pill--ghost" data-testid="lint-toggle" onClick={() => togglePanel("lint")}>
          Issues
          {counts.errors + counts.warnings > 0 && (
            <span className="ed__lint-badge" data-testid="lint-count" data-errors={counts.errors}>
              {counts.errors > 0 ? `${counts.errors}!` : counts.warnings}
            </span>
          )}
        </button>
        {doc && <PlayLink testId="play-deck" href={`/play?deck=${doc.meta.id}`}>▶ Play deck</PlayLink>}
        <span style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 8 }}>
          {saveError && (
            <span data-testid="save-error" title={saveError} style={{ color: "var(--ed-fg-muted)", fontFamily: "var(--ed-mono)", fontSize: 12, maxWidth: 320, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {saveError}
            </span>
          )}
          {saveError && (
            <button className="ed__pill ed__pill--ghost" data-testid="save-retry" onClick={retrySave}>Retry</button>
          )}
          <span data-testid="save-status" style={{ color: "var(--ed-fg-muted)", fontFamily: "var(--ed-mono)", fontSize: 12 }}>{STATUS_LABEL[status]}</span>
        </span>
      </div>
      <div className="ed__leftdock">
        <div className="ed__leftdock-film"><Filmstrip /></div>
        <div className="ed__leftdock-layers"><LayersPanel /></div>
      </div>
      <div className="ed__canvas" style={{ position: "relative" }}>
        <DeckAssetsProvider deckId={deckId}>
          {placeholder
            ? <CanvasPlaceholderCard kind={placeholder} deckId={deckId} onRetry={() => deckId && loadDeckById(deckId)} />
            : <><DeckCanvas ref={canvasRef} flat={selectedFlat} onTime={onTime} />{beatEmpty && <EmptyBeatHint />}</>}
        </DeckAssetsProvider>
      </div>
      <DeckAssetsProvider deckId={deckId}><Timeline canvasRef={canvasRef} time={time} /></DeckAssetsProvider>
      {panel === "settings" ? <DeckSettings /> : panel === "export" ? <ExportPanel /> : panel === "mcp" ? <McpPanel /> : panel === "lint" ? <LintPanel issues={issues} /> : <DeckAssetsProvider deckId={deckId}><Inspector /></DeckAssetsProvider>}
    </div>
    </DeckMediaContext.Provider>
    </FlushSaveContext.Provider>
  );
}
