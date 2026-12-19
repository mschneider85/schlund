import * as THREE from 'three';
import { T, BUILDINGS, type ObjType, type BuildingDef } from './objects';

export const ROAD_HW = 4.5; // halbe Fahrbahnbreite
export const WALK_HW = 6.5; // inkl. Gehweg
/** Uferweg zwischen Fluss und Bebauung */
const QUAY = 2;

export type Mover =
  | { kind: 'car'; axis: 'x' | 'z'; dir: 1 | -1; speed: number; lane: number; cur?: number; free?: boolean;
      /** Straße endet (Park): zwischen lo und hi pendeln und am Ende wenden; c = Straßenmitte */
      lo?: number; hi?: number; c?: number }
  | { kind: 'walk'; axis: 'x' | 'z' | null; dir: 1 | -1; speed: number; lane: number; heading: number; min: number; max: number; obs?: { x: number; z: number; r: number; o: object }[] };

export interface Spawn {
  type: ObjType;
  x: number; z: number; rot: number;
  color: number;
  mover?: Mover;
}

/** Fluss quer über die Karte (entlang x) */
export interface River { z: number; hw: number }

/** Straßennetz einer Karte – Welt und Spiel brauchen es für Ampeln, Spawns und Kartenrand */
export interface Layout {
  half: number;
  /** x-Positionen der Nord-Süd-Straßen (verlaufen entlang z) */
  vx: number[];
  /** z-Positionen der Ost-West-Straßen (verlaufen entlang x) */
  hz: number[];
  rivers: River[];
  /** Straßen sind Kanäle */
  canals: boolean;
  /** Brücken: Index in spawns und Richtung der Fahrbahn */
  bridges: { i: number; axis: 'x' | 'z' }[];
}

export type BlockKind = 'city' | 'park' | 'homes' | 'plaza' | 'garden';
export interface Block {
  x0: number; x1: number; z0: number; z1: number; cx: number; cz: number; kind: BlockKind; downtown: number;
  /** Fußwege durch den Park (wo sonst Straßen wären): [x0, z0, x1, z1] */
  paths?: [number, number, number, number][];
}
/** Rechteck */
export interface Area { x0: number; z0: number; x1: number; z1: number }

/** Werkzeuge zum Bestücken eines Blocks (für Wahrzeichen) */
export interface Fill {
  R: () => number;
  /** an freier Stelle platzieren (innerhalb des Blocks, ohne Überlappung) */
  place(type: ObjType, x: number, z: number, r: number, rot?: number): boolean;
  /** fest platzieren und die Fläche freihalten */
  put(type: ObjType, x: number, z: number, r: number, rot?: number): void;
  reserve(x: number, z: number, r: number): void;
  scatter(type: ObjType, n: number, r: number): void;
  wanderers(n: number): void;
}

export interface Painter {
  rect(x0: number, z0: number, x1: number, z1: number, col: string): void;
  circle(x: number, z: number, r: number, col: string): void;
}

export const DEFAULT_COLORS = {
  base: '#8fd16c', city: '#e4ddd0', park: '#7cc95b', path: '#efe2c2', pond: '#5fb3e6', homes: '#9edb78',
  walk: '#d6d2ca', curb: '#b9b4ab', road: '#596070', mark: '#f4f1e8', water: '#3f9fd8', quay: '#cfc6b4',
  plaza: '#e8dfcc', garden: '#86cc62', bridge: '#c9b79a',
};

