/**
 * Dhaka MRT Line-6 stations, official fares and pinned commute routes.
 *
 * Fares follow the published DMRT single-journey matrix for the 16 open
 * stations (৳20 minimum, ৳100 Uttara North <-> Motijheel) because the fare is
 * not a simple distance formula: Pallabi -> Agargaon is ৳30 while
 * Uttara North -> Agargaon is ৳60. A 10% smart-card discount applies to MRT
 * Pass and Rapid Pass, so the table stores the undiscounted base fare.
 */

export const MRT_MIN_FARE_BDT = 20;
export const MRT_MAX_FARE_BDT = 100;
export const MRT_PASS_DISCOUNT = 0.1;
export const MRT_MAX_SAVED_ROUTES = 3;

/**
 * Stations North -> South. `felicaCode` is the station code stored in FeliCa
 * tap history blocks on MRT Pass / Rapid Pass cards (10 Motijheel, 20
 * Secretariat ... 90 Uttara North); keep it in step with the station table
 * in ../androidapp/android/app/src/main/kotlin/dev/pages/walletplanner/MrtFelicaReader.kt.
 */
export const MRT_STATIONS = [
  { id: 'uttara_north', code: 'UN', en: 'Uttara North', bn: 'উত্তরা উত্তর', felicaCode: 90 },
  { id: 'uttara_center', code: 'UC', en: 'Uttara Center', bn: 'উত্তরা সেন্টার', felicaCode: 85 },
  { id: 'uttara_south', code: 'US', en: 'Uttara South', bn: 'উত্তরা দক্ষিণ', felicaCode: 80 },
  { id: 'pallabi', code: 'PB', en: 'Pallabi', bn: 'পল্লবী', felicaCode: 75 },
  { id: 'mirpur_11', code: 'M11', en: 'Mirpur 11', bn: 'মিরপুর ১১', felicaCode: 70 },
  { id: 'mirpur_10', code: 'M10', en: 'Mirpur 10', bn: 'মিরপুর ১০', felicaCode: 65 },
  { id: 'kazipara', code: 'KP', en: 'Kazipara', bn: 'কাজীপাড়া', felicaCode: 60 },
  { id: 'shewrapara', code: 'SW', en: 'Shewrapara', bn: 'শেওড়াপাড়া', felicaCode: 55 },
  { id: 'agargaon', code: 'AG', en: 'Agargaon', bn: 'আগারগাঁও', felicaCode: 50 },
  { id: 'bijoy_sarani', code: 'BS', en: 'Bijoy Sarani', bn: 'বিজয় সরণি', felicaCode: 45 },
  { id: 'farmgate', code: 'FG', en: 'Farmgate', bn: 'ফার্মগেট', felicaCode: 40 },
  { id: 'karwan_bazar', code: 'KB', en: 'Karwan Bazar', bn: 'কারওয়ান বাজার', felicaCode: 35 },
  { id: 'shahbagh', code: 'SB', en: 'Shahbagh', bn: 'শাহবাগ', felicaCode: 30 },
  { id: 'dhaka_university', code: 'DU', en: 'Dhaka University', bn: 'ঢাকা বিশ্ববিদ্যালয়', felicaCode: 25 },
  { id: 'secretariat', code: 'BD', en: 'Secretariat', bn: 'বাংলাদেশ সচিবালয়', felicaCode: 20 },
  { id: 'motijheel', code: 'MJ', en: 'Motijheel', bn: 'মতিঝিল', felicaCode: 10 },
];

/** Undiscounted base fare in whole BDT, in MRT_STATIONS order (symmetric). */
const FARE_TABLE = [
  [0, 20, 20, 30, 30, 40, 40, 50, 60, 60, 70, 80, 80, 90, 90, 100],
  [20, 0, 20, 20, 30, 30, 40, 40, 50, 60, 60, 70, 80, 80, 90, 90],
  [20, 20, 0, 20, 20, 30, 30, 40, 40, 50, 60, 60, 70, 70, 80, 90],
  [30, 20, 20, 0, 20, 20, 20, 30, 30, 40, 50, 50, 60, 60, 70, 80],
  [30, 30, 20, 20, 0, 20, 20, 20, 30, 40, 40, 50, 50, 60, 70, 70],
  [40, 30, 30, 20, 20, 0, 20, 20, 20, 30, 30, 40, 50, 50, 60, 60],
  [40, 40, 30, 20, 20, 20, 0, 20, 20, 20, 30, 40, 40, 50, 50, 60],
  [50, 40, 40, 30, 20, 20, 20, 0, 20, 20, 20, 30, 40, 40, 50, 50],
  [60, 50, 40, 30, 30, 20, 20, 20, 0, 20, 20, 20, 30, 30, 40, 50],
  [60, 60, 50, 40, 40, 30, 20, 20, 20, 0, 20, 20, 20, 30, 40, 40],
  [70, 60, 60, 50, 40, 30, 30, 20, 20, 20, 0, 20, 20, 20, 30, 30],
  [80, 70, 60, 50, 50, 40, 40, 30, 20, 20, 20, 0, 20, 20, 20, 30],
  [80, 80, 70, 60, 50, 50, 40, 40, 30, 20, 20, 20, 0, 20, 20, 20],
  [90, 80, 70, 60, 60, 50, 50, 40, 30, 30, 20, 20, 20, 0, 20, 20],
  [90, 90, 80, 70, 70, 60, 50, 50, 40, 40, 30, 20, 20, 20, 0, 20],
  [100, 90, 90, 80, 70, 60, 60, 50, 50, 40, 30, 30, 20, 20, 20, 0],
];

