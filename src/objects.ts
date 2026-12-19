import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-simd';

/** Ein Objekttyp der Stadt. Geometrie ist um den Schwerpunkt (Bounding-Box-Mitte) zentriert. */
/** Unterhalb dieser Höhe färbt der Shader Objekte ganz schwarz – im Schacht unsichtbar */
export const BLACK_Y = -4.6;

export interface ObjType {
  id: number;
  name: string;
  geo: THREE.BufferGeometry;
  /** halbe Höhe – Spawn-y */
  hh: number;
  /** Radius der Hüllkugel um den Schwerpunkt: so weit reicht das Objekt in jede Richtung */
  reach: number;
  /** horizontaler "Fußabdruck"-Radius: Loch muss größer sein */
  ro: number;
  points: number;
  colliders: () => RAPIER.ColliderDesc[];
  palette: number[];
  textured?: boolean;
  /** Sound-/Haptik-Gewicht */
  weight: number;
  /** Wasserfahrzeug: fährt unter Brücken durch und geht nicht unter */
  floats?: boolean;
  /** Brücke: Profil der Fahrbahn (Fahrzeuge und Fußgänger fahren darüber, Schiffe darunter durch) */
  bridge?: BridgeSpec;
}

/**
 * Brückenprofil entlang der Fahrbahn (u = Abstand zur Brückenmitte): oben flach (|u| < a, darunter passen
 * die Schiffe), zu den Enden (|u| = b) sanft auf Bodenhöhe. Über dem Wasser (|u| < water) ein flacher Bogen.
 */
export interface BridgeSpec { water: number; a: number; b: number; H: number; th: number; w: number }

/** Höhe der Fahrbahn */
export function deckTop(s: BridgeSpec, u: number) {
  u = Math.abs(u);
  if (u <= s.a) return s.H;
  if (u >= s.b) return 0;
  return s.H * (0.5 + 0.5 * Math.cos(Math.PI * (u - s.a) / (s.b - s.a)));
}

/** Steigung der Fahrbahn (d Höhe / d u, mit Vorzeichen) */
export function deckSlope(s: BridgeSpec, u: number) {
  const au = Math.abs(u);
  if (au <= s.a || au >= s.b) return 0;
  const k = Math.PI / (s.b - s.a);
  return -Math.sign(u) * s.H * 0.5 * k * Math.sin(k * (au - s.a));
}

/** Unterkante: Bogen über dem Wasser, an Land massiv bis zum Boden */
function deckBottom(s: BridgeSpec, u: number) {
  u = Math.abs(u);
  if (u >= s.water) return 0;
  const arch = (s.H - s.th) * Math.pow(1 - Math.pow(u / s.water, 4), 0.25);
  return Math.max(0, Math.min(arch, deckTop(s, u) - s.th));
}

const C = (hex: number) => new THREE.Color(hex);

/** Baut ein Teilstück mit Vertex-Farbe und Tint-Flag (1 = wird pro Instanz eingefärbt). */
function part(geo: THREE.BufferGeometry, color: number, tint: number, x = 0, y = 0, z = 0, ry = 0, rx = 0, rz = 0): THREE.BufferGeometry {
  const keepUv = !!geo.userData.facade;
  let g = geo.index ? geo.toNonIndexed() : geo;
  g.deleteAttribute('normal');
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)),
    new THREE.Vector3(1, 1, 1),
  );
  g.applyMatrix4(m);
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  const c = C(color);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('tint', new THREE.BufferAttribute(new Float32Array(n).fill(tint), 1));
  // Nur Fassaden bekommen echte UVs, alles andere sampelt die einfarbige Wandecke der Textur
  if (!keepUv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2).fill(0.03), 2));
  return g;
}

/** Fügt Teile zusammen, berechnet Flat-Normals und zentriert auf die Bounding-Box. */
function build(parts: THREE.BufferGeometry[]): { geo: THREE.BufferGeometry; hh: number } {
  const g = mergeGeometries(parts, false)!;
  g.computeVertexNormals();
  g.computeBoundingBox();
  const bb = g.boundingBox!;
  const cy = (bb.min.y + bb.max.y) / 2;
  g.translate(0, -cy, 0);
  g.computeBoundingSphere();
  return { geo: g, hh: cy };
}

const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
const cyl = (rt: number, rb: number, h: number, s = 8) => new THREE.CylinderGeometry(rt, rb, h, s);

/** Box mit Fenster-UVs (Weltmaßstab) für Gebäude; Dach bekommt Wandfarbe. */
function facadeBox(w: number, h: number, d: number, floorH = 3.4, winW = 3): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  const uv = g.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) {
    const face = Math.floor(i / 4);
    let u = uv.getX(i), v = uv.getY(i);
    if (face === 2 || face === 3) { u = 0.03; v = 0.03; }
    else {
      const fw = face < 2 ? d : w;
      u *= Math.max(1, Math.round(fw / winW));
      v *= Math.max(1, Math.round(h / floorH));
    }
    uv.setXY(i, u, v);
  }
  g.userData.facade = true;
  return g;
}

/** Quader, dessen Oberseite auf tw × td verkleinert (oder vergrößert) ist – Mansarddach, Rumpf, Abstufung */
function frustum(w: number, h: number, d: number, tw: number, td: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  const p = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) if (p.getY(i) > 0) p.setXYZ(i, p.getX(i) * tw / w, p.getY(i), p.getZ(i) * td / d);
  return g;
}