export interface MapDef {
  id: string;
  half: number;
  vx: number[];
  hz: number[];
  rivers?: River[];
  /** Straßen sind Kanäle (Venedig): Wasser statt Asphalt, Boote statt Autos, Brücken statt Zebrastreifen */
  canals?: boolean;
  colors?: Partial<typeof DEFAULT_COLORS>;
  /** Blockart vorgeben (undefined = Standardregel) */
  kind?: (b: Block, R: () => number) => BlockKind | undefined;
  /** Gebäudesatz für Stadtblöcke */
  buildings?: (b: Block) => BuildingDef[];
  car?: (R: () => number) => ObjType;
  bus?: ObjType;
  /** am Straßenrand abgestellt (null = nichts) */
  parked?: ObjType | null;
  boats?: ObjType[];
  /** Straßenbrücke für jede Nord-Süd-Straße über einen Fluss (Profil passend zur Flussbreite) */
  bridge?: ObjType;
  /** Fußgängerbrücken über die Kanäle an jeder Kreuzung (Venedig) */
  steg?: ObjType;
  /** zusätzliche Fußgängerbrücken über die Flüsse (x-Position) */
  pedBridges?: { x: number; type: ObjType }[];
  /** Flächen ohne Straßen (großer Park): die Straßen enden davor, drinnen nur Fußwege */
  noRoads?: Area[];
  /** Menschenmenge: Faktor für Fußgänger auf Gehwegen und in den Blöcken (Standard 1) */
  crowd?: number;
  /** zusätzliches Straßenmöbel auf dem Gehweg */
  extra?: ObjType;
  /** Sonderblock selbst bestücken (true = erledigt) */
  fill?: (b: Block, f: Fill) => boolean;
  /** zusätzliche Bodenbemalung (unter Wahrzeichen) */
  paint?: (p: Painter) => void;
}

/** Teich im Park: in der Mitte, bei Parks mit Wegen daneben (die Wege laufen durch die Mitte) */
const pondOf = (b: Block) => {
  const r = Math.min(b.x1 - b.x0, b.z1 - b.z0) * 0.18;
  return b.paths?.length ? { x: b.cx + (b.x1 - b.x0) * 0.25, z: b.cz, r: Math.min(r, 12) } : { x: b.cx, z: b.cz, r };
};

/** liegt der Punkt im Block? */
export const inside = (b: Block, x: number, z: number) => x > b.x0 && x < b.x1 && z > b.z0 && z < b.z1;

