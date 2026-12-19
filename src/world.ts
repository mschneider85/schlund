import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-simd';
import { TYPES, materials, deckTop, deckSlope, BLACK_Y, type ObjType, type BridgeSpec } from './objects';
import { generateCity, ROAD_HW, type Mover, type Layout } from './city';
import { MAPS } from './maps';
import type { MapId } from './config';

// ---- Kollisionsgruppen (16 Bit Mitgliedschaft << 16 | 16 Bit Filter) ----
export const MAX_HOLES = 6;
const G_GROUND = 1 << 0;
const G_OBJ = 1 << 1;
export const gFall = (i: number) => 1 << (2 + 2 * i);
export const gPit = (i: number) => 1 << (3 + 2 * i);
export const groups = (member: number, filter: number) => ((member & 0xffff) << 16) | (filter & 0xffff);

let ALL_FALL = 0;
for (let i = 0; i < MAX_HOLES; i++) ALL_FALL |= gFall(i);
// fallende Objekte stoßen an Loch-Ring/Grube, aneinander und an die ruhenden Nachbarn (G_OBJ)
const groupsFalling = (i: number) => groups(gFall(i), gFall(i) | gPit(i) | G_OBJ);
/** ruhende Objekte in Lochnähe: feste Hindernisse für alles, was fällt */
const groupsProxy = groups(G_OBJ, ALL_FALL);

export interface Obj {
  /** Index in World.objs (gleich auf allen Geräten, da aus demselben Seed erzeugt) */
  idx: number;
  type: ObjType;
  inst: number;
  /** Physikkörper – existiert erst, sobald das Objekt in ein Loch kippt */
  body: RAPIER.RigidBody | null;
  alive: boolean;
  /** Index des Lochs, dem das Objekt gerade (physikalisch) zugeordnet ist, sonst -1 */
  falling: number;
  /** ganz unter der Bodenkante: kollidiert nicht mehr, fällt nur noch (spart den Großteil der Kontakte) */
  sunk?: boolean;
  /** Spielzeit, ab der swallow() das Objekt wieder auf Lochnähe prüft */
  chk?: number;
  mover?: Mover;
  /** Bewegungsmuster, das nach dem Deaktivieren wiederhergestellt wird */
  savedMover?: Mover;
  homeX: number; homeZ: number;
  x: number; y: number; z: number;
  /** Rotation (Quaternion) */
  q: THREE.Quaternion;
  vx: number; vz: number;
  dirty: boolean;
  /** Netz (Client): letzte vom Host empfangene Position + geschätzte Geschwindigkeit */
  net?: { x: number; z: number; vx: number; vz: number; at: number };
}

/** Brücke in der Welt: Objekt, Profil, Fahrbahnrichtung und Ursprungslage */
export interface Bridge { o: Obj; spec: BridgeSpec; axis: 'x' | 'z'; x: number; z: number }

/** Brücke trägt nur, solange sie unversehrt an ihrem Platz liegt */
const intact = (b: Bridge) => {
  const o = b.o;
  return o.alive && !o.body && Math.abs(o.x - b.x) < 0.5 && Math.abs(o.z - b.z) < 0.5 && Math.abs(o.y - o.type.hh) < 0.3;
};
/** Abstand entlang der Fahrbahn / quer dazu */
const along = (b: Bridge, x: number, z: number) => (b.axis === 'x' ? x - b.x : z - b.z);
const across = (b: Bridge, x: number, z: number) => (b.axis === 'x' ? z - b.z : x - b.x);
const _tilt = new THREE.Quaternion();
const _ax = new THREE.Vector3();

/** Wert im Mover-Paket für "bewegt sich beim Host gerade nicht" */
const NO_POS = 32767;
const POS_Q = 50;

const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _up = new THREE.Vector3(0, 1, 0);
const _q2 = new THREE.Quaternion();

/** Verkehrsteilnehmer nimmt die Fahrt nur wieder auf, wenn er noch (fast) auf seiner Spur steht */
function canResume(o: Obj, m: Mover) {
  if (m.kind === 'walk' && !m.axis) return true;
  const perp = m.axis === 'x' ? o.z : o.x;
  return Math.abs(perp - m.lane) < 0.8;
}

