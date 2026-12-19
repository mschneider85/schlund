import { TX as T, BUILDINGS, HAUSSMANN, VENICE, SKY, BRIDGES } from './objects';
import { inside, type MapDef, type Block } from './city';
import type { MapId } from './config';

const thin = (b: Block, m = 25) => b.x1 - b.x0 < m || b.z1 - b.z0 < m;

/** Alle Karten sind gleich groß (284 × 284); die Straßenraster unterscheiden sich */
export const MAPS: Record<MapId, MapDef> = {
  stadt: {
    id: 'stadt', half: 142,
    vx: [-120, -80, -40, 0, 40, 80, 120],
    hz: [-120, -80, -40, 0, 40, 80, 120],
  },

  // Eiffelturm in der Mitte, dahinter das Marsfeld, Seine im Norden mit Trocadéro gegenüber
  paris: {
    id: 'paris', half: 142,
    vx: [-120, -80, -40, 40, 80, 120],
    hz: [-112, 40, 80, 120],
    rivers: [{ z: -62, hw: 11 }],
    colors: { base: '#9fcf74', city: '#e6dcc6', walk: '#ddd3c0', plaza: '#e9dcc0', path: '#e8d9b5', garden: '#8fd067' },
    buildings: () => HAUSSMANN,
    boats: [T.boat],
    bridge: BRIDGES.seine,
    extra: T.litfass,
    kind: (b, R) => {
      if (inside(b, 0, -8) || inside(b, 0, 60)) return 'garden';
      if (inside(b, -100, -8)) return 'plaza';
      if (inside(b, 0, -90)) return 'park';
      if (thin(b, 14)) return 'park';
      return R() < 0.9 ? 'city' : 'park';
    },
    fill: (b, f) => {
      if (inside(b, 0, -8)) {
        f.put(T.eiffel, 0, -8, 13.5, 0);
        // Alleen entlang der Längsseiten
        for (let z = b.z0 + 4; z < b.z1 - 3; z += 6) { f.place(T.tree, b.x0 + 4, z, 1.1); f.place(T.tree, b.x1 - 4, z, 1.1); }
        f.scatter(T.bush, 24, 0.6);
        f.scatter(T.bench, 10, 0.9);
        f.scatter(T.kiosk, 2, 1.8);
        f.wanderers(30);
        return true;
      }
      if (inside(b, -100, -8)) {
        f.put(T.arc, -100, -8, 5.5, Math.PI / 2);
        for (let a = 0; a < 12; a++) f.place(T.tree, -100 + Math.cos(a / 12 * Math.PI * 2) * 11, -8 + Math.sin(a / 12 * Math.PI * 2) * 11, 1.1);
        f.scatter(T.bench, 6, 0.9);
        f.wanderers(20);
        return true;
      }
      return false;
    },
    paint: (p) => {
      p.rect(-14, -22, 14, 6, '#e3d3ac');
      p.circle(-100, -8, 16, '#e3d3ac');
    },
  },

  // langgestreckte Blöcke, Hochhäuser, gelbe Taxis, Central Park, Art-déco-Turm
  manhattan: {
    id: 'manhattan', half: 142,
    vx: [-112, -56, 0, 56, 112],
    hz: [-128, -96, -64, -32, 0, 32, 64, 96, 128],
    colors: { city: '#d9d5cd', walk: '#cfcbc3', plaza: '#dcd6ca', road: '#4f5562' },
    // Central Park: keine Straßen hindurch, nur Wege
    noRoads: [{ x0: -49.5, z0: -121.5, x1: 49.5, z1: -38.5 }],
    car: (R) => (R() < 0.55 ? T.taxi : T.car),
    buildings: (b) => (b.downtown > 0.3 ? SKY : [...BUILDINGS.slice(2), ...SKY.slice(0, 2)]),
    kind: (b) => {
      if (Math.abs(b.cx) < 56 && b.cz > -128 && b.cz < -32) return 'park';
      if (inside(b, 28, 16)) return 'plaza';
      if (thin(b, 12)) return 'park';
      return 'city';
    },
    fill: (b, f) => {
      if (!inside(b, 28, 16)) return false;
      f.put(T.empire, 28, 16, 10.6, 0);
      f.scatter(T.tree, 6, 1.1);
      f.scatter(T.bench, 4, 0.9);
      f.wanderers(20);
      return true;
    },
  },

  // Kanäle statt Straßen, Gondeln und Vaporetti, Canal Grande, Markusplatz mit Campanile
  venedig: {
    id: 'venedig', half: 142,
    vx: [-104, -52, 0, 52, 104],
    hz: [-112, -62, -12, 84],
    rivers: [{ z: 40, hw: 11 }],
    canals: true,
    crowd: 2.5, // Touristenstadt: deutlich mehr Menschen auf Wegen, Plätzen und Brücken
    colors: {
      base: '#d6c8ab', city: '#e2d4b8', homes: '#d2c4a4', walk: '#dccfb3', curb: '#a89a80', quay: '#cbbd9f',
      water: '#3b8db5', plaza: '#e8dcc4', park: '#8cc46a', bridge: '#d9c9a8',
    },
    car: () => T.gondola,
    bus: T.gondola, // Vaporetti nur auf dem Canal Grande – unter die Stege passen sie nicht
    parked: T.gondola,
    boats: [T.vaporetto, T.gondola],
    steg: BRIDGES.steg,
    pedBridges: [{ x: -26, type: BRIDGES.rialto }],
    buildings: () => VENICE,
    kind: (b, R) => {
      if (inside(b, 26, 10) || inside(b, -26, 20) || inside(b, -26, 60)) return 'plaza';
      if (thin(b, 12)) return 'plaza';
      const r = R();
      return r < 0.18 ? 'plaza' : r < 0.24 ? 'park' : 'city';
    },
    fill: (b, f) => {
      // Rialtobrücke: Brückenfüße auf den Plätzen am Canal Grande freihalten
      if (inside(b, -26, 20)) { f.reserve(-26, 24, 8); return false; }
      if (inside(b, -26, 60)) { f.reserve(-26, 56, 8); return false; }
      if (!inside(b, 26, 10)) return false;
      f.put(T.basilica, 17, 3, 9.5, 0);
      f.put(T.campanile, 37, 17, 4.5, 0);
      f.scatter(T.bench, 4, 0.9);
      f.wanderers(40);
      return true;
    },
  },

  // Main mit Brücken, Skyline im Bankenviertel, Römerberg mit Fachwerk, Sachsenhausen im Süden
  frankfurt: {
    id: 'frankfurt', half: 142,
    vx: [-120, -80, -40, 0, 40, 80, 120],
    hz: [-120, -80, -40, 0, 32, 104],
    rivers: [{ z: 66, hw: 13 }],
    boats: [T.boat],
    bridge: BRIDGES.main,
    buildings: (b) => (b.cz < 0 && b.cz > -82 && Math.abs(b.cx) < 82 ? SKY : BUILDINGS),
    kind: (b, R) => {
      if (inside(b, -100, -60) || inside(b, 20, -20) || inside(b, -20, -60) || inside(b, -20, 16)) return 'plaza';
      if (b.cz > 36 && b.cz < 52) return 'park'; // Mainufer
      if (b.cz > 80 && b.cz < 100) return R() < 0.6 ? 'park' : 'homes'; // Museumsufer
      if (b.cz > 105) return R() < 0.75 ? 'homes' : 'park'; // Sachsenhausen
      if (b.cz < 0 && b.cz > -82 && Math.abs(b.cx) < 82) return 'city';
      return undefined;
    },
    fill: (b, f) => {
      const tower = ([[-100, -60, T.messeturm, 8.5], [20, -20, T.commerz, 9], [-20, -60, T.maintower, 8]] as const)
        .find(([x, z]) => inside(b, x, z));
      if (tower) {
        f.put(tower[2], tower[0], tower[1], tower[3], 0);
        f.scatter(T.tree, 6, 1.1);
        f.scatter(T.bench, 4, 0.9);
        f.scatter(T.kiosk, 1, 1.8);
        f.wanderers(16);
        return true;
      }
      if (inside(b, -20, 16)) {
        // Römerberg: Fachwerkzeile an der Nordseite, Giebel zum Platz
        for (let x = b.x0 + 3.2; x < b.x1 - 2.5; x += 5.3) f.put(T.fachwerk, x, b.z0 + 4.2, 3, Math.PI);
        f.scatter(T.kiosk, 1, 1.8);
        f.scatter(T.bench, 4, 0.9);
        f.wanderers(24);
        return true;
      }
      return false;
    },
  },
};