/** Station record for an id, or null when the id is unknown. */
export function getMrtStation(id) {
  return MRT_STATIONS.find((station) => station.id === id) || null;
}

/** Station record for a FeliCa station code from the native bridge, or null. */
export function getMrtStationByFelicaCode(code) {
  const text = typeof code === 'string' ? code.trim() : code;
  const numeric = typeof text === 'string'
    ? (/^0x/i.test(text) ? parseInt(text, 16) : parseInt(text, 10))
    : Number(text);
  if (!Number.isFinite(numeric)) return null;
  return MRT_STATIONS.find((station) => station.felicaCode === numeric) || null;
}

/** Alias used by the native scan contract: FeliCa station code -> station. */
export const stationByCode = getMrtStationByFelicaCode;

/** Station name in the current language, falling back to English. */
export function stationName(station, language = 'en') {
  if (!station) return '';
  return language === 'bn' ? station.bn : station.en;
}

/**
 * Fare for one journey in whole BDT.
 * `passDiscount` applies the 10% MRT Pass / Rapid Pass discount.
 */
export function calculateMrtFare(fromId, toId, { passDiscount = true } = {}) {
  const fromIndex = MRT_STATIONS.findIndex((station) => station.id === fromId);
  const toIndex = MRT_STATIONS.findIndex((station) => station.id === toId);
  if (fromIndex < 0 || toIndex < 0) {
    throw Object.assign(new Error(`Unknown MRT station: ${fromIndex < 0 ? fromId : toId}`), { code: 'unknown_station' });
  }
  const fromStation = MRT_STATIONS[fromIndex];
  const toStation = MRT_STATIONS[toIndex];
  // Same station still costs the minimum fare on DMRT; keep it explicit so a
  // caller can never get a zero-fare ride from a bad selector state.
  const baseBdt = fromIndex === toIndex ? MRT_MIN_FARE_BDT : FARE_TABLE[fromIndex][toIndex];
  const finalBdt = passDiscount ? Math.round(baseBdt * (1 - MRT_PASS_DISCOUNT)) : baseBdt;
  return { baseBdt, finalBdt, discountBdt: baseBdt - finalBdt, fromStation, toStation };
}

/* ------------------------------ Saved routes ----------------------------- */

function routesKey(userId) {
  return `wp_mrt_routes_${userId || 'guest'}`;
}

/** Up to MRT_MAX_SAVED_ROUTES pinned routes for one user. Never throws. */
export function getSavedMrtRoutes(userId) {
  try {
    const raw = localStorage.getItem(routesKey(userId));
    const list = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(list)) return [];
    return list
      .filter((route) => route && getMrtStation(route.fromId) && getMrtStation(route.toId))
      .slice(0, MRT_MAX_SAVED_ROUTES);
  } catch {
    return [];
  }
}

function writeRoutes(userId, list) {
  try {
    localStorage.setItem(routesKey(userId), JSON.stringify(list));
  } catch {
    // Private mode or full storage: routes simply stay for this session.
  }
  return list;
}

/**
 * Pin a route. The same From -> To pair is updated instead of added twice;
 * when a fourth route arrives the oldest one is dropped.
 */
export function saveMrtRoute(userId, fromId, toId) {
  if (!getMrtStation(fromId) || !getMrtStation(toId)) return getSavedMrtRoutes(userId);
  const existing = getSavedMrtRoutes(userId);
  const match = existing.find((route) => route.fromId === fromId && route.toId === toId);
  if (match) return existing;
  const route = {
    id: `r_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    fromId,
    toId,
    createdAt: Date.now(),
  };
  const next = [...existing, route].slice(-MRT_MAX_SAVED_ROUTES);
  return writeRoutes(userId, next);
}

/** Remove one pinned route and return the remaining list. */
export function removeMrtRoute(userId, routeId) {
  const next = getSavedMrtRoutes(userId).filter((route) => route.id !== routeId);
  return writeRoutes(userId, next);
}