/** Zylinder/Prisma mit Fenster-UVs (für runde und dreieckige Türme) */
function facadeCyl(r: number, h: number, seg: number, floorH = 3.4, winW = 3): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r, r, h, seg, 1);
  const uv = g.attributes.uv as THREE.BufferAttribute;
  const torso = (seg + 1) * 2;
  const nu = Math.max(1, Math.round((2 * Math.PI * r) / winW)), nv = Math.max(1, Math.round(h / floorH));
  for (let i = 0; i < uv.count; i++) {
    if (i < torso) uv.setXY(i, uv.getX(i) * nu, uv.getY(i) * nv);
    else uv.setXY(i, 0.03, 0.03);
  }
  g.userData.facade = true;
  return g;
}

/** Teile in der Höhe stauchen (vom Boden aus) – Grundriss und Etagenzahl bleiben, Fenster werden flacher */
function squash(parts: THREE.BufferGeometry[], k: number) { for (const p of parts) p.scale(1, k, 1); return parts; }

/** Dreiecksprisma (Satteldach), First entlang z */
function gable(w: number, h: number, d: number): THREE.BufferGeometry {
  const s = new THREE.Shape();
  s.moveTo(-w / 2, 0); s.lineTo(w / 2, 0); s.lineTo(0, h); s.closePath();
  return new THREE.ExtrudeGeometry(s, { depth: d, bevelEnabled: false }).translate(0, 0, -d / 2);
}

export const TYPES: ObjType[] = [];
let nextId = 0;
function def(t: Omit<ObjType, 'id' | 'geo' | 'hh' | 'reach'>, parts: THREE.BufferGeometry[]): ObjType {
  const { geo, hh } = build(parts);
  // Collider sind in Bodenkoordinaten definiert -> auf Schwerpunkt (Bounding-Box-Mitte) verschieben
  const colliders = () => t.colliders().map((d) => d.setTranslation(d.translation.x, d.translation.y - hh, d.translation.z));
  const o: ObjType = { ...t, colliders, id: nextId++, geo, hh, reach: geo.boundingSphere!.radius };
  TYPES.push(o);
  return o;
}

/** Quader-Collider; (x,y,z) = Mittelpunkt in Bodenkoordinaten */
const cub = (hx: number, hy: number, hz: number, d = 1, x = 0, y = hy, z = 0) =>
  RAPIER.ColliderDesc.cuboid(hx, hy, hz).setDensity(d).setFriction(0.7).setTranslation(x, y, z);
const ball = (r: number, d: number, y: number) => RAPIER.ColliderDesc.ball(r).setDensity(d).setFriction(0.7).setTranslation(0, y, 0);

const SHIRTS = [0xe84a5f, 0x2a9df4, 0xffcf3f, 0x6ac46a, 0xb46ee8, 0xff8c42, 0xf5f5f5, 0x3dd6c4];
const CARS = [0xe63946, 0x1d7cf2, 0xffc93c, 0xf1f1f1, 0x2b2d42, 0x52b788, 0xff7b00, 0x9d4edd, 0x48cae4];
const WALLS = [0xf4a261, 0xe9c46a, 0x8ecae6, 0xf28482, 0xb8c0ff, 0xcdb4db, 0xa8dadc, 0xffd6a5, 0xfdffb6, 0xcaffbf, 0xd0d0d8];
const HOUSES = [0xffadad, 0xffd6a5, 0xfdffb6, 0xcaffbf, 0x9bf6ff, 0xa0c4ff, 0xbdb2ff, 0xffc6ff];

