"use client";

import { useEffect, useMemo, useState } from "react";
import { demoRecordings } from "@/lib/demo";
import { distanceM } from "@/lib/geo";
import { subscribeArea, subscribeRecordings, type Recording } from "@/lib/recordings";

/** recordings that start within this distance of the view are kept live on the map */
export const AREA_RADIUS_M = 4000;
/** the area feed follows the view once it has moved this far (a fraction of the radius) */
export const AREA_RECENTER = 0.4;

/** should the area query move to `next`? (pure: tested) */
export function needsRecenter(prev: { lat: number; lng: number } | null, next: { lat: number; lng: number }) {
  return !prev || distanceM(prev, next) > AREA_RADIUS_M * AREA_RECENTER;
}

/**
 * Two live feeds, merged and newest first: the newest recordings anywhere (the archive list),
 * and every recording that starts around what is on screen (the map). The archive can grow to
 * any size without loading all of it.
 */
export function useRecordingsFeed(view: { lat: number; lng: number } | null, onError: (msg: string) => void): Recording[] {
  const [recent, setRecent] = useState<Recording[]>([]);
  const [nearby, setNearby] = useState<Recording[]>([]);
  const [center, setCenter] = useState<{ lat: number; lng: number } | null>(null);

  useEffect(() => subscribeRecordings(setRecent, (e) => onError(`ARCHIVE ERROR: ${e.message}`), 100), [onError]);
  useEffect(() => {
    if (!center) return;
    return subscribeArea(center, AREA_RADIUS_M, setNearby, (e) => console.warn("[archive] area query failed", e));
  }, [center]);
  const vLat = view?.lat, vLng = view?.lng;
  useEffect(() => {
    if (vLat === undefined || vLng === undefined) return;
    const c = { lat: vLat, lng: vLng };
    setCenter((prev) => (needsRecenter(prev, c) ? c : prev));
  }, [vLat, vLng]);

  return useMemo(() => {
    const demo = typeof location !== "undefined" && new URLSearchParams(location.search).has("demo") ? demoRecordings() : [];
    const all = new Map<string, Recording>();
    for (const r of [...recent, ...nearby, ...demo]) all.set(r.id, r);
    return [...all.values()].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }, [recent, nearby]);
}