export class World {
  physics: RAPIER.World;
  objs: Obj[] = [];
  meshes: THREE.InstancedMesh[] = [];
  group = new THREE.Group();
  groundTex: THREE.CanvasTexture;
  /**
   * Vollständige Instanzdaten je Objektart (Index = Obj.inst). In die Meshes kommen davon pro Bild nur die
   * Instanzen im sichtbaren Ausschnitt (cull) – so zeichnet die GPU nicht immer die ganze Karte.
   */
  private master: { mat: Float32Array; col: Float32Array; fall: Float32Array; objs: Obj[] }[] = [];
  /** umgekippte, eingefrorene Objekte, die sich nach kurzer Zeit wieder aufrichten */
  private righting = new Map<Obj, number>();
  private time = 0;
  /** Objekte mit aktivem Physikkörper */
  active = new Set<Obj>();
  /** ruhende Objekte in Lochnähe mit kinematischem Kollisionskörper (damit nichts hindurchrutscht) */
  private proxies = new Map<Obj, RAPIER.RigidBody>();
  /** alle Objekte, die sich anfangs bewegen (Autos, Fußgänger) – feste Reihenfolge fürs Netz */
  movers: Obj[] = [];
  /** Auto -> alle Fahrzeuge derselben Spur */
  private lanes = new Map<Obj, Obj[]>();
  private laneGroups = new Map<string, Obj[]>();
  layout: Layout;
  bridges: Bridge[] = [];
  /** Landobjekt -> Brücken, die es auf seinem Weg betreten kann */
  private onWay = new Map<Obj, Bridge[]>();
  /** stehen nach dem Einsturz einer Brücke in der Luft – Game lässt sie fallen */
  stranded: Obj[] = [];
  /** im Wasser gelandete Landobjekte gehen langsam unter */
  private sinking = new Set<Obj>();