export const T = {
  person: def({ name: 'Mensch', ro: 0.25, points: 1, weight: 0.1, palette: SHIRTS,
    colliders: () => [cub(0.2, 0.68, 0.14, 1)] }, [
    part(box(0.14, 0.55, 0.18), 0x33415c, 0, -0.09, 0.275),
    part(box(0.14, 0.55, 0.18), 0x33415c, 0, 0.09, 0.275),
    part(box(0.42, 0.5, 0.24), 0xffffff, 1, 0, 0.8),
    part(box(0.26, 0.26, 0.26), 0xf1c27d, 0, 0, 1.18),
    part(box(0.28, 0.08, 0.28), 0x4a3426, 0, 0, 1.33),
  ]),
  cone: def({ name: 'Pylone', ro: 0.22, points: 1, weight: 0.05, palette: [0xffffff],
    colliders: () => [cub(0.2, 0.3, 0.2, 0.5)] }, [
    part(box(0.44, 0.06, 0.44), 0xff6b1a, 0, 0, 0.03),
    part(cyl(0.04, 0.18, 0.55, 8), 0xff6b1a, 0, 0, 0.33),
    part(cyl(0.11, 0.135, 0.1, 8), 0xffffff, 0, 0, 0.3),
  ]),
  hydrant: def({ name: 'Hydrant', ro: 0.2, points: 1, weight: 0.1, palette: [0xffffff],
    colliders: () => [cub(0.17, 0.36, 0.17, 2)] }, [
    part(cyl(0.15, 0.15, 0.55, 8), 0xe63946, 0, 0, 0.3),
    part(cyl(0.08, 0.17, 0.15, 8), 0xe63946, 0, 0, 0.64),
    part(box(0.36, 0.1, 0.1), 0xc1121f, 0, 0, 0.38),
  ]),
  trash: def({ name: 'Mülleimer', ro: 0.3, points: 1, weight: 0.15, palette: [0x4f772d, 0x3a86ff, 0x6c757d],
    colliders: () => [cub(0.27, 0.42, 0.27, 0.8)] }, [
    part(cyl(0.27, 0.23, 0.8, 10), 0xffffff, 1, 0, 0.4),
    part(cyl(0.29, 0.29, 0.06, 10), 0x2b2d42, 0, 0, 0.82),
  ]),
  bush: def({ name: 'Busch', ro: 0.6, points: 2, weight: 0.2, palette: [0x52b788, 0x40916c, 0x74c69d],
    colliders: () => [ball(0.55, 0.3, 0.55)] }, [
    part(new THREE.IcosahedronGeometry(0.6, 0), 0xffffff, 1, 0, 0.55),
    part(new THREE.IcosahedronGeometry(0.4, 0), 0xffffff, 1, 0.35, 0.45, 0.2),
  ]),
  bench: def({ name: 'Bank', ro: 0.85, points: 2, weight: 0.25, palette: [0xc68b59, 0x8d5524, 0x6c757d],
    colliders: () => [cub(0.8, 0.45, 0.25, 0.6)] }, [
    part(box(1.6, 0.08, 0.45), 0xffffff, 1, 0, 0.45),
    part(box(1.6, 0.4, 0.07), 0xffffff, 1, 0, 0.7, -0.2),
    part(box(0.08, 0.45, 0.4), 0x2b2d42, 0, -0.7, 0.22),
    part(box(0.08, 0.45, 0.4), 0x2b2d42, 0, 0.7, 0.22),
  ]),
  lamp: def({ name: 'Laterne', ro: 0.3, points: 2, weight: 0.25, palette: [0xffffff],
    colliders: () => [cub(0.1, 2.2, 0.1, 2), cub(0.4, 0.08, 0.12, 1, 0.35, 4.33, 0)] }, [
    part(box(0.3, 0.2, 0.3), 0x495057, 0, 0, 0.1),
    part(cyl(0.06, 0.08, 4.4, 6), 0x495057, 0, 0, 2.2),
    part(box(0.8, 0.08, 0.1), 0x495057, 0, 0.38, 4.35),
    part(box(0.3, 0.12, 0.22), 0xfff3b0, 0, 0.7, 4.28),
  ]),
  tree: def({ name: 'Baum', ro: 1.0, points: 4, weight: 0.4, palette: [0x52b788, 0x2d6a4f, 0x95d5b2, 0x80b918, 0xf4a261],
    colliders: () => [cub(0.2, 0.9, 0.2, 1), ball(1.05, 0.2, 2.75)] }, [
    part(cyl(0.16, 0.24, 1.8, 6), 0x7f5539, 0, 0, 0.9),
    part(new THREE.IcosahedronGeometry(1.25, 0), 0xffffff, 1, 0, 2.6),
    part(new THREE.IcosahedronGeometry(0.8, 0), 0xffffff, 1, 0.3, 3.4, -0.2),
  ]),
  car: def({ name: 'Auto', ro: 1.3, points: 6, weight: 0.6, palette: CARS,
    colliders: () => [cub(1.15, 0.6, 0.55, 1)] }, [
    part(box(2.3, 0.55, 1.1), 0xffffff, 1, 0, 0.5),
    part(box(1.3, 0.45, 1.0), 0xffffff, 1, -0.1, 0.98),
    part(box(1.32, 0.3, 1.02), 0x9ad1f5, 0, -0.1, 1.0),
    ...[-0.72, 0.72].flatMap((x) => [0.5, -0.5].map((z) =>
      part(cyl(0.26, 0.26, 0.18, 10), 0x1b1b1b, 0, x, 0.26, z, 0, Math.PI / 2))),
    part(box(0.05, 0.15, 0.25), 0xfff3b0, 0, 1.16, 0.6, 0.3),
    part(box(0.05, 0.15, 0.25), 0xfff3b0, 0, 1.16, 0.6, -0.3),
  ]),
  kiosk: def({ name: 'Kiosk', ro: 1.6, points: 8, weight: 0.6, palette: [0xff595e, 0x1982c4, 0x8ac926, 0xffca3a],
    colliders: () => [cub(1.2, 1.09, 1.2, 0.5)] }, [
    part(box(2.0, 2.0, 2.0), 0xfaf3dd, 0, 0, 1.0),
    part(box(2.4, 0.15, 2.4), 0xffffff, 1, 0, 2.1),
    part(box(2.4, 0.4, 0.1), 0xffffff, 1, 0, 1.95, 1.2),
    part(box(1.4, 0.8, 0.05), 0x2b2d42, 0, 0, 1.3, 1.01),
  ]),
  bus: def({ name: 'Bus', ro: 3.0, points: 22, weight: 1.2, palette: [0xffc300, 0xe63946, 0x1d7cf2],
    colliders: () => [cub(2.8, 0.95, 0.67, 0.6)] }, [
    part(box(5.6, 1.6, 1.3), 0xffffff, 1, 0, 1.1),
    part(box(5.62, 0.5, 1.32), 0x9ad1f5, 0, 0, 1.45),
    ...[-1.9, 1.9].flatMap((x) => [0.62, -0.62].map((z) =>
      part(cyl(0.34, 0.34, 0.2, 10), 0x1b1b1b, 0, x, 0.34, z, 0, Math.PI / 2))),
  ]),
  house: def({ name: 'Haus', ro: 2.9, points: 28, weight: 1.6, palette: HOUSES, textured: true,
    colliders: () => [cub(2.0, 2.5, 2.0, 0.4)] }, [
    part(facadeBox(4, 3.2, 4, 3.2, 2), 0xffffff, 1, 0, 1.6),
    part(new THREE.ConeGeometry(3.1, 1.8, 4), 0xb5523b, 0, 0, 4.1, 0, Math.PI / 4),
    part(box(0.8, 1.6, 0.06), 0x6f4518, 0, 0, 0.8, 2.01),
  ]),
};

