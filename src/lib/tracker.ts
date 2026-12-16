import { MAX_PATH_POINTS } from "./config";
import { distanceM, toLatLng } from "./geo";
import type { LocationService } from "./location";
import type { PathPoint } from "./recordings";

/**
 * Records the walked line while recording, fed by the shared LocationService.
 * Adds a point when moved ≥ 3m or every 5s; drops inaccurate fixes.
 * If there is no GPS at all, the recording is placed at the current map focus.
 */
export class PathTracker {
  points: PathPoint[] = [];
  private t0 = 0;
  private unsub: (() => void) | null = null;

  constructor(
    private loc: LocationService,
    private onUpdate: (pts: PathPoint[]) => void,
    private fallback: () => { x: number; z: number },
  ) {}

  start() {
    this.t0 = performance.now();
    this.points = [];
    if (this.loc.current) this.push(this.loc.current.lat, this.loc.current.lng, this.loc.current.acc);
    this.unsub = this.loc.subscribe((f) => this.push(f.lat, f.lng, f.acc));
  }

  get placedManually() {
    return this.loc.status !== "gps" && this.loc.status !== "simulated";
  }

  private push(lat: number, lng: number, acc?: number) {
    if (acc !== undefined && acc > 80 && this.points.length > 0) return;
    const t = performance.now() - this.t0;
    const last = this.points[this.points.length - 1];
    if (last && distanceM(last, { lat, lng }) < 3 && t - last.t < 5000) return;
    if (this.points.length >= MAX_PATH_POINTS) return;
    this.points.push({ lat, lng, t, acc });
    this.onUpdate(this.points);
  }

  stop(): PathPoint[] {
    this.unsub?.();
    this.unsub = null;
    if (this.points.length === 0) {
      const f = this.fallback();
      const ll = toLatLng(f.x, f.z);
      this.points.push({ lat: ll.lat, lng: ll.lng, t: 0 });
    }
    return this.points;
  }
}
