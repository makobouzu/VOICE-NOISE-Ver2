import * as THREE from "three";
import { MapControls } from "three/addons/controls/MapControls.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { CITY_SOURCE, OSM_FILL, OSM_FILL_URL, inJapan, type Mode } from "@/lib/config";
import { distanceM, getOrigin, setOrigin, toLatLng, toLocal } from "@/lib/geo";
import type { PathPoint, Recording } from "@/lib/recordings";
import {
  FILL_MASK,
  combineWithFill,
  createBuildingMaterial,
  createGround,
  createProceduralCity,
  createTilesCity,
  type CityHandle,
} from "./city";
import { GroundMap } from "./groundmap";
import { SignalShader } from "./post";
import { buildRecVisual, disposeVisual, lineMaterials, type RecVisual } from "./recordings";
import { COLORS, U } from "./theme";

export type Filter = "all" | Mode;

/** recordings farther than this from the current origin are not drawn */
const DRAW_RADIUS_M = 20_000;

export interface SceneStats {
  fps: number;
  city: string;
  attribution: string;
  heading: number;
  target: { x: number; z: number };
  dist: number;
}

export class CityScene {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: MapControls;
  private composer: EffectComposer;
  private signal: ShaderPass;
  private timer = new THREE.Timer();
  private raf = 0;
  private disposed = false;

