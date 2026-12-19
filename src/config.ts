/** Leichtgewichtige Konstanten – ohne Three.js/Rapier, damit das Menü sofort startet */
export type Mode = 'battle' | 'solo';
export const MODE_NAMES: Record<Mode, string> = { battle: 'Battle', solo: 'Solo' };
export const SKINS = [0xff5caa, 0x4cc9f0, 0xffd250, 0x7bf06c, 0xb77cff, 0xff8a4c, 0xffffff];

/** Solo: Sterne ab diesem Anteil der Stadt */
export const STAR_STEPS = [0.5, 0.75, 0.95];
export const starsFor = (p: number) => STAR_STEPS.filter((s) => p >= s).length;

export function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

/** Karten – eine wird pro Runde zufällig gewählt; zum Testen fest per ?map=paris */
export const MAP_NAMES = { stadt: 'Stadt', paris: 'Paris', manhattan: 'Manhattan', venedig: 'Venedig', frankfurt: 'Frankfurt' } as const;
export type MapId = keyof typeof MAP_NAMES;
export const MAP_IDS = Object.keys(MAP_NAMES) as MapId[];
const MAP_ALIAS: Record<string, MapId> = { city: 'stadt', nyc: 'manhattan', newyork: 'manhattan', venice: 'venedig', venezia: 'venedig', ffm: 'frankfurt' };
/** gültige Karten-ID oder null */
export function mapId(v: unknown): MapId | null {
  const s = String(v ?? '').trim().toLowerCase();
  return (MAP_IDS as string[]).includes(s) ? (s as MapId) : MAP_ALIAS[s] ?? null;
}
/** per Link erzwungene Karte (?map=…) */
export const FORCED_MAP = mapId(new URLSearchParams(location.search).get('map'));