  constructor(readonly seed: number, readonly mapId: MapId) {
    this.physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    this.physics.timestep = 1 / 60;

    const { spawns, ground, layout } = generateCity(seed, MAPS[mapId] ?? MAPS.stadt);
    this.groundTex = ground;
    this.layout = layout;
    const HALF = layout.half;

    // Boden: ein großer Quader. Fallende Objekte ignorieren ihn per Kollisionsgruppe.
    const gb = this.physics.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -1, 0));
    this.physics.createCollider(
      RAPIER.ColliderDesc.cuboid(HALF + 30, 1, HALF + 30).setFriction(0.8).setCollisionGroups(groups(G_GROUND, G_OBJ)), gb);

    const counts = new Array(TYPES.length).fill(0);
    for (const s of spawns) counts[s.type.id]++;
    const mats = materials();
    for (const t of TYPES) {
      const mesh = new THREE.InstancedMesh(t.geo, t.textured ? mats.textured : mats.plain, Math.max(1, counts[t.id]));
      mesh.count = counts[t.id];
      mesh.visible = counts[t.id] > 0;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      // je Instanz: fällt gerade (dann keine Röntgen-Durchsicht)
      const n = Math.max(1, counts[t.id]);
      const fall = new THREE.InstancedBufferAttribute(new Float32Array(n), 1);
      fall.setUsage(THREE.DynamicDrawUsage);
      t.geo.setAttribute('fall', fall);
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
      mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
      this.master.push({ mat: new Float32Array(n * 16), col: new Float32Array(n * 3), fall: new Float32Array(n), objs: [] });
      this.meshes.push(mesh);
      this.group.add(mesh);
    }

    const used = new Array(TYPES.length).fill(0);
    const col = new THREE.Color();
    for (const s of spawns) {
      const t = s.type;
      const inst = used[t.id]++;
      this.objs.push({
        idx: this.objs.length, type: t, inst, body: null, alive: true, falling: -1, mover: s.mover,
        homeX: s.x, homeZ: s.z, x: s.x, y: t.hh, z: s.z, vx: 0, vz: 0,
        q: new THREE.Quaternion().setFromAxisAngle(_up, s.rot), dirty: true,
      });
      col.setHex(s.color).toArray(this.master[t.id].col, inst * 3);
      this.master[t.id].objs.push(this.objs[this.objs.length - 1]);
    }
    this.movers = this.objs.filter((o) => o.mover);
    // Fahrspuren einmalig gruppieren (Abstand zum Vordermann)
    const byLane = this.laneGroups;
    for (const o of this.movers) {
      const m = o.mover!;
      if (m.kind !== 'car') continue;
      const k = m.axis + m.lane;
      if (!byLane.has(k)) byLane.set(k, []);
      byLane.get(k)!.push(o);
      this.lanes.set(o, byLane.get(k)!);
    }
    this.bridges = layout.bridges.map(({ i, axis }) => {
      const o = this.objs[i];
      return { o, spec: o.type.bridge!, axis, x: o.x, z: o.z };
    });
    for (const o of this.objs) {
      const m = o.mover;
      if (!m || o.type.floats) continue;
      const way = this.bridges.filter((b) => m.axis
        ? b.axis === m.axis && Math.abs(m.lane - (m.axis === 'x' ? b.z : b.x)) < b.spec.w
        : Math.hypot(o.homeX - b.x, o.homeZ - b.z) < b.spec.b + 12);
      if (way.length) this.onWay.set(o, way);
      this.onDeck(o, m.kind === 'car' ? m : null);
    }
    this.collectObstacles();
    this.sync();
    this.cull(null);
  }

  /** Für frei laufende Fußgänger: feste Hindernisse in der Umgebung merken (Bäume, Bänke, Häuser …) */
  private collectObstacles() {
    const statics = this.objs.filter((o) => !o.mover);
    for (const w of this.objs) {
      const m = w.mover;
      if (!m || m.kind !== 'walk' || m.axis) continue;
      m.obs = [];
      for (const o of statics) {
        const d = Math.hypot(o.x - w.homeX, o.z - w.homeZ);
        // Bäume: nur der Stamm zählt (unter der Krone kann man durch)
        const r = o.type.name === 'Baum' ? 0.35 : Math.min(o.type.ro, 9);
        if (d < 9 + r) m.obs.push({ x: o.x, z: o.z, r, o });
      }
    }
  }

  /** Fahrbahnhöhe unter (x,z) – 0, wo keine unversehrte Brücke ist. _slope: Steigung dort (entlang der Brücke) */
  deckAt(x: number, z: number, list = this.bridges) {
    for (const b of list) {
      const u = along(b, x, z);
      if (Math.abs(u) >= b.spec.b || Math.abs(across(b, x, z)) >= b.spec.w || !intact(b)) continue;
      this.slope = deckSlope(b.spec, u); this.slopeAxis = b.axis;
      return deckTop(b.spec, u);
    }
    this.slope = 0;
    return 0;
  }
  private slope = 0;
  private slopeAxis: 'x' | 'z' = 'x';

  /** Bodenhöhe für ein Objekt (Schwerpunkt): auf Brücken höher, Wasserfahrzeuge bleiben unten */
  baseY(o: Obj) {
    return o.type.floats ? o.type.hh : o.type.hh + this.deckAt(o.x, o.z, this.onWay.get(o) ?? this.bridges);
  }

  /**
   * Landverkehr auf Brücken: Höhe (und bei Autos Neigung) nachführen. false = Brücke ist unter ihm weggebrochen,
   * das Objekt hängt in der Luft (kommt auf stranded und fällt).
   */
  private onDeck(o: Obj, car: Extract<Mover, { kind: 'car' }> | null, bob = 0) {
    const way = this.onWay.get(o);
    if (!way) { if (!car) o.y = o.type.hh + bob; return true; }
    const h = this.deckAt(o.x, o.z, way);
    if (h === 0 && o.y > o.type.hh + 0.25) { this.stranded.push(o); return false; }
    o.y = o.type.hh + h + bob;
    if (car && car.axis) {
      o.q.setFromAxisAngle(_up, (car.axis === 'x' ? 0 : -Math.PI / 2) + (car.dir < 0 ? Math.PI : 0));
      if (this.slope) {
        // Fahrbahnrichtung zur Steigung hin kippen: Achse = Richtung × oben
        _ax.set(this.slopeAxis === 'x' ? 0 : -1, 0, this.slopeAxis === 'x' ? 1 : 0);
        o.q.premultiply(_tilt.setFromAxisAngle(_ax, Math.atan(this.slope)));
      }
    }
    return true;
  }

  /** Steht (x,z) im Wasser (Fluss oder Kanal)? */
  inWater(x: number, z: number) {
    const L = this.layout;
    if (L.rivers.some((r) => Math.abs(z - r.z) < r.hw - 0.3)) return true;
    return L.canals && (L.vx.some((c) => Math.abs(x - c) < ROAD_HW - 0.3) || L.hz.some((c) => Math.abs(z - c) < ROAD_HW - 0.3));
  }

  /** Abgerissene Brücke vor einem Verkehrsteilnehmer: Abstand bis zur Haltelinie (Brückenfuß bzw. Ufer), sonst null */
  private brokenAhead(o: Obj, dir: number) {
    const way = this.onWay.get(o);
    if (!way) return null;
    for (const b of way) {
      if (intact(b)) continue;
      const u = along(b, o.x, o.z) * -dir; // > 0: Brückenmitte liegt voraus
      for (const edge of [b.spec.b + 1, b.spec.water + 1]) {
        const gap = u - edge;
        if (gap > -0.3) return gap;
      }
    }
    return null;
  }

  /**
   * Objekt kommt in die Nähe von Loch i: ab jetzt ein dynamischer Rapier-Körper, der nur noch
   * mit dem Bodenring und der Grube dieses Lochs kollidiert. Ob es hineinfällt, entscheidet die Physik.
   */
  activate(o: Obj, i: number) {
    this.dropProxy(o);
    this.sinking.delete(o);
    o.falling = i;
    o.sunk = false;
    if (o.mover) { o.savedMover = o.mover; o.mover = undefined; }
    const b = this.physics.createRigidBody(RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(o.x, o.y, o.z)
      .setRotation({ x: o.q.x, y: o.q.y, z: o.q.z, w: o.q.w })
      .setLinvel(o.vx * 0.5, 0, o.vz * 0.5)
      .setGravityScale(1.8)
      .setLinearDamping(0.6).setAngularDamping(0.4)
      .setCcdEnabled(o.type.ro < 0.5));
    for (const cd of o.type.colliders()) this.physics.createCollider(cd.setCollisionGroups(groupsFalling(i)), b);
    o.body = b;
    o.vx = o.vz = 0;
    this.setFall(o, 1);
    this.active.add(o);
    this.righting.delete(o);
  }

  /**
   * Sog: passende Objekte über bzw. an der Kante werden sanft zur Mitte und nach unten gezogen,
   * damit sie zügig über die Kante kippen statt auf dem Rand zu balancieren.
   */
  suction(holes: { x: number; z: number; r: number; alive: boolean }[], dt: number) {
    this.stepProxies();
    for (const o of this.active) {
      const h = holes[o.falling], b = o.body;
      if (!h || !h.alive || !b) continue;
      if (!o.sunk && o.y + o.type.reach < -0.3) {
        // seitlich Überstehendes verdeckt ab hier der Boden – Wände und Nachbarn sind egal
        o.sunk = true;
        for (let i = 0; i < b.numColliders(); i++) b.collider(i).setCollisionGroups(0);
        continue;
      }
      if (o.sunk) continue;
      const dx = h.x - o.x, dz = h.z - o.z, d = Math.hypot(dx, dz) || 1;
      if (d > h.r + o.type.ro * 0.6) continue;
      const m = b.mass();
      if (o.type.ro > h.r * 0.95) {
        // passt (noch) nicht: nur wackeln
        if (Math.random() < dt * 8) {
          const k = m * o.type.ro * 0.25;
          b.applyTorqueImpulse({ x: (Math.random() - 0.5) * k, y: 0, z: (Math.random() - 0.5) * k }, true);
        }
        continue;
      }
      const a = 7 * dt * m;
      b.applyImpulse({ x: (dx / d) * a, y: o.y > -0.5 ? -a * 0.8 : 0, z: (dz / d) * a }, true);
    }
  }

  /** Loch hat sich entfernt: Objekt wieder einfrieren (kostet dann keine Physik mehr) */
  deactivate(o: Obj) {
    const b = o.body;
    if (b) {
      const p = b.translation(), r = b.rotation();
      o.x = p.x; o.y = Math.max(p.y, 0.05); o.z = p.z;
      o.q.set(r.x, r.y, r.z, r.w);
      this.physics.removeRigidBody(b);
      o.body = null;
    }
    this.active.delete(o);
    o.falling = -1;
    o.dirty = true;
    this.setFall(o, 0);
    // aufrecht stehende Fußgänger/Autos fahren weiter, umgekippte stellen sich bald wieder auf
    const upright = _p.set(0, 1, 0).applyQuaternion(o.q).y > 0.97;
    if (!o.type.floats && !o.type.bridge && this.inWater(o.x, o.z) && this.deckAt(o.x, o.z) === 0) {
      // im Wasser gelandet (z. B. von einer eingestürzten Brücke): geht unter
      o.mover = o.savedMover = undefined;
      this.sinking.add(o);
    } else if (upright && o.savedMover && canResume(o, o.savedMover)) {
      o.mover = o.savedMover; o.savedMover = undefined;
      o.y = this.baseY(o);
    } else if (!upright || Math.abs(o.y - o.type.hh) > 0.2) {
      this.righting.set(o, this.time + 3.5);
    }
  }

  /** Objekt liegt nahe an einem Loch: als festes Hindernis in die Physik aufnehmen (bzw. wieder entfernen) */
  setNear(o: Obj, near: boolean) {
    const b = this.proxies.get(o);
    if (near && !b && !o.body && o.alive) {
      const nb = this.physics.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased()
        .setTranslation(o.x, o.y, o.z).setRotation({ x: o.q.x, y: o.q.y, z: o.q.z, w: o.q.w }));
      for (const cd of o.type.colliders()) this.physics.createCollider(cd.setCollisionGroups(groupsProxy), nb);
      this.proxies.set(o, nb);
    } else if (!near && b) this.dropProxy(o);
  }

  private dropProxy(o: Obj) {
    const b = this.proxies.get(o);
    if (b) { this.physics.removeRigidBody(b); this.proxies.delete(o); }
  }

  /** bewegte Hindernisse (Verkehr, sich aufrichtende Objekte) mitführen */
  private stepProxies() {
    for (const [o, b] of this.proxies) {
      if (!o.mover && !this.righting.has(o)) continue;
      b.setNextKinematicTranslation({ x: o.x, y: o.y, z: o.z });
      b.setNextKinematicRotation({ x: o.q.x, y: o.q.y, z: o.q.z, w: o.q.w });
    }
  }

  private setFall(o: Obj, v: number) {
    this.master[o.type.id].fall[o.inst] = v;
  }

  remove(o: Obj) {
    this.dropProxy(o);
    o.alive = false;
    if (o.body) { this.physics.removeRigidBody(o.body); o.body = null; }
    this.active.delete(o);
    this.sinking.delete(o);
  }

  /** Ampelphase: welche Achse hat Grün (null = alle rot, Räumzeit) */
  private green(t: number): 'x' | 'z' | null {
    const c = t % 16;
    return c < 6.5 ? 'x' : c < 8 ? null : c < 14.5 ? 'z' : null;
  }

  /** Verkehr & Fußgänger – reine JS-Kinematik, keine Physik nötig */
  updateMovers(dt: number, t: number) {
    this.time = t;
    this.stranded.length = 0;
    const green = this.green(t);
    const { half: HALF, vx, hz } = this.layout;
    for (const o of this.movers) {
      const m = o.mover;
      if (!o.alive || !m) continue;
      if (m.kind === 'car') {
        const along = m.axis === 'x' ? o.x : o.z;
        const half = o.type.ro * 0.9;
        let target = m.speed;
        // rote Ampel: vor der Haltelinie stehen bleiben (wer schon drüber ist, fährt weiter)
        if (green !== m.axis && !m.free) {
          for (const c of m.axis === 'x' ? vx : hz) {
            const gap = (c - along) * m.dir - (ROAD_HW + 1.6) - half;
            if (gap > -0.3 && gap < 7) { target = Math.min(target, Math.max(0, gap - 0.2) * 1.5); break; }
          }
        }
        // eingestürzte Brücke voraus: davor stehen bleiben
        const bg = o.type.floats ? null : this.brokenAhead(o, m.dir);
        if (bg !== null && bg < 7) target = Math.min(target, Math.max(0, bg - half - 0.2) * 1.5);
        // Abstand zum Vordermann
        for (const b of this.lanes.get(o)!) {
          if (b === o || !b.alive || !b.mover) continue;
          const ba = m.axis === 'x' ? b.x : b.z;
          const gap = (ba - along) * m.dir - half - b.type.ro * 0.9;
          if (gap > -0.5 && gap < 8) target = Math.min(target, Math.max(0, gap - 1.5) * 1.6);
        }
        const cur = m.cur ?? m.speed;
        m.cur = cur + Math.max(-14 * dt, Math.min(4 * dt, target - cur));
        const sp = m.dir * m.cur;
        if (m.axis === 'x') { o.vx = sp; o.vz = 0; o.z = m.lane; } else { o.vz = sp; o.vx = 0; o.x = m.lane; }
        o.x += o.vx * dt; o.z += o.vz * dt;
        if (m.hi !== undefined) {
          // Straße endet (Park bzw. Kartenrand): wenden
          if (m.dir > 0 ? along > m.hi : along < m.lo!) {
            // erst wenden, wenn auf der Gegenspur Platz ist – sonst am Straßenende warten
            if (this.canTurn(o, m)) this.uTurn(o, m);
            else { m.cur = 0; if (m.axis === 'x') o.x -= o.vx * dt; else o.z -= o.vz * dt; o.vx = o.vz = 0; }
          }
        } else if (m.dir > 0 ? along > HALF - 3 : along < -HALF + 3) {
          // am anderen Kartenende wieder einfahren – aber nicht auf ein dort stehendes Auto
          const to = -m.dir * (HALF - 3.5);
          const busy = this.lanes.get(o)!.some((b) => b !== o && b.alive && b.mover &&
            Math.abs((m.axis === 'x' ? b.x : b.z) - to) < (o.type.ro + b.type.ro) * 0.9 + 1.5);
          if (!busy) { if (m.axis === 'x') o.x = to; else o.z = to; }
          else { m.cur = 0; if (m.axis === 'x') o.x -= o.vx * dt; else o.z -= o.vz * dt; o.vx = o.vz = 0; }
        }
        if (!o.type.floats && !this.onDeck(o, m)) { o.x -= o.vx * dt; o.z -= o.vz * dt; o.vx = o.vz = 0; }
      } else {
        if (m.axis) {
          if (Math.random() < dt * 0.08) m.dir = (m.dir * -1) as 1 | -1;
          const along = m.axis === 'x' ? o.x : o.z;
          if (along > m.max) m.dir = -1; else if (along < m.min) m.dir = 1;
          // eingestürzte Brücke voraus: umkehren
          const bg = this.brokenAhead(o, m.dir);
          if (bg !== null && bg < 0.6) m.dir = (m.dir * -1) as 1 | -1;
          o.vx = m.axis === 'x' ? m.dir * m.speed : 0;
          o.vz = m.axis === 'x' ? 0 : m.dir * m.speed;
        } else {
          if (Math.random() < dt * 0.4) m.heading += (Math.random() - 0.5) * 2.5;
          const hx = o.homeX - o.x, hz = o.homeZ - o.z;
          if (hx * hx + hz * hz > 49) m.heading = Math.atan2(hx, hz);
          o.vx = Math.sin(m.heading) * m.speed; o.vz = Math.cos(m.heading) * m.speed;
          // Hindernis voraus? -> abdrehen statt hindurchlaufen
          const nx = o.x + o.vx * 0.4, nz = o.z + o.vz * 0.4;
          for (const ob of m.obs ?? []) {
            if (!(ob.o as Obj).alive || (ob.o as Obj).falling >= 0) continue;
            const r = ob.r + 0.3;
            if ((nx - ob.x) ** 2 + (nz - ob.z) ** 2 < r * r) {
              m.heading = Math.atan2(o.x - ob.x, o.z - ob.z) + (Math.random() - 0.5) * 1.6;
              o.vx = Math.sin(m.heading) * m.speed; o.vz = Math.cos(m.heading) * m.speed;
              break;
            }
          }
        }
        // frei Laufende: nicht ins Wasser (Fluss, Kanal) – umdrehen Richtung Zuhause
        if (!m.axis && this.inWater(o.x + o.vx * 0.5, o.z + o.vz * 0.5) && this.deckAt(o.x, o.z, this.onWay.get(o) ?? []) === 0) {
          m.heading = Math.atan2(o.homeX - o.x, o.homeZ - o.z);
          o.vx = Math.sin(m.heading) * m.speed; o.vz = Math.cos(m.heading) * m.speed;
        }
        o.x += o.vx * dt; o.z += o.vz * dt;
        // nicht über die Kaimauer ins Wasser laufen
        const lim = HALF - 0.8;
        if (Math.abs(o.x) > lim || Math.abs(o.z) > lim) {
          o.x = Math.max(-lim, Math.min(lim, o.x)); o.z = Math.max(-lim, Math.min(lim, o.z));
          m.heading = Math.atan2(o.homeX - o.x, o.homeZ - o.z);
        }
        // Watschelgang
        const yaw = Math.atan2(o.vx, o.vz) + Math.sin(t * 9 + o.inst) * 0.1;
        o.q.setFromAxisAngle(_up, yaw);
        if (!this.onDeck(o, null, Math.abs(Math.sin(t * 9 + o.inst)) * 0.06)) { o.x -= o.vx * dt; o.z -= o.vz * dt; }
      }
      o.dirty = true;
    }
    this.updateRighting(dt, t);
  }

  private canTurn(o: Obj, m: Extract<Mover, { kind: 'car' }>) {
    const lane = 2 * m.c! - m.lane, a = m.axis === 'x' ? o.x : o.z;
    for (const b of this.laneGroups.get(m.axis + lane) ?? []) {
      if (!b.alive || !b.mover) continue;
      if (Math.abs((m.axis === 'x' ? b.x : b.z) - a) < (o.type.ro + b.type.ro) * 0.9 + 1.5) return false;
    }
    return true;
  }

  /** Wenden: auf die Gegenspur wechseln und umdrehen */
  private uTurn(o: Obj, m: Extract<Mover, { kind: 'car' }>) {
    const old = this.lanes.get(o);
    if (old) old.splice(old.indexOf(o), 1);
    m.dir = (m.dir * -1) as 1 | -1;
    m.lane = 2 * m.c! - m.lane;
    m.cur = Math.min(m.cur ?? 0, 2);
    if (m.axis === 'x') o.z = m.lane; else o.x = m.lane;
    o.q.premultiply(_tilt.setFromAxisAngle(_up, Math.PI));
    const k = m.axis + m.lane;
    if (!this.laneGroups.has(k)) this.laneGroups.set(k, []);
    this.laneGroups.get(k)!.push(o);
    this.lanes.set(o, this.laneGroups.get(k)!);
  }

  // ---------- Netz ----------
  /** Host: Positionen aller gerade fahrenden/laufenden Objekte (Int16, 1/50 Einheit) */
  packMovers() {
    const a = new Int16Array(this.movers.length * 2);
    this.movers.forEach((o, i) => {
      const moving = o.alive && o.mover && !o.body;
      a[i * 2] = moving ? Math.round(o.x * POS_Q) : NO_POS;
      a[i * 2 + 1] = moving ? Math.round(o.z * POS_Q) : NO_POS;
    });
    return a;
  }

  /** Client: Mover-Paket vom Host übernehmen */
  applyMovers(a: Int16Array, now: number) {
    if (a.length !== this.movers.length * 2) return;
    this.movers.forEach((o, i) => {
      if (a[i * 2] === NO_POS) { o.net = undefined; return; }
      const x = a[i * 2] / POS_Q, z = a[i * 2 + 1] / POS_Q, n = o.net;
      if (n && now > n.at && Math.hypot(x - n.x, z - n.z) < 12) {
        const dt = Math.max(0.05, now - n.at);
        n.vx = (x - n.x) / dt; n.vz = (z - n.z) / dt; n.x = x; n.z = z; n.at = now;
      } else {
        o.net = { x, z, vx: 0, vz: 0, at: now };
        if (!o.body && o.mover) { o.x = x; o.z = z; } // Sprung (z. B. Auto am Kartenrand)
      }
    });
  }

  /** Client: Verkehr folgt dem Host (mit Extrapolation), statt selbst zu simulieren */
  stepNetMovers(dt: number, t: number, now: number) {
    this.time = t;
    this.stranded.length = 0;
    const k = 1 - Math.exp(-dt * 12);
    for (const o of this.movers) {
      const n = o.net, m = o.mover;
      if (!o.alive || !n || !m || o.body) continue;
      const age = Math.min(0.3, now - n.at);
      const ox = o.x, oz = o.z;
      o.x += (n.x + n.vx * age - o.x) * k;
      o.z += (n.z + n.vz * age - o.z) * k;
      if (m.kind === 'walk') {
        const vx = (o.x - ox) / dt, vz = (o.z - oz) / dt;
        if (vx * vx + vz * vz > 0.04) m.heading = Math.atan2(vx, vz);
        o.q.setFromAxisAngle(_up, m.heading + Math.sin(t * 9 + o.inst) * 0.1);
        o.y = o.type.hh + Math.abs(Math.sin(t * 9 + o.inst)) * 0.06;
        if (!this.onDeck(o, null, o.y - o.type.hh)) { o.x = ox; o.z = oz; }
      } else {
        // beim Host gewendet? (fährt entgegen der eigenen Richtung)
        const v = m.axis === 'x' ? n.vx : n.vz;
        if (m.hi !== undefined && v * m.dir < -0.5) { this.uTurn(o, m); o.x = n.x; o.z = n.z; }
        if (!o.type.floats && !this.onDeck(o, m)) { o.x = ox; o.z = oz; }
      }
      o.vx = n.vx; o.vz = n.vz;
      o.dirty = true;
    }
    this.updateRighting(dt, t);
  }

  /** Host-Wechsel: ab jetzt wieder selbst simulieren */
  resumeMovers() { for (const o of this.movers) o.net = undefined; }

  /** Bitmaske der gefressenen Objekte (für Spieler, die mitten in der Runde einsteigen) */
  deadMask() {
    const b = new Uint8Array(Math.ceil(this.objs.length / 8));
    for (const o of this.objs) if (!o.alive) b[o.idx >> 3] |= 1 << (o.idx & 7);
    return b;
  }

  applyDeadMask(b: Uint8Array) {
    let pts = 0;
    for (const o of this.objs) if (b[o.idx >> 3] & (1 << (o.idx & 7))) { if (o.alive) this.remove(o); pts += o.type.points; }
    return pts;
  }

  /** Umgekippte Objekte richten sich langsam wieder auf (mit kleinem Hüpfer) */
  updateRighting(dt: number, t: number) {
    this.time = t;
    for (const o of this.sinking) {
      if (!o.alive || o.body) { this.sinking.delete(o); continue; }
      o.y -= dt * 0.8;
      o.q.premultiply(_tilt.setFromAxisAngle(_ax.set(1, 0, 0.4).normalize(), dt * 0.25));
      o.dirty = true;
      if (o.y + o.type.reach < BLACK_Y) this.remove(o);
    }
    for (const [o, at] of this.righting) {
      if (!o.alive || o.body) { this.righting.delete(o); continue; }
      if (this.time < at) continue;
      // Gierwinkel aus der aktuellen Lage, dann Richtung aufrecht drehen
      const f = _p.set(1, 0, 0).applyQuaternion(o.q);
      const yaw = Math.hypot(f.x, f.z) > 0.3 ? Math.atan2(-f.z, f.x)
        : Math.atan2(_p.set(0, 0, 1).applyQuaternion(o.q).x, _p.z);
      const target = _q2.setFromAxisAngle(_up, yaw);
      const k = Math.min(1, dt * 6);
      o.q.slerp(target, k);
      const lift = Math.sin(Math.min(1, (this.time - at) * 2) * Math.PI) * 0.6;
      const base = this.baseY(o);
      o.y += (base + lift - o.y) * k;
      o.dirty = true;
      if (o.q.angleTo(target) < 0.02 && this.time - at > 0.6) {
        o.q.copy(target); o.y = base;
        this.righting.delete(o);
        if (o.savedMover && canResume(o, o.savedMover)) { o.mover = o.savedMover; o.savedMover = undefined; }
      }
    }
  }

  /** Physik -> Objektzustand -> Instanz-Matrizen */
  sync() {
    for (const o of this.active) {
      const b = o.body!;
      if (b.isSleeping()) continue;
      const p = b.translation(), r = b.rotation();
      o.x = p.x; o.y = p.y; o.z = p.z;
      o.q.set(r.x, r.y, r.z, r.w);
      o.dirty = true;
    }
    for (const o of this.objs) {
      if (!o.alive || !o.dirty) continue;
      o.dirty = false;
      _m.compose(_p.set(o.x, o.y, o.z), o.q, _s);
      _m.toArray(this.master[o.type.id].mat, o.inst * 16);
    }
  }

  /**
   * Sichtbaren Ausschnitt in die Meshes übernehmen (vor jedem Rendern). view = Bodenrechteck, das die Kamera
   * (inkl. Rand für hohe Gebäude und Schatten) sieht; null = ganze Karte. Hochgeladen wird nur der belegte Teil.
   */
  cull(view: { x0: number; z0: number; x1: number; z1: number } | null) {
    this.meshes.forEach((mesh, id) => {
      const M = this.master[id];
      if (!M.objs.length) return;
      const mat = mesh.instanceMatrix.array as Float32Array, col = mesh.instanceColor!.array as Float32Array;
      const fa = mesh.geometry.getAttribute('fall') as THREE.InstancedBufferAttribute, fall = fa.array as Float32Array;
      const ro = M.objs[0].type.ro;
      let k = 0;
      for (const o of M.objs) {
        if (!o.alive) continue;
        if (view && (o.x + ro < view.x0 || o.x - ro > view.x1 || o.z + ro < view.z0 || o.z - ro > view.z1)) continue;
        const i = o.inst;
        mat.set(M.mat.subarray(i * 16, i * 16 + 16), k * 16);
        col[k * 3] = M.col[i * 3]; col[k * 3 + 1] = M.col[i * 3 + 1]; col[k * 3 + 2] = M.col[i * 3 + 2];
        fall[k] = M.fall[i];
        k++;
      }
      mesh.count = k;
      mesh.visible = k > 0;
      if (!k) return;
      for (const [a, size] of [[mesh.instanceMatrix, 16], [mesh.instanceColor!, 3], [fa, 1]] as const) {
        a.clearUpdateRanges();
        a.addUpdateRange(0, k * size);
        a.needsUpdate = true;
      }
    });
  }

  dispose() {
    for (const m of this.meshes) m.dispose();
    this.groundTex.dispose();
    this.physics.free();
  }
}
