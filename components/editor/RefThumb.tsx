"use client";
import { useState, type CSSProperties } from "react";
import { useAssetResolver } from "@/engine/asset-resolver-react";
import { isMediaRef, isVideoRef } from "@/engine/deck/media-ref";
import type { StoryAsset } from "@/engine/deck/story-assets";

/** Thumbnail for a deck asset reference: an uploaded `media:<id>`, a built-in story key, or a
 *  literal path (used as-is, exactly as CinematicSlide uses a tile `src`). Uploaded and built-in
 *  refs resolve through the deck asset resolver — the one base-path seam. A load failure shows
 *  an empty placeholder of the same class. */
export function RefThumb({ refKey, className, style }: { refKey: string; className?: string; style?: CSSProperties }) {
  const resolve = useAssetResolver();
  const [broken, setBroken] = useState(false);
  const url = isMediaRef(refKey) ? resolve.media(refKey) : refKey.includes("/") ? refKey : resolve.story(refKey as StoryAsset);
  if (!url || broken) return <span aria-hidden className={className} style={style} data-thumb="empty" />;
  if (isVideoRef(refKey)) {
    return <video className={className} style={style} src={`${url}#t=0.001`} preload="metadata" muted playsInline onError={() => setBroken(true)} />;
  }
  return <img className={className} style={style} src={url} alt="" loading="lazy" draggable={false} onError={() => setBroken(true)} />;
}
