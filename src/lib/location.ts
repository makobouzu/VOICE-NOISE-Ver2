import { CENTER, SIMULATE_GPS } from "./config";
import { toLatLng, toLocal } from "./geo";

export interface Fix {
  lat: number;
  lng: number;
  /** horizontal accuracy (m) */
  acc: number;
  /** WGS84 ellipsoid height (m), if the device reports it */
  alt: number | null;
  time: number;
  /** ground speed (m/s) if the device reports it */
  speed?: number | null;
}

export type LocStatus = "idle" | "searching" | "gps" | "simulated" | "denied" | "unavailable";

/**
 * Continuous GPS from the moment the user enters the site.
 * Used for: centring the map on the user, the "you" marker, and the recorded route.
 */
export class LocationService {
  current: Fix | null = null;
  status: LocStatus = "idle";
  private watchId: number | null = null;
  private simTimer: number | null = null;
  private subs = new Set<(f: Fix) => void>();
  private statusSubs = new Set<(s: LocStatus) => void>();

  /** resolves with the first fix, or null after timeout / denial */
  start(timeoutMs = 12000): Promise<Fix | null> {
    if (SIMULATE_GPS) return Promise.resolve(this.startSimulated());
    if (!("geolocation" in navigator)) {
      this.setStatus("unavailable");
      return Promise.resolve(null);
    }
    this.setStatus("searching");
    return new Promise((resolve) => {
      let settled = false;
      const t = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve(this.current);
        }
      }, timeoutMs);
      this.watchId = navigator.geolocation.watchPosition(
        (pos) => {
          const f: Fix = {
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            acc: pos.coords.accuracy,
            alt: pos.coords.altitude,
            time: pos.timestamp,
            speed: pos.coords.speed,
          };
          // ignore wildly inaccurate fixes once we have a decent one
          if (this.current && f.acc > 150 && this.current.acc < 50) return;
          this.current = f;
          this.setStatus("gps");
          this.subs.forEach((cb) => cb(f));
          if (!settled) {
            settled = true;
            window.clearTimeout(t);
            resolve(f);
          }
        },
        (err) => {
          this.setStatus(err.code === err.PERMISSION_DENIED ? "denied" : "unavailable");
          if (!settled) {
            settled = true;
            window.clearTimeout(t);
            resolve(null);
          }
        },
        { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 },
      );
    });
  }

  /** dev: a random walk around CENTER, one step per second */
  private startSimulated(): Fix {
    this.setStatus("simulated");
    let { x, z } = toLocal(CENTER.lat, CENTER.lng);
    let heading = Math.random() * Math.PI * 2;
    const emit = () => {
      const ll = toLatLng(x, z);
      const f: Fix = { ...ll, acc: 5, alt: null, time: Date.now() };
      this.current = f;
      this.subs.forEach((cb) => cb(f));
      return f;
    };
    this.simTimer = window.setInterval(() => {
      heading += (Math.random() - 0.5) * 0.6;
      x += Math.cos(heading) * 1.4;
      z += Math.sin(heading) * 1.4;
      emit();
    }, 1000);
    return emit();
  }

  subscribe(cb: (f: Fix) => void) {
    this.subs.add(cb);
    return () => this.subs.delete(cb);
  }

  onStatus(cb: (s: LocStatus) => void) {
    this.statusSubs.add(cb);
    return () => this.statusSubs.delete(cb);
  }

  private setStatus(s: LocStatus) {
    this.status = s;
    this.statusSubs.forEach((cb) => cb(s));
  }

  stop() {
    if (this.watchId !== null) navigator.geolocation.clearWatch(this.watchId);
    if (this.simTimer !== null) window.clearInterval(this.simTimer);
    this.watchId = null;
    this.simTimer = null;
    this.subs.clear();
  }
}