  private buildingMat = createBuildingMaterial();
  private fillMat = createBuildingMaterial({ fill: true });
  // top-down map of where PLATEAU buildings stand, so the OSM fill can stay out of their way
  private maskRT: THREE.WebGLRenderTarget | null = null;
  private maskCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 6000);
  private maskFrame = 0;
  private glitchEnv = 0;
  private ambient = 0;
  private maskAnchor: THREE.Vector2 | null = null;
  // long moves: free the old place's tiles, then make sure buildings really appear at the new one
  private moveAt = 0;
  private freed = true;
  private recover = 0;
  private lastCheck = 0;
  private watching = false; // only right after a long move (or a reload) — empty places stay quiet otherwise
  private markMove(free = true) {
    this.moveAt = performance.now();
    this.freed = !free;
    this.recover = 0;
    this.watching = true;
  }
  private watchCity() {
    const c = this.city;
    if (!c || c.kind !== "tiles" || !c.visibleCount) return;
    const now = performance.now();
    if (!this.freed && now - this.moveAt > 400) {
      this.freed = true; // one update has marked what the new view uses → everything else can go
      c.freeUnused?.();
    }
    if (!this.watching || now - this.lastCheck < 1000) return;
    this.lastCheck = now;
    if (c.visibleCount() > 0) {
      this.watching = false; // buildings are there: nothing to watch until the next move
      return;
    }
    const since = now - this.moveAt;
    // still downloading is not stuck: act only when the loader has nothing left to do
    if (!c.idle()) return;
    if (this.recover === 0 && since > 7000) {
      this.recover = 1;
      console.warn("[city] no buildings 7 s after the move — freeing the cache and retrying");
      c.freeUnused?.();
      c.settle?.();
    } else if (this.recover === 1 && since > 15000) {
      this.recover = 2;
      console.warn("[city] still no buildings — reloading the city here");
      const o = getOrigin();
      this.loadCity({ lat: o.lat, lng: o.lng, alt: null });
      this.recover = 2;
      this.moveAt = now;
    } else if (this.recover === 2 && since > 30000) {
      this.watching = false; // nothing here even after a reload: probably no building data at this spot
    }
  }
  private city: CityHandle | null = null;
  private recGroup = new THREE.Group();
  private visuals = new Map<string, RecVisual>();
  private live: RecVisual | null = null;
  private playhead: THREE.Mesh;
  private you: THREE.Group;
  private groundMap: GroundMap;
  private lastList: Recording[] = [];

  private modeTarget = 0;
  private filter: Filter = "all";
  private selectedId: string | null = null;
  private routeShown = false;
  private follow: THREE.Vector3 | null = null;
  private level = 0;
  private levelKind: Mode = "voice";
  private fps = 60;

  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private downAt = { x: 0, y: 0, t: 0 };
  onPick?: (id: string | null) => void;

  constructor(private container: HTMLElement) {
    const w = container.clientWidth;
    const h = container.clientHeight;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    // `?demo=1&hires` renders at full device pixel ratio (for promo screenshots)
    const hires = new URLSearchParams(location.search).has("hires");
    this.renderer.setPixelRatio(hires ? window.devicePixelRatio : Math.min(window.devicePixelRatio, 1.5));
    this.renderer.setSize(w, h);
    container.appendChild(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(42, w / h, 1, 12000);
    this.camera.position.set(-520, 460, -780);

    this.controls = new MapControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.07;
    this.controls.maxPolarAngle = THREE.MathUtils.degToRad(82);
    this.controls.minDistance = 40;
    // you cannot pull back into pure fog: the city is meant to be seen up close
    this.controls.maxDistance = window.innerWidth < 760 ? 1500 : 1900;
    this.controls.autoRotate = true;
    this.controls.autoRotateSpeed = 0.25;
    this.controls.target.set(0, 0, 0);
    this.controls.addEventListener("change", () => this.poke());
    this.controls.addEventListener("start", () => {
      this.controls.autoRotate = false;
      this.follow = null;
      this.flyDir = null;
      this.setFollowUser(false); // panning by hand pauses "follow me"
    });

    U.uFogColor.value.copy(COLORS.voiceBg);
    this.scene.background = COLORS.voiceBg.clone();

    this.scene.add(createGround());
    this.groundMap = new GroundMap(this.buildingMat);
    this.scene.add(this.groundMap.object);
    this.scene.add(this.recGroup);

    this.playhead = new THREE.Mesh(
      new THREE.CylinderGeometry(1.6, 1.6, 70, 8).translate(0, 35, 0),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthTest: false }),
    );
    this.playhead.visible = false;
    this.playhead.renderOrder = 11;
    this.scene.add(this.playhead);

    this.you = createYouMarker();
    this.you.visible = false;
    this.scene.add(this.you);

    // the city is loaded where the user is (setOrigin), or on the default area via ensureCity()
    // when there is no location — never streamed for a place nobody is looking at

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.signal = new ShaderPass(SignalShader);
    this.composer.addPass(this.signal);
    this.composer.addPass(new OutputPass());
    this.resize();

    window.addEventListener("resize", this.resize);
    document.addEventListener("visibilitychange", this.onVisibility);
    const el = this.renderer.domElement;
    el.addEventListener("pointerdown", this.onDown);
    el.addEventListener("pointerup", this.onUp);
    el.addEventListener("pointermove", this.onMove);

    this.loop();
  }

  /* -------------------------------------------------------------- city */
  private cityRetry = 0;
  private loadCity(origin: { lat: number; lng: number; alt?: number | null }, attempt = 0) {
    this.markMove(false);
    window.clearTimeout(this.cityRetry);
    if (this.city) {
      this.scene.remove(this.city.object);
      this.city.dispose();
      this.city = null;
    }
    const fallback = (reason: string) => {
      if (this.city?.kind === "procedural") return;
      if (this.city) {
        this.scene.remove(this.city.object);
        this.city.dispose();
      }
      console.warn(`[city] using synthetic city: ${reason}`);
      this.city = createProceduralCity(this.buildingMat, reason);
      this.scene.add(this.city.object);
    };
    const loadTiles = (worldAsset: boolean): CityHandle | null =>
      createTilesCity(
        origin,
        this.renderer,
        this.camera,
        this.buildingMat,
        (err) => {
          // a failed start is often temporary (a dropped connection while the access token was
          // issued or used): start over with a fresh token, twice, before giving up on PLATEAU
          if (!worldAsset && attempt < 2 && this.city?.kind === "tiles") {
            const wait = 3000 * (attempt + 1);
            console.warn(`[city] buildings failed to start, retrying in ${wait / 1000}s (${attempt + 1}/2)`, err);
            this.cityRetry = window.setTimeout(() => {
              if (this.disposed) return;
              const o = getOrigin();
              this.loadCity({ lat: o.lat, lng: o.lng, alt: null }, attempt + 1);
            }, wait);
            return;
          }
          if (this.city && this.city.kind === "tiles" && !worldAsset && CITY_SOURCE === "cesium") {
            // Japan 3D Buildings unavailable → try Cesium OSM Buildings (worldwide) before giving up
            console.warn("[city] Japan 3D Buildings failed, trying OSM Buildings", err);
            this.scene.remove(this.city.object);
            this.city.dispose();
            this.city = loadTiles(true);
            if (this.city) this.scene.add(this.city.object);
            else fallback("NO CITY SOURCE");
            return;
          }
          console.warn("[city] tileset failed", err);
          fallback(String(err).includes("401") ? "CESIUM 401 — CHECK TOKEN SETTINGS" : "CITY DATA FAILED TO LOAD");
        },
        { worldAsset },
      );
    try {
      this.city = loadTiles(false);
      // inside Japan: fill the places without PLATEAU data with Cesium OSM Buildings
      if (this.city && this.city.kind === "tiles" && (CITY_SOURCE === "cesium" || OSM_FILL_URL) && OSM_FILL && inJapan(origin.lat, origin.lng)) {
        let combined: CityHandle | null = null;
        let tries = 0;
        const makeFill = (): CityHandle | null =>
          createTilesCity(
            origin,
            this.renderer,
            this.camera,
            this.fillMat,
            (err) => {
              combined?.failFill?.();
              // a failed first request (e.g. a 401 while the access token is issued) often works a moment later
              if (++tries <= 2) {
                console.warn(`[city] OSM fill failed, retrying (${tries}/2)`, err);
                window.setTimeout(() => {
                  if (this.disposed || this.city !== combined) return;
                  const next = makeFill();
                  if (next) {
                    const o = getOrigin();
                    next.recenter?.(o.lat, o.lng, null);
                    combined?.swapFill?.(next);
                  }
                }, 4000 * tries);
              } else console.warn("[city] OSM fill failed — PLATEAU only", err);
            },
            { worldAsset: true, fill: true, url: OSM_FILL_URL || undefined },
          );
        combined = combineWithFill(this.city, makeFill());
        this.city = combined;
      }
    } catch (e) {
      console.warn(e);
      this.city = null;
    }
    if (this.city) {
      this.scene.add(this.city.object);
      this.applyDetail();
      console.info(`[city] loading ${this.city.label}`);
    } else {
      fallback(
        CITY_SOURCE === "procedural"
          ? "CITY_SOURCE=procedural"
          : "NO CESIUM TOKEN (.env.local: NEXT_PUBLIC_CESIUM_ION_TOKEN)",
      );
    }
  }

  /* --------------------------------------------------------- public API */

  /** Re-centre the whole world on a new lat/lng (user's GPS, or a far-away recording). */
  /**
   * Re-centre the local frame on lat/lng.
   *  "jump"  : the camera moves there (GPS at start-up, a far-away recording)
   *  "shift" : the view stays exactly where it is — used while travelling / panning far,
   *            so the scene keeps precision and the ground stays flat (no Earth curvature drift)
   * 3D Tiles are re-anchored in place (no reload); streets reload around the view.
   */
  setOrigin(lat: number, lng: number, alt?: number | null, how: "jump" | "shift" = "jump") {
    const o = getOrigin();
    if (distanceM(o, { lat, lng }) < 30 && this.city) return;
    const p = toLocal(lat, lng); // new origin in the OLD frame
    setOrigin(lat, lng);
    this.groundMap.reset();
    this.maskAnchor = null; // local coordinates changed: the coverage map starts over
    this.markMove();
    if (this.city?.recenter) this.city.recenter(lat, lng, alt);
    else this.loadCity({ lat, lng, alt });
    // rebuild every recording (and the live route) in the new local frame
    for (const v of this.visuals.values()) {
      this.recGroup.remove(v.group);
      disposeVisual(v);
    }
    this.visuals.clear();
    this.setRecordings(this.lastList);
    if (this.selectedId) this.setSelected(this.selectedId, false);
    if (this.lastLive) this.setLive(this.lastLive.path, this.lastLive.mode, [], false);
    if (this.you.visible) this.you.position.sub(new THREE.Vector3(p.x, 0, p.z));
    if (how === "shift") {
      const d = new THREE.Vector3(p.x, 0, p.z);
      this.camera.position.sub(d);
      this.controls.target.sub(d);
      this.follow?.sub(d);
      this.controls.update();
    } else {
      const off = this.camera.position.clone().sub(this.controls.target);
      this.controls.target.set(0, 0, 0);
      this.camera.position.copy(off.setLength(Math.min(off.length(), 700)));
      this.follow = null;
    }
  }

  /** user's live GPS position ("you are here") */
  setUser(fix: { lat: number; lng: number; acc: number; time?: number; speed?: number | null } | null) {
    if (!fix) {
      this.you.visible = false;
      return;
    }
    this.trackSpeed(fix);
    const p = toLocal(fix.lat, fix.lng);
    this.you.position.set(p.x, 0, p.z);
    this.you.userData.acc = fix.acc;
    this.you.visible = true;
  }

  /** load the city where the frame is now, if nothing has been loaded yet (no location) */
  ensureCity() {
    if (!this.city) this.loadCity(getOrigin());
  }

  /* ------------------------------------------------- battery saver */
  // Saver on: 30 fps at most, resolution ×1, coarser buildings, closer fog.
  // Always: when nothing moves on screen for a few seconds, draw fewer frames (24, or 15 with saver).
  private lowPower = false;
  private lastActive = performance.now();
  private lastDraw = 0;
  private targetFps = 60;
  private lastCam = new THREE.Vector3();
  setLowPower(on: boolean) {
    if (this.lowPower === on) return;
    this.lowPower = on;
    this.basePR = on ? 1 : Math.min(window.devicePixelRatio, 1.5);
    if (this.renderer.getPixelRatio() > this.basePR) this.setPixelRatio(this.basePR);
    this.applyDetail();
    this.poke();
  }
  get batterySaver() {
    return this.lowPower;
  }
  /** something happened that should be drawn smoothly (input, audio, a fly) */
  poke() {
    this.lastActive = performance.now();
  }
  private applyDetail() {
    this.city?.setDetail?.((this.travel ? 2.5 : 1) * (this.lowPower ? 1.6 : 1));
  }

  /* ------------------------------------------------- travel mode (train, car …) */
  // Moving faster than ~50 km/h: pull the camera back and load coarser buildings, so the city
  // keeps up instead of streaming detail that is gone a few seconds later.
  private travel = false;
  private speedAvg = 0;
  private lastFix: { lat: number; lng: number; time: number } | null = null;
  private slowSince = 0;
  private fastCount = 0;
  onTravelChange?: (on: boolean) => void;
  private trackSpeed(f: { lat: number; lng: number; acc: number; time?: number; speed?: number | null }) {
    const now = f.time ?? Date.now();
    let v: number | null = f.speed != null && Number.isFinite(f.speed) && f.speed >= 0 ? f.speed : null;
    if (v === null && this.lastFix) {
      const dt = (now - this.lastFix.time) / 1000;
      if (dt >= 0.8 && dt < 30 && f.acc < 100) v = distanceM(this.lastFix, f) / dt;
    }
    this.lastFix = { lat: f.lat, lng: f.lng, time: now };
    if (v === null) return;
    this.speedAvg += (v - this.speedAvg) * 0.35;
    const FAST = 13.9; // 50 km/h
    if (!this.travel) {
      this.fastCount = this.speedAvg > FAST ? this.fastCount + 1 : 0;
      if (this.fastCount >= 3) this.setTravel(true);
    } else if (this.speedAvg < 8) {
      this.slowSince ||= performance.now();
      if (performance.now() - this.slowSince > 15000) this.setTravel(false);
    } else this.slowSince = 0;
  }
  private setTravel(on: boolean) {
    if (this.travel === on) return;
    this.travel = on;
    this.slowSince = 0;
    this.fastCount = 0;
    this.applyDetail();
    if (this.followUser) {
      const phone = window.innerWidth < 760;
      // higher and further back while travelling; back to the usual view after
      const el = THREE.MathUtils.degToRad(on ? 52 : 38);
      const d = this.camera.position.clone().sub(this.controls.target);
      const az = Math.atan2(d.x, d.z);
      this.flyDir = new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));
      this.flyDist = on ? (phone ? 760 : 980) : phone ? 360 : 460;
    }
    console.info(`[travel] ${on ? "on" : "off"} (${(this.speedAvg * 3.6).toFixed(0)} km/h)`);
    this.onTravelChange?.(on);
  }

  /** move the camera to the user marker */
  flyToUser(dist = window.innerWidth < 760 ? 360 : 460) {
    if (!this.you.visible) return false;
    this.flyTo(this.you.position.x, this.you.position.z, dist);
    return true;
  }

  setMode(mode: Mode) {
    this.modeTarget = mode === "noise" ? 1 : 0;
    this.groundMap.setMode(mode);
  }

  setFilter(f: Filter) {
    this.filter = f;
    this.applyVisibility();
  }

  setRecordings(list: Recording[]) {
    this.lastList = list;
    const o = getOrigin();
    const near = list.filter((r) => distanceM(o, r.path[0]) < DRAW_RADIUS_M);
    const keep = new Set(near.map((r) => r.id));
    for (const [id, v] of this.visuals) {
      if (!keep.has(id)) {
        this.recGroup.remove(v.group);
        disposeVisual(v);
        this.visuals.delete(id);
      }
    }
    for (const r of near) {
      if (this.visuals.has(r.id)) continue;
      const v = buildRecVisual(r);
      v.rec = r;
      v.pin.userData.recId = r.id;
      this.visuals.set(r.id, v);
      this.recGroup.add(v.group);
    }
    this.applyVisibility();
  }

  setSelected(id: string | null, fly = true) {
    if (id !== this.selectedId) this.routeShown = false;
    this.selectedId = id;
    this.applyVisibility();
    if (id) {
      const v = this.visuals.get(id);
      if (v && fly) this.flyTo(v.local[0].x, v.local[0].z, window.innerWidth < 760 ? 300 : 380);
    } else {
      this.playhead.visible = false;
    }
  }

  /** reveal the selected recording's route (called when playback starts) and frame it */
  showRoute(on: boolean) {
    const was = this.routeShown;
    this.routeShown = on;
    this.applyVisibility();
    const v = this.selectedId ? this.visuals.get(this.selectedId) : null;
    if (on && !was && v) {
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const p of v.local) {
        minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
        minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
      }
      const extent = Math.max(maxX - minX, maxZ - minZ);
      const k = window.innerWidth < 760 ? 1.45 : 1.4;
      this.flyTo((minX + maxX) / 2, (minZ + maxZ) / 2, Math.max(window.innerWidth < 760 ? 260 : 300, extent * k));
    }
  }

  /** 0..1 playback progress for the selected recording (-1 = none) */
  setPlayProgress(frac: number) {
    const v = this.selectedId ? this.visuals.get(this.selectedId) : null;
    if (!v) return;
    v.setProgress(frac);
    if (frac < 0) {
      this.playhead.visible = false;
      return;
    }
    const pts = v.local;
    let i = 1;
    while (i < pts.length - 1 && pts[i].tf < frac) i++;
    const a = pts[i - 1];
    const b = pts[i];
    const k = b.tf > a.tf ? (frac - a.tf) / (b.tf - a.tf) : 0;
    this.playhead.position.set(a.x + (b.x - a.x) * k, 0, a.z + (b.z - a.z) * k);
    (this.playhead.material as THREE.MeshBasicMaterial).color.set(v.rec?.mode === "noise" ? COLORS.noiseAccent : COLORS.voiceAccent);
    this.playhead.visible = true;
  }

  /** live recording path (null to clear) */
  private lastLive: { path: PathPoint[]; mode: Mode } | null = null;

  setLive(path: PathPoint[] | null, mode: Mode, levels: number[], follow = true) {
    this.lastLive = path && path.length ? { path, mode } : null;
    if (this.live) {
      this.recGroup.remove(this.live.group);
      disposeVisual(this.live);
      this.live = null;
    }
    if (!path || path.length === 0) return;
    void levels;
    this.live = buildRecVisual({ mode, path }, true);
    this.recGroup.add(this.live.group);
    if (!follow || this.followUser) return; // when following the user, the user marker leads
    const last = toLocal(path[path.length - 1].lat, path[path.length - 1].lng);
    this.follow = new THREE.Vector3(last.x, 0, last.z);
  }

  /* ------------------------------------------------------------ follow me */
  private followUser = false;
  /** notified when follow mode turns on/off (e.g. the user pans away) */
  onFollowChange?: (on: boolean) => void;

  /** keep the camera centred on the user's live position (travel mode) */
  setFollowUser(on: boolean) {
    if (this.followUser === on) return;
    this.followUser = on;
    if (on) this.controls.autoRotate = false;
    if (on && this.travel) {
      this.travel = false; // re-apply the travel view now that the camera follows again
      this.setTravel(true);
    }
    this.onFollowChange?.(on);
  }

  /** audio level 0..1 → visuals (ripple in VOICE, glitch in NOISE) */
  setLevel(level: number, kind: Mode) {
    this.level = level;
    this.levelKind = kind;
  }

  flyTo(x: number, z: number, dist = 500) {
    this.controls.autoRotate = false;
    const tg = this.controls.target;
    if (Math.hypot(x - tg.x, z - tg.z) > 1200) {
      this.markMove();
      // far away: cut straight there, so the tiles of the streets in between are never requested
      // and the destination gets the whole download queue
      const d = new THREE.Vector3(x - tg.x, 0, z - tg.z);
      tg.add(d);
      this.camera.position.add(d);
      this.controls.update();
    }
    this.follow = new THREE.Vector3(x, 0, z);
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    this.flyDist = dist;
    this.flyDir = dir;
    this.city?.settle?.(); // re-level the ground at the destination as soon as its tiles arrive
  }
  private flyDist = 0;
  private flyDir: THREE.Vector3 | null = null;

  /** place the camera explicitly (used by the screenshot script) */
  setView(x: number, z: number, dist: number, azimuthDeg: number, elevationDeg: number) {
    this.controls.autoRotate = false;
    this.setFollowUser(false);
    this.follow = null;
    this.flyDir = null;
    const az = THREE.MathUtils.degToRad(azimuthDeg);
    const el = THREE.MathUtils.degToRad(elevationDeg);
    this.controls.target.set(x, 0, z);
    this.camera.position.set(
      x + Math.sin(az) * Math.cos(el) * dist,
      Math.sin(el) * dist,
      z + Math.cos(az) * Math.cos(el) * dist,
    );
    this.controls.update();
  }

  /** centre / size of a recording's route (for the screenshot script) */
  routeBounds(id: string) {
    const v = this.visuals.get(id);
    if (!v) return null;
    const xs = v.local.map((p) => p.x);
    const zs = v.local.map((p) => p.z);
    const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
    return { x: (x0 + x1) / 2, z: (z0 + z1) / 2, size: Math.max(x1 - x0, z1 - z0) };
  }

  /** local position of a recording's start (for the screenshot script) */
  recStart(id: string) {
    const v = this.visuals.get(id);
    return v ? { x: v.local[0].x, z: v.local[0].z } : null;
  }

  /** combined loading state of buildings + streets for the current view */
  readiness(): { progress: number; idle: boolean } {
    const c = this.city;
    const cityP = c ? c.progress() : 0;
    const groundP = this.groundMap.progress();
    return {
      progress: Math.min(1, cityP * 0.8 + groundP * 0.2),
      idle: !!c && c.idle() && this.groundMap.idle(),
    };
  }

  /** hold / resume the idle camera orbit (paused while the city loads) */
  setAutoRotate(on: boolean) {
    this.controls.autoRotate = on;
  }

  /** place the camera on the user immediately (no fly animation) — used before entering */
  frameUser(dist = window.innerWidth < 760 ? 360 : 460) {
    if (!this.you.visible) return false;
    const d = this.camera.position.clone().sub(this.controls.target);
    const az = THREE.MathUtils.radToDeg(Math.atan2(d.x, d.z));
    this.setView(this.you.position.x, this.you.position.z, dist, az, 38);
    return true;
  }

  getTarget() {
    return { x: this.controls.target.x, z: this.controls.target.z };
  }

  getStats(): SceneStats {
    const d = this.camera.position.clone().sub(this.controls.target);
    return {
      fps: this.fps,
      city: this.city ? this.city.label : "LOADING",
      attribution: this.city?.attribution ?? "",
      heading: (THREE.MathUtils.radToDeg(Math.atan2(-d.x, -d.z)) + 360) % 360,
      target: this.getTarget(),
      dist: d.length(),
    };
  }

  /* ----------------------------------------------------------- internals */
  private applyVisibility() {
    for (const [id, v] of this.visuals) {
      const mode = v.rec?.mode;
      v.group.visible = this.filter === "all" || this.filter === mode;
      const sel = this.selectedId;
      v.setState(!sel ? "normal" : sel === id ? "selected" : "dim");
      v.setRouteVisible(sel === id && this.routeShown);
    }
  }

  private pick(clientX: number, clientY: number): string | null {
    const r = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const pins = [...this.visuals.values()].filter((v) => v.group.visible).map((v) => v.pin);
    const hit = this.raycaster.intersectObjects(pins, false)[0];
    return (hit?.object.userData.recId as string) ?? null;
  }

  private onDown = (e: PointerEvent) => {
    this.downAt = { x: e.clientX, y: e.clientY, t: performance.now() };
  };
  private onUp = (e: PointerEvent) => {
    const moved = Math.hypot(e.clientX - this.downAt.x, e.clientY - this.downAt.y);
    if (moved > 6 || performance.now() - this.downAt.t > 500) return;
    const id = this.pick(e.clientX, e.clientY);
    if (id || e.pointerType === "mouse") this.onPick?.(id);
  };
  private onMove = (e: PointerEvent) => {
    if (e.pointerType !== "mouse" || e.buttons) return;
    this.renderer.domElement.style.cursor = this.pick(e.clientX, e.clientY) ? "pointer" : "grab";
  };

  private resize = () => {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    this.camera.aspect = w / h;
    this.camera.fov = w < h ? 58 : 42; // portrait phones: wider view
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    lineMaterials.forEach((m) => m.resolution.set(w, h));
    const pr = this.renderer.getPixelRatio();
    (this.signal.uniforms.uRes.value as THREE.Vector2).set(w * pr, h * pr);
  };

  /* -------------------------------------------------------- efficiency */
  private lastCull = 0;
  /** hide recording routes/pins that are far outside the fog (checked twice a second) */
  private cullRecordings(t: number) {
    if (t - this.lastCull < 0.5) return;
    this.lastCull = t;
    const tg = this.controls.target;
    const lim = U.uFogFar.value * 1.2;
    for (const [id, v] of this.visuals) {
      const inFilter = this.filter === "all" || this.filter === v.rec?.mode;
      const s = v.local[0];
      const near = Math.hypot(s.x - tg.x, s.z - tg.z) < lim || id === this.selectedId;
      v.group.visible = inFilter && near;
    }
  }

  private fpsLow = 0;
  private fpsHigh = 0;
  private basePR = Math.min(window.devicePixelRatio, 1.5);
  /** lower the resolution when frames drop; restore it when there is headroom */
  private adaptQuality(dt: number) {
    if (new URLSearchParams(location.search).has("hires")) return;
    const pr = this.renderer.getPixelRatio();
    if (this.targetFps < 50) return; // throttled on purpose: frame rate says nothing about the load
    if (this.fps < 38) {
      this.fpsLow += dt;
      this.fpsHigh = 0;
    } else if (this.fps > 56) {
      this.fpsHigh += dt;
      this.fpsLow = 0;
    } else {
      this.fpsLow = this.fpsHigh = 0;
    }
    if (this.fpsLow > 2.5 && pr > 0.75) {
      this.setPixelRatio(Math.max(0.75, pr - 0.25));
      this.fpsLow = 0;
    } else if (this.fpsHigh > 6 && pr < this.basePR) {
      this.setPixelRatio(Math.min(this.basePR, pr + 0.25));
      this.fpsHigh = 0;
    }
  }
  private setPixelRatio(pr: number) {
    this.renderer.setPixelRatio(pr);
    this.resize();
  }

  /** pause drawing while the tab / app is in the background (battery) */
  private onVisibility = () => {
    if (document.hidden) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    } else if (!this.raf && !this.disposed) {
      this.timer.update();
      this.loop();
    }
  };

  private loop = () => {
    if (this.disposed) return;
    if (document.hidden) {
      this.raf = 0;
      return;
    }
    this.raf = requestAnimationFrame(this.loop);
    // frame budget: full speed while things move, fewer frames when the picture is still
    const nowMs = performance.now();
    const idle = nowMs - this.lastActive > 4000;
    this.targetFps = this.lowPower ? (idle ? 15 : 30) : idle ? 24 : 60;
    if (this.targetFps < 60 && nowMs - this.lastDraw < 1000 / this.targetFps - 2) return;
    this.lastDraw = nowMs;
    this.timer.update();
    const dt = Math.min(this.timer.getDelta(), 0.1);
    const t = this.timer.getElapsed();
    this.fps += (1 / Math.max(dt, 1e-3) - this.fps) * 0.05;

    // mode cross-fade
    const m = U.uMode.value + (this.modeTarget - U.uMode.value) * Math.min(1, dt * 3);
    U.uMode.value = m;
    U.uTime.value = t;
    U.uFogColor.value.copy(COLORS.voiceBg).lerp(COLORS.noiseBg, m);
    (this.scene.background as THREE.Color).copy(U.uFogColor.value);

    // audio-reactive
    const lv = Math.min(1, this.level);
    U.uLevel.value += (lv - U.uLevel.value) * Math.min(1, dt * 12);
    // anything moving keeps the full frame rate: sound, a mode change, the camera, loading tiles
    if (lv > 0.02 || this.glitchEnv > 0 || Math.abs(m - this.modeTarget) > 0.002 || (this.city && !this.city.idle())) this.poke();
    if (this.camera.position.distanceToSquared(this.lastCam) > 0.01) {
      this.poke();
      this.lastCam.copy(this.camera.position);
    }
    // NOISE: the ambient bed is now audible all the time, so the picture glitches on what STANDS OUT
    // from it (a car passing, a door, steps) — not on the steady hum of the place
    const noiseLv = this.levelKind === "noise" ? lv : 0;
    // the place's usual level: falls quickly, rises slowly (≈4 s), so events don't become the baseline
    this.ambient += (noiseLv - this.ambient) * Math.min(1, dt * (noiseLv < this.ambient ? 2 : 0.25));
    const event = Math.max(0, noiseLv - this.ambient * 1.15 - 0.03);
    const gate = THREE.MathUtils.smoothstep(event, 0.04, 0.45);
    this.glitchEnv += (gate - this.glitchEnv) * Math.min(1, dt * (gate > this.glitchEnv ? 18 : 3)); // snaps in, fades out
    if (this.glitchEnv < 0.002) this.glitchEnv = 0;
    this.signal.uniforms.uStatic.value = m * this.glitchEnv;
    this.signal.uniforms.uTear.value = m * Math.max(0, this.glitchEnv - 0.45) * 1.8;
    this.signal.uniforms.uRipple.value = this.levelKind === "voice" ? lv : 0;
    this.signal.uniforms.uTime.value = t;

    // follow me: the target glides to the user's position
    if (this.followUser && this.you.visible) {
      const y = this.you.position;
      if (!this.follow) this.follow = new THREE.Vector3();
      this.follow.set(y.x, 0, y.z);
    }

    // keep the local frame close to what is on screen (travel / long pans)
    const tg = this.controls.target;
    if (Math.hypot(tg.x, tg.z) > 4000) {
      const ll = toLatLng(tg.x, tg.z);
      this.setOrigin(ll.lat, ll.lng, null, "shift");
    }

    // fog: follows the zoom a little but is capped, so pulling back fades the city into haze
    // instead of drawing a huge area (keeps the GPU / network load small)
    const camDist = this.camera.position.distanceTo(this.controls.target);
    const phone = window.innerWidth < 760;
    // the fog closes in harder when zoomed out: less city to load and draw (camera.far follows it)
    // what you look at stays clear; behind it the city sinks into fog sooner the further you zoom out
    U.uFogNear.value = Math.min(phone ? 1000 : 1200, 150 + camDist * 0.55);
    U.uFogFar.value = Math.min(phone ? 2200 : 2600, camDist + Math.max(450, 1460 - camDist * 0.55)) * (this.lowPower ? 0.8 : 1);
    // nothing beyond the fog is drawn — and 3D Tiles only request what is inside the far plane
    this.camera.far = U.uFogFar.value * 1.05;
    this.camera.updateProjectionMatrix();

    // camera follow / fly
    if (this.follow) {
      const tgt = this.controls.target;
      const k = Math.min(1, dt * 2.5);
      const delta = this.follow.clone().sub(tgt).multiplyScalar(k);
      tgt.add(delta);
      this.camera.position.add(delta);
      if (this.flyDir && this.flyDist) {
        const want = tgt.clone().add(this.flyDir.clone().multiplyScalar(this.flyDist));
        this.camera.position.lerp(want, k * 0.6);
        if (this.camera.position.distanceTo(want) < 2) this.flyDist = 0;
      }
    }

    if (this.you.visible) {
      const ring = this.you.children[0];
      const k = (t * 0.6) % 1;
      ring.scale.setScalar(4 + k * 26);
      ((ring as THREE.Mesh).material as THREE.MeshBasicMaterial).opacity = 0.7 * (1 - k);
      const c = m > 0.5 ? 0xffffff : 0x0b0b0c;
      this.you.children.forEach((o) => {
        const mat = (o as THREE.Mesh).material as THREE.MeshBasicMaterial;
        if (mat.isMeshBasicMaterial) mat.color.setHex(c);
      });
    }

    this.controls.update();
    if (this.city) this.groundMap.update(this.controls.target, camDist, U.uFogFar.value);
    this.cullRecordings(t);
    this.adaptQuality(dt);
    this.city?.update(this.camera, this.controls.target);
    this.updateFillMask();
    this.watchCity();
    this.composer.render();
  };

  /** every few frames: draw the PLATEAU buildings from straight above into a small white-on-black map */
  private updateFillMask() {
    const src = this.city?.maskSource;
    if (!src) {
      FILL_MASK.uMaskOn.value = 0;
      return;
    }
    const phone = window.innerWidth < 760;
    const tg = this.controls.target;
    // reaches past the fog from anywhere within 600 m of the anchor (phone fog ≤2.4 km, desktop ≤3 km)
    const size = phone ? 6000 : 7200;
    // the map stays put in the world and keeps what it has seen; it moves (and starts over) only when
    // the view has gone a quarter of the way to its edge, or the local frame was shifted
    const reanchor = !this.maskAnchor || Math.hypot(tg.x - this.maskAnchor.x, tg.z - this.maskAnchor.y) > 600;
    if (!reanchor && this.maskFrame++ % 4 !== 0) return;
    if (!this.maskRT) {
      const n = 1024; // ~6-7 m a pixel
      this.maskRT = new THREE.WebGLRenderTarget(n, n, { depthBuffer: true, magFilter: THREE.NearestFilter, minFilter: THREE.NearestFilter });
      FILL_MASK.uMask.value = this.maskRT.texture;
    }
    if (reanchor) this.maskAnchor = new THREE.Vector2(tg.x, tg.z);
    const ax = this.maskAnchor!.x, az = this.maskAnchor!.y;
    const c = this.maskCam;
    c.left = -size / 2;
    c.right = size / 2;
    c.top = size / 2;
    c.bottom = -size / 2;
    c.position.set(ax, 3000, az);
    c.up.set(0, 0, -1);
    c.lookAt(ax, 0, az);
    c.updateProjectionMatrix();
    c.updateMatrixWorld();
    const r = this.renderer;
    const prevTarget = r.getRenderTarget();
    const prevClear = r.getClearColor(new THREE.Color());
    const prevAlpha = r.getClearAlpha();
    const prevAuto = r.autoClear;
    const pass = this.buildingMat.uniforms.uMaskPass;
    pass.value = 1;
    r.setRenderTarget(this.maskRT);
    if (reanchor) {
      r.setClearColor(0x000000, 1);
      r.clear(true, true, false);
    } else r.clear(false, true, false); // keep the colour (what was seen), fresh depth
    r.autoClear = false;
    r.render(src, c);
    r.autoClear = prevAuto;
    pass.value = 0;
    r.setRenderTarget(prevTarget);
    r.setClearColor(prevClear, prevAlpha);
    FILL_MASK.uMaskCenter.value.set(ax, az);
    FILL_MASK.uMaskSize.value = size;
    FILL_MASK.uMaskOn.value = 1;
  }

  dispose() {
    this.disposed = true;
    window.clearTimeout(this.cityRetry);
    this.maskRT?.dispose();
    cancelAnimationFrame(this.raf);
    window.removeEventListener("resize", this.resize);
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.controls.dispose();
    this.city?.dispose();
    for (const v of this.visuals.values()) disposeVisual(v);
    this.composer.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

function createYouMarker() {
  const g = new THREE.Group();
  const mk = (geo: THREE.BufferGeometry, opacity: number) => {
    const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ transparent: true, opacity, depthTest: false, side: THREE.DoubleSide }));
    m.renderOrder = 12;
    return m;
  };
  g.add(mk(new THREE.RingGeometry(0.9, 1, 48).rotateX(-Math.PI / 2), 0.7)); // pulse
  g.add(mk(new THREE.CircleGeometry(4, 32).rotateX(-Math.PI / 2).translate(0, 0.3, 0), 1)); // dot
  g.add(mk(new THREE.CylinderGeometry(0.5, 0.5, 60, 6).translate(0, 30, 0), 0.8)); // beam
  return g;
}