export interface BuildingDef { w: number; d: number; h: number; type: ObjType }
/** Gebäude-Vorlagen: (Breite, Tiefe, Höhe) – Punkte ~ Volumen */
export const BUILDINGS: BuildingDef[] = ([
  [6, 6, 7], [8, 6, 9], [8, 8, 11], [10, 8, 14], [10, 10, 17], [12, 10, 20], [14, 12, 23], [16, 14, 27],
] as const).map(([w, d, h], i) => {
  const ac = 0x9aa0a6;
  const parts = [
    part(facadeBox(w, h, d, 2.4, 2.2), 0xffffff, 1, 0, h / 2),
    part(box(w + 0.3, 0.4, d + 0.3), 0xbfc5cc, 0, 0, h + 0.2),
    part(box(1.4, 0.9, 1.0), ac, 0, w * 0.2, h + 0.85, d * 0.15),
    part(box(1.0, 0.7, 1.0), ac, 0, -w * 0.25, h + 0.75, -d * 0.2),
  ];
  if (h >= 17) parts.push(part(cyl(0.05, 0.05, 4, 4), 0x6c757d, 0, 0, h + 2.4, 0));
  const vol = w * d * h;
  const type = def({
    name: 'Gebäude ' + (i + 1), ro: Math.hypot(w, d) / 2, points: Math.round(vol / 6), weight: 2 + i,
    palette: WALLS, textured: true,
    colliders: () => [cub(w / 2, (h + 0.4) / 2, d / 2, 0.25)],
  }, parts);
  return { w, d, h, type };
});

/** Gebäudesatz mit eigener Farbpalette und Dachform */
function buildingSet(
  prefix: string, dims: [number, number, number][], palette: number[],
  roof: (w: number, d: number, h: number) => THREE.BufferGeometry[], floorH = 3.4, winW = 3,
): BuildingDef[] {
  return dims.map(([w, d, h], i) => {
    const rh = Math.max(0, ...roof(w, d, h).map((g) => { g.computeBoundingBox(); return g.boundingBox!.max.y; })) || h;
    const type = def({
      name: `${prefix} ${i + 1}`, ro: Math.hypot(w, d) / 2, points: Math.round(w * d * h / 6), weight: 2 + i,
      palette, textured: true,
      colliders: () => [cub(w / 2, rh / 2, d / 2, 0.25)],
    }, [part(facadeBox(w, h, d, floorH, winW), 0xffffff, 1, 0, h / 2), ...roof(w, d, h)]);
    return { w, d, h, type };
  });
}

/** Paris: helle Sandsteinfassaden mit grauem Mansarddach */
export const HAUSSMANN = buildingSet('Stadtpalais',
  [[8, 8, 11], [10, 8, 12], [12, 10, 12], [14, 10, 13], [14, 12, 14], [16, 12, 15], [18, 14, 16]],
  [0xf1e4c8, 0xeadbb8, 0xf5ecd8, 0xe8d5b0, 0xf0e0c0, 0xe6d8bf],
  (w, d, h) => [
    part(box(w + 0.3, 0.3, d + 0.3), 0x3d3d44, 0, 0, h * 0.72),
    part(frustum(w, 2.8, d, w - 2.6, d - 2.6), 0x5d6b7d, 0, 0, h + 1.4),
    part(box(0.9, 1, 0.7), 0xc9a27e, 0, w * 0.25, h + 3.3, 0),
  ], 2.5, 2);

/** Venedig: kleine, warmfarbige Häuser mit Ziegelrand */
export const VENICE = buildingSet('Palazzo',
  [[6, 6, 8], [7, 6, 9], [8, 6, 10], [8, 8, 11], [10, 8, 12], [12, 8, 13], [12, 10, 14]],
  [0xe8b07a, 0xd98c6a, 0xf2d29b, 0xc96f53, 0xf0c8a0, 0xe5a88f, 0xf3e1c0, 0xd4a373],
  (w, d, h) => [
    part(box(w + 0.4, 0.35, d + 0.4), 0xa85a3c, 0, 0, h + 0.17),
    part(box(0.5, 1.4, 0.5), 0xa85a3c, 0, w * 0.3, h + 1, d * 0.25),
  ], 2.6, 2);

