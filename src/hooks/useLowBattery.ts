"use client";

import { useEffect, useRef } from "react";

type BatteryManager = { level: number; charging: boolean; addEventListener(t: string, f: () => void): void };

/** calls `onLow` once when the battery drops to 20 % or less while not charging (where the browser tells) */
export function useLowBattery(onLow: () => void, threshold = 0.2) {
  const cb = useRef(onLow);
  cb.current = onLow;
  useEffect(() => {
    const nav = navigator as Navigator & { getBattery?: () => Promise<BatteryManager> };
    if (!nav.getBattery) return;
    let done = false;
    void nav
      .getBattery()
      .then((b) => {
        const check = () => {
          if (done || b.charging || b.level > threshold) return;
          done = true;
          cb.current();
        };
        check();
        b.addEventListener("levelchange", check);
        b.addEventListener("chargingchange", check);
      })
      .catch(() => {});
  }, [threshold]);
}