/** deterministischer Zufall (mulberry32) */
export function rng(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Freie Abschnitte zwischen belegten Streifen (Straßen, Flüsse) */
function spans(half: number, occupied: [number, number][]): [number, number][] {
  const occ = [...occupied].sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  let p = -half;
  for (const [a, b] of occ) { if (a - p > 3) out.push([p, a]); p = Math.max(p, b); }
  if (half - p > 3) out.push([p, half]);
  return out;
}

export function generateCity(seed: number, map: MapDef): { spawns: Spawn[]; ground: THREE.CanvasTexture; layout: Layout } {
  const R = rng(seed);
  const HALF = map.half;
  const rivers = map.rivers ?? [];
  const canals = !!map.canals;
  const layout: Layout = { half: HALF, vx: map.vx, hz: map.hz, rivers, canals, bridges: [] };
  const C = { ...DEFAULT_COLORS, ...map.colors };
  const pick = <T,>(a: readonly T[]) => a[Math.floor(R() * a.length)];
  const spawns: Spawn[] = [];
  const add = (type: ObjType, x: number, z: number, rot = R() * Math.PI * 2, mover?: Mover) =>
    spawns.push({ type, x, z, rot, color: pick(type.palette), mover });
  const inRiver = (z: number, m = 0) => rivers.some((r) => Math.abs(z - r.z) < r.hw + QUAY + m);
  /** Brücke platzieren (Fahrbahn entlang axis) */
  const addBridge = (type: ObjType, x: number, z: number, axis: 'x' | 'z') => {
    layout.bridges.push({ i: spawns.length, axis });
    add(type, x, z, axis === 'x' ? 0 : -Math.PI / 2);
  };
  /** halbe Länge der Straßenbrücken (dort kein Straßenmöbel) */
  const crowd = map.crowd ?? 1;
  const bridgeB = !canals && map.bridge?.bridge ? map.bridge.bridge.b : 0;

  // Blockgrenzen
  const xs = spans(HALF, map.vx.map((c) => [c - WALK_HW, c + WALK_HW]));
  const zs = spans(HALF, [...map.hz.map((c): [number, number] => [c - WALK_HW, c + WALK_HW]),
    ...rivers.map((r): [number, number] => [r.z - r.hw - QUAY, r.z + r.hw + QUAY])]);

  const blocks: Block[] = [];
  for (const [x0, x1] of xs) for (const [z0, z1] of zs) {
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    const dist = Math.hypot(cx, cz) / HALF; // 0 Mitte .. ~1.4 Ecke
    const thin = x1 - x0 < 25 || z1 - z0 < 25;
    const b: Block = { x0, x1, z0, z1, cx, cz, kind: 'city', downtown: Math.max(0, 1 - dist) };
    const r = R();
    const k = map.kind?.(b, R);
    if (k) b.kind = k;
    else if (thin) b.kind = r < 0.55 ? 'homes' : 'park';
    else if (dist < 0.75) b.kind = r < 0.85 ? 'city' : 'park';
    else b.kind = r < 0.45 ? 'city' : r < 0.75 ? 'homes' : 'park';
    blocks.push(b);
  }

  // Straßenfreie Flächen: Straßenabschnitte, die dort enden, und ein einziger großer Block
  const gaps = map.noRoads ?? [];
  /** entfallene Stücke einer Straße (entlang ihrer Richtung) */
  const cutsOf = (c: number, axis: 'x' | 'z') => gaps
    .filter((a) => (axis === 'z' ? c > a.x0 && c < a.x1 : c > a.z0 && c < a.z1))
    .map((a): [number, number] => (axis === 'z' ? [a.z0, a.z1] : [a.x0, a.x1]));
  /** befahrbare Abschnitte einer Straße */
  const segsOf = (c: number, axis: 'x' | 'z') => spans(HALF, cutsOf(c, axis));
  const segAt = (c: number, axis: 'x' | 'z', t: number) => segsOf(c, axis).find(([a, b]) => t >= a && t <= b);
  for (const a of gaps) {
    for (let i = blocks.length - 1; i >= 0; i--) if (blocks[i].cx > a.x0 && blocks[i].cx < a.x1 && blocks[i].cz > a.z0 && blocks[i].cz < a.z1) blocks.splice(i, 1);
    const cx = (a.x0 + a.x1) / 2, cz = (a.z0 + a.z1) / 2;
    const b: Block = { ...a, cx, cz, kind: 'park', downtown: Math.max(0, 1 - Math.hypot(cx, cz) / HALF), paths: [] };
    for (const c of map.vx) if (c > a.x0 && c < a.x1) b.paths!.push([c, a.z0, c, a.z1]);
    for (const c of map.hz) if (c > a.z0 && c < a.z1) b.paths!.push([a.x0, c, a.x1, c]);
    b.kind = map.kind?.(b, R) ?? 'park';
    blocks.push(b);
  }

  // ---------- Bodentextur ----------
  const PX = 3072, S = PX / (HALF * 2);
  const cv = document.createElement('canvas');
  cv.width = cv.height = PX;
  const g = cv.getContext('2d')!;
  const X = (v: number) => (v + HALF) * S;
  const rect = (x0: number, z0: number, x1: number, z1: number, col: string) => {
    g.fillStyle = col; g.fillRect(X(x0), X(z0), (x1 - x0) * S, (z1 - z0) * S);
  };
  const circle = (x: number, z: number, r: number, col: string) => {
    g.fillStyle = col; g.beginPath(); g.arc(X(x), X(z), r * S, 0, 7); g.fill();
  };
  const grid = (b: Block, step: number, a: number) => {
    g.strokeStyle = `rgba(0,0,0,${a})`; g.lineWidth = 1;
    for (let x = b.x0; x < b.x1; x += step) { g.beginPath(); g.moveTo(X(x), X(b.z0)); g.lineTo(X(x), X(b.z1)); g.stroke(); }
    for (let z = b.z0; z < b.z1; z += step) { g.beginPath(); g.moveTo(X(b.x0), X(z)); g.lineTo(X(b.x1), X(z)); g.stroke(); }
  };
  rect(-HALF, -HALF, HALF, HALF, C.base);
  for (const b of blocks) {
    if (b.kind === 'city') {
      rect(b.x0, b.z0, b.x1, b.z1, C.city);
      grid(b, 2, 0.05);
    } else if (b.kind === 'plaza') {
      rect(b.x0, b.z0, b.x1, b.z1, C.plaza);
      grid(b, 3, 0.07);
    } else if (b.kind === 'garden') {
      rect(b.x0, b.z0, b.x1, b.z1, C.path);
      rect(b.x0 + 2, b.z0 + 2, b.x1 - 2, b.z1 - 2, C.garden);
      g.fillStyle = 'rgba(255,255,255,0.07)';
      for (let x = b.x0 + 2; x < b.x1 - 2; x += 6) g.fillRect(X(x), X(b.z0 + 2), 3 * S, (b.z1 - b.z0 - 4) * S);
    } else if (b.kind === 'park') {
      rect(b.x0, b.z0, b.x1, b.z1, C.park);
      g.strokeStyle = C.path; g.lineWidth = 2.2 * S; g.lineCap = 'round';
      g.beginPath(); g.moveTo(X(b.x0), X(b.z0)); g.lineTo(X(b.x1), X(b.z1));
      g.moveTo(X(b.x1), X(b.z0)); g.lineTo(X(b.x0), X(b.z1));
      for (const [x0, z0, x1, z1] of b.paths ?? []) { g.moveTo(X(x0), X(z0)); g.lineTo(X(x1), X(z1)); }
      g.stroke();
      const p = pondOf(b);
      circle(p.x, p.z, p.r * 1.4, C.path);
      circle(p.x, p.z, p.r, C.pond);
    } else {
      rect(b.x0, b.z0, b.x1, b.z1, C.homes);
    }
  }
  map.paint?.({ rect, circle });
  // Straßen: senkrecht (entlang z, bei x = c) und waagerecht (entlang x, bei z = c)
  const roadRect = (c: number, w: number, along: 'x' | 'z', col: string) => {
    for (const [a0, a1] of segsOf(c, along)) along === 'z' ? rect(c - w, a0, c + w, a1, col) : rect(a0, c - w, a1, c + w, col);
  };
  const roads: { c: number; axis: 'x' | 'z' }[] = [...map.hz.map((c) => ({ c, axis: 'x' as const })), ...map.vx.map((c) => ({ c, axis: 'z' as const }))];
  for (const { c, axis } of roads) roadRect(c, WALK_HW, axis, C.walk);
  for (const { c, axis } of roads) roadRect(c, ROAD_HW + 0.25, axis, canals ? C.quay : C.curb);
  for (const { c, axis } of roads) roadRect(c, ROAD_HW, axis, canals ? C.water : C.road);
  // Flüsse über den Straßen: die Brücken darüber sind echte Objekte, darunter fließt das Wasser
  for (const r of rivers) {
    rect(-HALF, r.z - r.hw - QUAY, HALF, r.z + r.hw + QUAY, C.quay);
    rect(-HALF, r.z - r.hw - 0.4, HALF, r.z + r.hw + 0.4, C.curb);
    rect(-HALF, r.z - r.hw, HALF, r.z + r.hw, C.water);
    g.fillStyle = 'rgba(255,255,255,0.18)';
    for (let i = 0; i < 40; i++) g.fillRect(X(-HALF + R() * HALF * 2), X(r.z + (R() - 0.5) * r.hw * 1.6), 3 * S, 0.25 * S);
  }
  /** Kreuzungen entlang einer Straße liegen an den Querstraßen */
  const crossings = (axis: 'x' | 'z') => (axis === 'x' ? map.vx : map.hz);
  const nearCross = (axis: 'x' | 'z', t: number, m: number) => crossings(axis).some((c) => Math.abs(t - c) < m);
  for (const { c, axis } of roads) {
    const at = (along: number, off: number): [number, number] => (axis === 'x' ? [along, c + off] : [c + off, along]);
    const r4 = (a0: number, o0: number, a1: number, o1: number, col: string) => {
      const [x0, z0] = at(a0, o0), [x1, z1] = at(a1, o1);
      rect(Math.min(x0, x1), Math.min(z0, z1), Math.max(x0, x1), Math.max(z0, z1), col);
    };
    if (!canals) {
      for (let t = -HALF; t < HALF; t += 4) {
        if (nearCross(axis, t + 1, WALK_HW + 1.5) || (axis === 'z' && inRiver(t + 1, 1)) || !segAt(c, axis, t + 1)) continue;
        r4(t, -0.12, t + 2, 0.12, C.mark);
      }
    }
    if (!canals) for (const c2 of crossings(axis)) {
      for (const side of [-1, 1]) {
        const o = c2 + side * (ROAD_HW + 1.2);
        if (!segAt(c, axis, o) || !segAt(c2, axis === 'x' ? 'z' : 'x', c)) continue;
        for (let k = -ROAD_HW + 0.5; k < ROAD_HW; k += 1.2) r4(o - 0.9, k, o + 0.9, k + 0.6, C.mark);
      }
    }
  }
  const ground = new THREE.CanvasTexture(cv);
  ground.colorSpace = THREE.SRGBColorSpace;
  ground.anisotropy = 8;

  // ---------- Straßenmöbel & Verkehr ----------
  const car = map.car ?? (() => T.car);
  const bus = map.bus ?? T.bus;
  const parked = map.parked === undefined ? T.car : map.parked;
  for (const { c, axis } of roads) {
    const at = (along: number, off: number): [number, number] => (axis === 'x' ? [along, c + off] : [c + off, along]);
    const rotAlong = axis === 'x' ? 0 : -Math.PI / 2;
    // Nord-Süd-Straßen queren Flüsse auf Brücken – dort kein Straßenmöbel
    const wet = (t: number) => axis === 'z' && rivers.some((r) => Math.abs(t - r.z) < Math.max(r.hw + QUAY, bridgeB) + 1);
    // Kanalstadt: Fußgänger bleiben auf ihrer Flussseite (über den Fluss führt dort keine Straße)
    const walkRange = (t: number): [number, number] => {
      let lo = -HALF + 2, hi = HALF - 2;
      if (canals && axis === 'z') for (const r of rivers) {
        if (t < r.z) hi = Math.min(hi, r.z - r.hw - QUAY - 1); else lo = Math.max(lo, r.z + r.hw + QUAY + 1);
      }
      return [lo, hi];
    };
    for (let t = -HALF + 6; t < HALF - 4; t += 2) {
      const seg = segAt(c, axis, t);
      if (nearCross(axis, t, WALK_HW + 2) || wet(t) || !seg || t < seg[0] + 1 || t > seg[1] - 1) continue;
      for (const side of [-1, 1]) {
        const r = R();
        // Gehweg
        if (Math.round(t) % 16 === 0) add(T.lamp, ...at(t, side * 5.9), side > 0 ? rotAlong + Math.PI / 2 : rotAlong - Math.PI / 2);
        else if (r < 0.025) add(T.hydrant, ...at(t, side * 5.8));
        else if (r < 0.05) add(T.trash, ...at(t, side * 5.8));
        else if (r < 0.065) add(T.bench, ...at(t, side * 5.9), rotAlong + (side > 0 ? Math.PI : 0));
        else if (r < 0.085) add(T.tree, ...at(t, side * 5.6));
        else if (r < 0.095 && map.extra) add(map.extra, ...at(t, side * 5.7));
        if (R() < 0.13 * crowd) {
          const lane = c + side * (4.85 + R() * 0.3);
          const dir = R() < 0.5 ? 1 : -1;
          const [x, z] = at(t, lane - c);
          const [lo, hi] = walkRange(t);
          const min = Math.max(lo, seg[0] + 1), max = Math.min(hi, seg[1] - 1);
          add(T.person, x, z, 0, { kind: 'walk', axis, dir, speed: 1.1 + R() * 0.8, lane, heading: 0, min, max });
        }
        // Parkende Autos (bzw. festgemachte Gondeln) / Pylonen am Rand
        const r2 = R();
        if (r2 < 0.06 && parked && !nearCross(axis, t, WALK_HW + 4)) add(parked, ...at(t, side * (canals ? 3.3 : 3.5)), rotAlong + (R() < 0.5 ? 0 : Math.PI));
        else if (r2 < 0.07 && !canals) add(T.cone, ...at(t, side * (1 + R() * 2.5)));
      }
    }
    // Fließender Verkehr (auf unterbrochenen Straßen zwischen den Enden pendelnd)
    const cut = cutsOf(c, axis).length > 0;
    for (const side of [-1, 1] as const) {
      const laneSpeed = (canals ? 3 : 5.5) + R() * 3;
      let t = -HALF + 4 + R() * 10;
      while (t < HALF - 4) {
        const isBus = R() < 0.12;
        const seg = segAt(c, axis, t);
        const lo = seg ? Math.max(seg[0], -HALF + 3) + 3 : 0, hi = seg ? Math.min(seg[1], HALF - 3) - 3 : 0;
        if (seg && (!cut || (hi - lo > 30 && t > lo && t < hi))) {
          const [x, z] = at(t, side * 1.9);
          const dir = side as 1 | -1;
          const rot = rotAlong + (dir < 0 ? Math.PI : 0);
          add(isBus ? bus : car(R), x, z, rot,
            { kind: 'car', axis, dir, speed: laneSpeed, lane: c + side * 1.9, ...(cut ? { lo, hi, c } : {}) });
        }
        t += (canals ? 18 : 13) + R() * 16;
      }
    }
    // Fußwege im Park statt der Straße: Spaziergänger und Jogger
    for (const [a0, a1] of cutsOf(c, axis)) {
      for (let i = 0; i < Math.round(((a1 - a0) / 10) * crowd); i++) {
        const lane = c + (R() < 0.5 ? -0.6 : 0.6);
        const t = a0 + 2 + R() * (a1 - a0 - 4);
        const [x, z] = axis === 'x' ? [t, lane] : [lane, t];
        add(T.person, x, z, 0, { kind: 'walk', axis, dir: R() < 0.5 ? 1 : -1, speed: 1 + R() * (R() < 0.3 ? 2.2 : 0.8), lane, heading: 0, min: a0 + 1, max: a1 - 1 });
      }
    }
  }
  // Brücken: über jeden Fluss an jeder Nord-Süd-Straße, in Venedig Stege über die Kanäle
  if (!canals && map.bridge) for (const c of map.vx) for (const rv of rivers) addBridge(map.bridge, c, rv.z, 'z');
  if (canals && map.steg) for (const { c, axis } of roads) for (const c2 of crossings(axis)) for (const side of [-1, 1]) {
    // Steg über Kanal c neben der Kreuzung – Fahrbahn quer zum Kanal (dort laufen die Fußgänger der Querstraße)
    const o = c2 + side * (ROAD_HW + 1.2);
    if (axis === 'x') addBridge(map.steg, o, c, 'z'); else addBridge(map.steg, c, o, 'x');
  }
  for (const pb of map.pedBridges ?? []) for (const rv of rivers) {
    const s = pb.type.bridge!;
    addBridge(pb.type, pb.x, rv.z, 'z');
    for (let i = 0; i < Math.round(8 * crowd); i++) {
      const lane = pb.x + (R() < 0.5 ? -1 : 1) * (s.w - 1.8 + R() * 0.6);
      const min = rv.z - s.b - 4, max = rv.z + s.b + 4;
      add(T.person, lane, min + R() * (max - min), 0,
        { kind: 'walk', axis: 'z', dir: R() < 0.5 ? 1 : -1, speed: 1 + R() * 0.7, lane, heading: 0, min, max });
    }
  }
  // Schiffe auf den Flüssen (halten an keiner Ampel)
  for (const rv of rivers) {
    const boats = map.boats ?? [];
    if (!boats.length) break;
    for (const side of [-1, 1] as const) {
      const lane = rv.z + side * rv.hw * 0.45;
      const speed = 3 + R() * 1.5;
      for (let t = -HALF + 6 + R() * 20; t < HALF - 6; t += 34 + R() * 30) {
        add(pick(boats), t, lane, side < 0 ? Math.PI : 0, { kind: 'car', axis: 'x', dir: side, speed, lane, free: true });
      }
    }
  }

  // ---------- Blöcke ----------
  const defaultSet = map.buildings ?? (() => BUILDINGS);
  for (const b of blocks) {
    const occ: [number, number, number][] = [];
    const free = (x: number, z: number, r: number) =>
      x - r > b.x0 + 0.3 && x + r < b.x1 - 0.3 && z - r > b.z0 + 0.3 && z + r < b.z1 - 0.3 &&
      occ.every(([ox, oz, or]) => Math.hypot(ox - x, oz - z) > or + r);
    const place = (type: ObjType, x: number, z: number, r: number, rot?: number, mover?: Mover) => {
      if (!free(x, z, r)) return false;
      occ.push([x, z, r]); add(type, x, z, rot, mover); return true;
    };
    const scatter = (type: ObjType, n: number, r: number) => {
      for (let i = 0, tries = 0; i < n && tries < n * 12; tries++) {
        if (place(type, b.x0 + R() * (b.x1 - b.x0), b.z0 + R() * (b.z1 - b.z0), r)) i++;
      }
    };
    const wanderers = (n: number) => {
      for (let i = 0; i < Math.round(n * crowd); i++) {
        const x = b.x0 + 1 + R() * (b.x1 - b.x0 - 2), z = b.z0 + 1 + R() * (b.z1 - b.z0 - 2);
        if (!free(x, z, 0.3)) continue;
        const m: Mover = { kind: 'walk', axis: null, dir: 1, speed: 0.8 + R() * 0.8, lane: 0, heading: R() * Math.PI * 2, min: 0, max: 0 };
        add(T.person, x, z, 0, R() < 0.6 ? m : undefined);
      }
    };
    const fill: Fill = {
      R, place: (t, x, z, r, rot) => place(t, x, z, r, rot), scatter, wanderers,
      put: (t, x, z, r, rot = 0) => { occ.push([x, z, r]); add(t, x, z, rot); },
      reserve: (x, z, r) => { occ.push([x, z, r]); },
    };
    if (map.fill?.(b, fill)) continue;
    const W = b.x1 - b.x0, D = b.z1 - b.z0;
    const { cx, cz } = b;

    if (b.kind === 'city') {
      const set = defaultSet(b);
      const big = b.downtown > 0.75 && R() < 0.8;
      const nx = big || W < 25 ? 1 : W > 30 && R() < 0.6 ? 3 : 2, nz = big || D < 25 ? 1 : D > 30 && R() < 0.6 ? 3 : 2;
      const lw = W / nx, ld = D / nz;
      for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
        const lx = b.x0 + lw * (i + 0.5), lz = b.z0 + ld * (j + 0.5);
        if (R() < 0.12) { // kleiner Platz
          place(T.kiosk, lx, lz, 1.8, R() * 6);
          for (let k = 0; k < 4; k++) place(T.tree, lx + (k % 2 ? 1 : -1) * lw * 0.3, lz + (k < 2 ? 1 : -1) * ld * 0.3, 1.2);
          continue;
        }
        const rotate = R() < 0.5;
        const fits = set.filter((B) => {
          const [w, d] = rotate ? [B.d, B.w] : [B.w, B.d];
          return w <= lw - 2 && d <= ld - 2;
        });
        if (!fits.length) continue;
        // in der Innenstadt eher die großen
        const bias = Math.min(fits.length - 1, Math.floor(Math.pow(R(), 1.4 - b.downtown) * fits.length + b.downtown * 2));
        const B = fits[Math.max(0, Math.min(fits.length - 1, bias))];
        const [w, d] = rotate ? [B.d, B.w] : [B.w, B.d];
        const jx = (lw - 2 - w) * (R() - 0.5), jz = (ld - 2 - d) * (R() - 0.5);
        const bx = lx + jx, bz = lz + jz;
        occ.push([bx, bz, Math.hypot(w, d) / 2]);
        add(B.type, bx, bz, rotate ? Math.PI / 2 : 0);
      }
      scatter(T.tree, 4, 1.1);
      scatter(T.bush, 5, 0.6);
      scatter(T.bench, 3, 0.9);
      scatter(T.trash, 2, 0.35);
      wanderers(10 + Math.floor(R() * 8));
    } else if (b.kind === 'homes') {
      const nx = Math.max(1, Math.round(W / 11)), nz = Math.max(1, Math.round(D / 11));
      const lw = W / nx, ld = D / nz;
      for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
        const lx = b.x0 + lw * (i + 0.5), lz = b.z0 + ld * (j + 0.5);
        place(T.house, lx + (R() - 0.5) * (lw - 7), lz + (R() - 0.5) * (ld - 7), 2.9, Math.floor(R() * 4) * Math.PI / 2);
        if (R() < 0.35 && !canals) place(T.car, lx + (R() - 0.5) * lw * 0.6, lz + (R() - 0.5) * ld * 0.6, 1.3);
      }
      scatter(T.tree, Math.round(W * D / 70), 1.1);
      scatter(T.bush, Math.round(W * D / 60), 0.6);
      wanderers(5 + Math.floor(R() * 4));
    } else if (b.kind === 'plaza') {
      // Platz: Brunnen/Kiosk, Bäume am Rand, viele Menschen
      occ.push([cx, cz, 2.5]);
      scatter(T.kiosk, W * D > 600 ? 2 : 1, 1.8);
      for (let x = b.x0 + 3; x < b.x1 - 2; x += 7) { place(T.tree, x, b.z0 + 2.5, 1.1); place(T.tree, x, b.z1 - 2.5, 1.1); }
      scatter(T.bench, 6, 0.9);
      scatter(T.trash, 3, 0.35);
      wanderers(14 + Math.floor(R() * 10));
    } else if (b.kind === 'garden') {
      // Formaler Garten: Baumreihen entlang der Wege
      for (let x = b.x0 + 3; x < b.x1 - 2; x += 6) { place(T.tree, x, b.z0 + 3, 1.1); place(T.tree, x, b.z1 - 3, 1.1); }
      scatter(T.bush, Math.round(W * D / 80), 0.6);
      scatter(T.bench, 6, 0.9);
      wanderers(10 + Math.floor(R() * 8));
    } else {
      // Park mit Brunnen in der Mitte (freihalten)
      const p = pondOf(b);
      occ.push([p.x, p.z, p.r * 1.4 + 0.5]);
      // Wege freihalten
      for (const [x0, z0, x1, z1] of b.paths ?? []) {
        const n = Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 2);
        for (let i = 0; i <= n; i++) occ.push([x0 + ((x1 - x0) * i) / n, z0 + ((z1 - z0) * i) / n, 1.6]);
      }
      scatter(T.tree, Math.round(W * D / 45), 1.1);
      scatter(T.bush, Math.round(W * D / 70), 0.6);
      scatter(T.bench, 6, 0.9);
      scatter(T.trash, 3, 0.35);
      if (W > 25 && D > 25 && R() < 0.6) scatter(T.kiosk, 1, 1.8);
      wanderers(Math.max(10 + Math.floor(R() * 8), Math.round(W * D / 220)));
    }
  }
  return { spawns, ground, layout };
}