/** Hochhäuser (Manhattan, Frankfurter Bankenviertel) */
export const SKY = buildingSet('Hochhaus',
  [[10, 8, 18], [10, 10, 22], [12, 10, 26], [12, 12, 30], [14, 12, 34], [14, 14, 38]],
  [0x9db4c8, 0xb8c4cf, 0x7f95ab, 0xa9b8b0, 0xc9c2b4, 0x8fa3b8, 0xd6cfc4],
  (w, d, h) => [
    part(frustum(w - 1, 2.4, d - 1, w - 3, d - 3), 0x8a939c, 0, 0, h + 1.2),
    ...(h >= 26 ? [part(cyl(0.12, 0.12, 5, 4), 0x6c757d, 0, w * 0.2, h + 4.9, 0)] : []),
  ], 2.1, 1.7);

const STONE = 0xe8dcc0;
Object.assign(T, {
  taxi: def({ name: 'Taxi', ro: 1.3, points: 6, weight: 0.6, palette: [0xffc61a, 0xffcf33],
    colliders: () => [cub(1.15, 0.6, 0.55, 1)] }, [
    part(box(2.3, 0.55, 1.1), 0xffffff, 1, 0, 0.5),
    part(box(1.3, 0.45, 1.0), 0xffffff, 1, -0.1, 0.98),
    part(box(1.32, 0.3, 1.02), 0x9ad1f5, 0, -0.1, 1.0),
    part(box(0.5, 0.18, 0.3), 0xfff8e0, 0, -0.1, 1.3),
    ...[-0.72, 0.72].flatMap((x) => [0.5, -0.5].map((z) =>
      part(cyl(0.26, 0.26, 0.18, 10), 0x1b1b1b, 0, x, 0.26, z, 0, Math.PI / 2))),
  ]),
  boat: def({ name: 'Ausflugsboot', floats: true, ro: 4.1, points: 30, weight: 1.3, palette: [0x1d3557, 0xffffff, 0x2a9d8f, 0x9b2226],
    colliders: () => [cub(3.8, 1.25, 1.3, 0.5)] }, [
    part(frustum(7, 1.2, 2.2, 8, 2.8), 0xffffff, 1, 0, 0.6),
    part(box(5, 1.1, 2.2), 0x9ad1f5, 0, -0.3, 1.75),
    part(box(5.4, 0.15, 2.5), 0xf5f5f5, 0, -0.3, 2.38),
  ]),
  gondola: def({ name: 'Gondel', floats: true, ro: 2.7, points: 8, weight: 0.5, palette: [0xffffff],
    colliders: () => [cub(2.5, 0.45, 0.55, 0.6)] }, [
    part(box(5, 0.5, 1.1), 0x1b1b1b, 0, 0, 0.35),
    part(box(1, 0.25, 0.3), 0x1b1b1b, 0, 2.75, 0.75, 0, 0, 0, 0.6),
    part(box(1, 0.25, 0.3), 0x1b1b1b, 0, -2.75, 0.75, 0, 0, 0, -0.6),
    part(box(1, 0.3, 0.8), 0x9b2226, 0, 0.3, 0.7),
    part(box(0.25, 0.9, 0.25), 0xf5f5f5, 0, -1.8, 1.05),
    part(box(0.22, 0.22, 0.22), 0xf1c27d, 0, -1.8, 1.62),
  ]),
  vaporetto: def({ name: 'Vaporetto', floats: true, ro: 3.4, points: 24, weight: 1.2, palette: [0xffffff, 0xf2f2e6],
    colliders: () => [cub(3.2, 1.2, 1.1, 0.5)] }, [
    part(box(6.5, 1, 2.2), 0xffffff, 1, 0, 0.5),
    part(box(6.55, 0.25, 2.25), 0x2d6a4f, 0, 0, 0.9),
    part(box(4.5, 1.2, 2), 0x9ad1f5, 0, 0, 1.6),
    part(box(4.8, 0.15, 2.3), 0xf5f5f5, 0, 0, 2.27),
  ]),
  litfass: def({ name: 'Litfaßsäule', ro: 0.5, points: 2, weight: 0.2, palette: [0xf4a261, 0xe9c46a, 0xe76f51, 0xf1faee, 0x8ecae6],
    colliders: () => [cub(0.45, 1.5, 0.45, 1)] }, [
    part(cyl(0.45, 0.5, 0.5, 10), 0x2d6a4f, 0, 0, 0.25),
    part(cyl(0.45, 0.45, 2, 10), 0xffffff, 1, 0, 1.5),
    part(cyl(0.1, 0.5, 0.45, 10), 0x2d6a4f, 0, 0, 2.72),
  ]),
  eiffel: def({ name: 'Eiffelturm', ro: 13.2, points: 1800, weight: 8, palette: [0xffffff],
    colliders: () => [cub(9, 5.4, 9, 0.12), cub(5, 5.8, 5, 0.12, 0, 16.6, 0), cub(2.6, 7.2, 2.6, 0.12, 0, 29.5, 0)] }, (() => {
    const BR = 0x8b6a4a, DK = 0x6f533a;
    const p: THREE.BufferGeometry[] = [];
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      p.push(part(box(2.6, 15.6, 2.6), BR, 0, sx * 6.3, 7.2, sz * 6.3, 0, -sz * 0.245, sx * 0.245));
      p.push(part(box(1.5, 15.2, 1.5), BR, 0, sx * 3.6, 22.6, sz * 3.6, 0, -sz * 0.13, sx * 0.13));
    }
    for (const s of [-1, 1]) {
      p.push(part(box(12, 1, 0.6), DK, 0, 0, 6.5, s * 6.9), part(box(0.6, 1, 12), DK, 0, s * 6.9, 6.5, 0));
    }
    p.push(part(box(15.5, 1.6, 15.5), DK, 0, 0, 14.8));
    p.push(part(box(8.5, 1.2, 8.5), DK, 0, 0, 30.6));
    p.push(part(frustum(5.6, 18.8, 5.6, 1.6, 1.6), BR, 0, 0, 40.6));
    p.push(part(box(2.8, 1.6, 2.8), DK, 0, 0, 50.6));
    p.push(part(cyl(0.12, 0.3, 5, 6), 0xdddddd, 0, 0, 53.9));
    return squash(p, 0.72);
  })()),
  arc: def({ name: 'Triumphbogen', ro: 5.2, points: 260, weight: 3, palette: [0xffffff],
    colliders: () => [cub(4.5, 5.2, 2.5, 0.4)] }, [
    part(box(3, 7.6, 5), STONE, 0, -3, 3.8), part(box(3, 7.6, 5), STONE, 0, 3, 3.8),
    part(box(9, 2.6, 5), STONE, 0, 0, 8.9),
    part(box(9.4, 0.5, 5.4), 0xd8c9a8, 0, 0, 10.45),
    part(box(3.1, 1.6, 5.1), 0xd8c9a8, 0, -3, 4.5), part(box(3.1, 1.6, 5.1), 0xd8c9a8, 0, 3, 4.5),
  ]),
  empire: def({ name: 'Art-déco-Turm', ro: 10.6, points: 2600, weight: 9, palette: [0xd9d2c3], textured: true,
    colliders: () => [cub(8, 6, 7, 0.2), cub(6, 8.5, 5, 0.2, 0, 20.5, 0), cub(4, 9, 3.5, 0.2, 0, 38, 0)] }, [
    part(facadeBox(16, 12, 14, 1.9, 1.6), 0xffffff, 1, 0, 6),
    part(facadeBox(12, 17, 10, 1.9, 1.6), 0xffffff, 1, 0, 20.5),
    part(facadeBox(8, 18, 7, 1.9, 1.6), 0xffffff, 1, 0, 38),
    part(frustum(6, 4, 5, 3, 2.5), 0xc8c0b0, 0, 0, 49),
    part(cyl(0.3, 0.45, 7, 6), 0xb0b4b8, 0, 0, 54.5),
  ]),
  campanile: def({ name: 'Campanile', ro: 4.5, points: 380, weight: 4, palette: [0xffffff],
    colliders: () => [cub(3.2, 15.8, 3.2, 0.3), cub(2.4, 3, 2.4, 0.2, 0, 33, 0)] }, squash([
    part(box(6, 31, 6), 0xb4553d, 0, 0, 15.5),
    part(box(6.4, 5, 6.4), 0xf0e6d2, 0, 0, 33.5),
    part(box(5.6, 3, 5.6), 0xb4553d, 0, 0, 37.5),
    part(new THREE.ConeGeometry(4, 8, 4), 0x5e9e7e, 0, 0, 43, Math.PI / 4),
    part(box(0.5, 1, 0.5), 0xe9c46a, 0, 0, 47.5),
  ], 0.75)),
  basilica: def({ name: 'Basilika', ro: 10, points: 650, weight: 5, palette: [0xffffff],
    colliders: () => [cub(8, 6, 6, 0.3)] }, (() => {
    const p = [part(box(16, 9, 12), 0xeadbc4, 0, 0, 4.5), part(box(16.4, 0.6, 12.4), 0xd4bf9c, 0, 0, 9.3)];
    for (const [x, z, r] of [[0, 0, 3], [-5, 0, 2.2], [5, 0, 2.2], [0, -4, 2.2], [0, 4, 2.2]]) {
      p.push(part(cyl(r * 0.8, r * 0.8, 1.2, 10), 0xeadbc4, 0, x, 10.2, z));
      p.push(part(new THREE.SphereGeometry(r, 10, 5, 0, Math.PI * 2, 0, Math.PI / 2), 0x8fa59b, 0, x, 10.8, z));
    }
    for (const x of [-6, -3, 0, 3, 6]) p.push(part(box(2.2, 4, 0.2), 0xc9a24a, 0, x, 6, 6.05));
    return p;
  })()),
  messeturm: def({ name: 'Messeturm', ro: 8.5, points: 1800, weight: 8, palette: [0xb5735a], textured: true,
    colliders: () => [cub(6, 15, 6, 0.2), cub(5, 6.5, 5, 0.2, 0, 36.5, 0)] }, [
    part(facadeBox(12, 30, 12, 2, 1.7), 0xffffff, 1, 0, 15),
    part(facadeCyl(5.8, 7, 16, 2, 1.7), 0xffffff, 1, 0, 33.5),
    part(new THREE.ConeGeometry(5.8, 6, 16), 0x9c5f4a, 0, 0, 40),
  ]),
  commerz: def({ name: 'Dreiecksturm', ro: 9, points: 1700, weight: 8, palette: [0xc9d3d6], textured: true,
    colliders: () => [cub(6, 22, 6, 0.2)] }, [
    part(facadeCyl(9, 44, 3, 2, 1.7), 0xffffff, 1, 0, 22),
    part(cyl(8.6, 8.6, 1, 3), 0xf2c94c, 0, 0, 44.5),
    part(cyl(0.25, 0.25, 8, 4), 0xd0d0d0, 0, 0, 49),
  ]),
  maintower: def({ name: 'Rundturm', ro: 8, points: 1400, weight: 7, palette: [0x7fa3c0], textured: true,
    colliders: () => [cub(5.2, 20, 5.2, 0.2, 0, 20, -1.5), cub(5, 7, 4, 0.3, 0, 7, 3.5)] }, [
    part(facadeCyl(5.5, 40, 14, 2, 1.7), 0xffffff, 1, 0, 20, -1.5),
    part(facadeBox(10, 14, 8, 2, 1.7), 0xffffff, 1, 0, 7, 3.5),
    part(cyl(5.8, 5.8, 1.2, 14), 0xe63946, 0, 0, 40.6, -1.5),
    part(cyl(0.25, 0.25, 7, 4), 0xd0d0d0, 0, 0, 44.7, -1.5),
  ]),
  fachwerk: def({ name: 'Fachwerkhaus', ro: 4.3, points: 70, weight: 2, palette: [0xf6e7c8, 0xe9c9a0, 0xd9a07a, 0xf2d6b3, 0xc98b6b],
    colliders: () => [cub(2.5, 5.5, 3.5, 0.4)] }, (() => {
    const B = 0x5b3a29;
    const p = [part(box(5, 8, 7), 0xffffff, 1, 0, 4), part(gable(5.2, 4, 7.2), 0x9c3d2e, 0, 0, 8)];
    for (const y of [2.8, 5.4, 7.9]) p.push(part(box(5.05, 0.25, 0.1), B, 0, 0, y, -3.52));
    for (const x of [-2.4, -0.8, 0.8, 2.4]) p.push(part(box(0.25, 5.4, 0.1), B, 0, x, 5.4, -3.52));
    for (const [w, y] of [[4.2, 8.6], [3, 9.8], [1.8, 11]]) p.push(part(box(w, 1.2, 0.4), 0xffffff, 1, 0, y, -3.48)); // 8 cm vor der Giebelfläche (z = −3.6), sonst Z-Fighting
    p.push(part(box(1.2, 2, 0.1), B, 0, 0, 1, -3.52));
    return p;
  })()),
});
/** Stützstellen entlang einer Brücke (mit den Knickpunkten) */
function bridgeSamples(s: BridgeSpec, n: number) {
  const us = new Set<number>();
  for (let i = 0; i <= n; i++) us.add(+(-s.b + (2 * s.b * i) / n).toFixed(4));
  for (const k of [s.a, s.water]) if (k < s.b) { us.add(k); us.add(-k); }
  return [...us].sort((a, b) => a - b);
}

/** Streifen zwischen zwei Profilkurven, quer (z) auf depth extrudiert und bei z zentriert */
function profileBand(us: number[], f0: (u: number) => number, f1: (u: number) => number, depth: number, z = 0) {
  const pts: [number, number][] = [];
  for (const u of us) pts.push([u, f1(u)]);
  for (let i = us.length - 1; i >= 0; i--) pts.push([us[i], f0(us[i])]);
  const clean = pts.filter(([x, y], i) => {
    const [px, py] = pts[(i + pts.length - 1) % pts.length];
    return Math.abs(x - px) > 1e-4 || Math.abs(y - py) > 1e-4;
  });
  const sh = new THREE.Shape(clean.map(([x, y]) => new THREE.Vector2(x, y)));
  return new THREE.ExtrudeGeometry(sh, { depth, bevelEnabled: false, curveSegments: 1 }).translate(0, 0, z - depth / 2);
}

/** Brücke entlang x (gedreht wird beim Platzieren). Collider: konvexe Segmente des Profils. */
function bridgeType(name: string, s: BridgeSpec, o: {
  points: number; weight: number; palette: number[]; rail: number; road?: boolean; shops?: boolean;
}): ObjType {
  const us = bridgeSamples(s, 40);
  const top = (u: number) => deckTop(s, u), bot = (u: number) => deckBottom(s, u);
  const rt = Math.min(0.35, s.w * 0.14);
  const parts = [
    part(profileBand(us, bot, top, 2 * s.w), 0xffffff, 1),
    ...[-1, 1].map((k) => part(profileBand(us, top, (u) => top(u) + o.rail, rt, k * (s.w - rt / 2)), 0xf2ede2, 0)),
  ];
  if (o.road) {
    parts.push(part(profileBand(us, top, (u) => top(u) + 0.04, 9), 0x596070, 0));
    parts.push(part(profileBand(us, (u) => top(u) + 0.04, (u) => top(u) + 0.06, 0.25), 0xf4f1e8, 0));
  }
  if (o.shops) {
    // Ladenzeile mit Satteldach in der Mitte, Torbogen auf dem Scheitel
    const L = s.a * 2 - 1;
    parts.push(part(box(L, 2.4, 4), 0xf6efe0, 0, 0, s.H + 1.2));
    parts.push(part(gable(4.6, 1.4, L), 0xa85a3c, 0, 0, s.H + 2.4, 0, Math.PI / 2));
    parts.push(part(box(2.4, 4.6, 4.4), 0xf6efe0, 0, 0, s.H + 2.3));
    parts.push(part(gable(5, 1.3, 2.6), 0xa85a3c, 0, 0, s.H + 4.6, 0));
  }
  const cs = bridgeSamples(s, 14);
  return def({
    name, ro: s.b * 0.95, points: o.points, weight: o.weight, palette: o.palette, bridge: s,
    colliders: () => cs.slice(1).map((u1, i) => {
      const u0 = cs[i], p: number[] = [];
      for (const u of [u0, u1]) for (const z of [-s.w, s.w]) p.push(u, top(u), z, u, bot(u), z);
      return RAPIER.ColliderDesc.convexHull(new Float32Array(p))!.setDensity(0.3).setFriction(0.7);
    }),
  }, parts);
}

/** Brücken: Straßenbrücken über die Flüsse, Fußgängerbrücken in Venedig */
export const BRIDGES = {
  seine: bridgeType('Seinebrücke', { water: 11, a: 6.6, b: 20, H: 3.2, th: 0.55, w: 6.5 },
    { points: 1200, weight: 6, palette: [0xd9ccb0, 0xd2c4a6, 0xe0d5bd], rail: 0.9, road: true }),
  main: bridgeType('Mainbrücke', { water: 13, a: 7.5, b: 20, H: 3.2, th: 0.55, w: 6.5 },
    { points: 1300, weight: 6, palette: [0xb86f55, 0xad6a50, 0xc27a60], rail: 0.9, road: true }),
  rialto: bridgeType('Rialtobrücke', { water: 11, a: 6.6, b: 18, H: 5, th: 0.7, w: 5.5 },
    { points: 900, weight: 5, palette: [0xf1e9d8], rail: 0.9, shops: true }),
  steg: bridgeType('Brückchen', { water: 4.6, a: 2.6, b: 5.4, H: 2.3, th: 0.3, w: 1.3 },
    { points: 25, weight: 0.8, palette: [0xeadfca, 0xe2d2b4, 0xd9c7a6], rail: 0.55 }),
};

/** Typen der Sonderkarten (nach Object.assign typisiert) */
export const TX = T as typeof T & Record<'taxi' | 'boat' | 'gondola' | 'vaporetto' | 'litfass' | 'eiffel' | 'arc' | 'empire'
  | 'campanile' | 'basilica' | 'messeturm' | 'commerz' | 'maintower' | 'fachwerk', ObjType>;

/** Fenstertextur (eine Kachel = ein Fenster pro Etage) */
function windowTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, 64, 64);
  g.fillStyle = '#5d7fa8'; g.fillRect(12, 14, 40, 36);
  g.fillStyle = '#8fb3dc'; g.fillRect(12, 14, 40, 10);
  g.fillStyle = '#e8e8e8'; g.fillRect(10, 50, 44, 4);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  t.generateMipmaps = true;
  return t;
}

/**
 * Lambert-Material mit zwei Shader-Erweiterungen:
 *  - "tint": nur markierte Vertices werden mit der Instanzfarbe eingefärbt
 *  - Abdunkeln unterhalb des Bodens (Objekt fällt ins Loch)
 */
/** Bildschirmposition (px) + Radius des Spielerlochs: Objekte davor werden durchsichtig gerastert */
export const xray = { value: new THREE.Vector3(0, 0, 0) };

function objMaterial(map?: THREE.Texture): THREE.MeshLambertMaterial {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true, map: map ?? null });
  m.onBeforeCompile = (s) => {
    s.uniforms.uXray = xray;
    // fall (je Instanz): 1 = kippt/fällt gerade ins Loch -> nie durchsichtig
    s.vertexShader = 'attribute float tint;\nattribute float fall;\nvarying float vWY;\nvarying float vFall;\n' + s.vertexShader
      .replace('#include <color_vertex>', `
        vColor = vec4(1.0);
        #ifdef USE_COLOR
          vColor.rgb *= color.rgb;
        #endif
        #ifdef USE_INSTANCING_COLOR
          vColor.rgb *= mix(vec3(1.0), instanceColor.rgb, tint);
        #endif`)
      .replace('#include <project_vertex>', `#include <project_vertex>
        vec4 wpY = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          wpY = instanceMatrix * wpY;
        #endif
        vWY = (modelMatrix * wpY).y;
        vFall = fall;`);
    s.fragmentShader = 'uniform vec3 uXray;\nvarying float vWY;\nvarying float vFall;\n' + s.fragmentShader
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
        // nur ruhende, verdeckende Objekte rastern – was ins Loch kippt, bleibt massiv
        if (uXray.z > 0.0 && vWY > 1.2 && vFall < 0.5) {
          float xd = distance(gl_FragCoord.xy, uXray.xy);
          if (xd < uXray.z && mod(floor(gl_FragCoord.x) + floor(gl_FragCoord.y), 2.0) < 1.0) discard;
        }`)
      .replace('#include <dithering_fragment>', `#include <dithering_fragment>
        gl_FragColor.rgb *= clamp(1.0 - vWY / ${BLACK_Y.toFixed(2)}, 0.0, 1.0);`);
  };
  return m;
}

let _mats: { plain: THREE.Material; textured: THREE.Material } | null = null;
export function materials() {
  if (!_mats) _mats = { plain: objMaterial(), textured: objMaterial(windowTexture()) };
  return _mats;
}
