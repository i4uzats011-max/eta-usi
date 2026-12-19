import mongoose, { Schema, Document } from 'mongoose';
import { createPgAwareModel } from '@/lib/pgModelAdapter';
import { isPostgresEnabled } from '@/lib/postgres';
import { SEA_PORT_DEFINITIONS, DRY_PORT_DEFINITIONS } from '@/lib/dateUtils';

export type DynamicPortType = 'SEA_PORT' | 'DRY_PORT';

export interface IDynamicPortEntry {
  portKey: string;              // Canonical key e.g. 'TUTICORIN', 'ICD_MORADABAD', 'KRISHNAPATNAM'
  displayName: string;          // Clean UI label e.g. 'Tuticorin Port', 'ICD Moradabad'
  shortName: string;            // Compact stepper label e.g. 'Tuticorin', 'ICD Moradabad'
  portType: DynamicPortType;    // 'SEA_PORT' (code ends in 1) | 'DRY_PORT' (code ends in 6)
  customsCode: string;          // Official INxxx1/INxxx6 code or provisional auto-derived code
  isProvisionalCode: boolean;   // false when confirmed by official EDI/BOE/seed; true when auto-derived from website name
  aliases: string[];            // Search tokens matched case-insensitively
  latitude: number | null;
  longitude: number | null;
  distanceFromDelhiKm: number;
  defaultShipUnloadToRailDays: number;
  discoveredFrom: string;       // e.g. 'HMM Website', 'FindTEU', 'LDB Gatishakti', 'BOE Document', 'Seed'
}

interface IPortRegistryDoc extends Document, IDynamicPortEntry {
  updatedAt: Date;
  createdAt: Date;
}

const PortRegistrySchema = new Schema<IPortRegistryDoc>(
  {
    portKey: { type: String, required: true, unique: true, index: true, trim: true },
    displayName: { type: String, required: true, trim: true },
    shortName: { type: String, required: true, trim: true },
    portType: { type: String, enum: ['SEA_PORT', 'DRY_PORT'], required: true, index: true },
    customsCode: { type: String, required: true, index: true, trim: true },
    isProvisionalCode: { type: Boolean, default: false },
    aliases: { type: [String], default: [] },
    latitude: { type: Number, default: null },
    longitude: { type: Number, default: null },
    distanceFromDelhiKm: { type: Number, default: 1150 },
    defaultShipUnloadToRailDays: { type: Number, default: 3 },
    discoveredFrom: { type: String, default: 'Auto-Discovery' },
  },
  { timestamps: true }
);

export const PortRegistry = createPgAwareModel(
  (mongoose.models.PortRegistry as mongoose.Model<IPortRegistryDoc>) ||
    mongoose.model<IPortRegistryDoc>('PortRegistry', PortRegistrySchema, 'port_registries'),
  'port_registries'
);

const DELHI_LAT = 28.6139;
const DELHI_LON = 77.2090;
const RAIL_CIRCUITY_FACTOR = 1.22; // Standard Indian Railways track-to-air distance ratio

// In-memory hot cache synchronized with MongoDB `port_registries` + built-in baseline seeds
const runtimePortMap = new Map<string, IDynamicPortEntry>();
let dbHydrated = false;
let hydratingPromise: Promise<void> | null = null;

function seedBaselinePortsIntoMemory() {
  if (runtimePortMap.size > 0) return;

  for (const [k, v] of Object.entries(SEA_PORT_DEFINITIONS)) {
    const shortName = v.label.replace(/\s*\(.*?\)\s*/g, '').replace(/\s*Port\s*$/i, '').trim();
    runtimePortMap.set(`SEA:${k}`, {
      portKey: `SEA:${k}`,
      displayName: v.label,
      shortName,
      portType: 'SEA_PORT',
      customsCode: v.customsCode,
      isProvisionalCode: false,
      aliases: [k.replace(/_/g, ' '), shortName.toUpperCase(), v.customsCode.toUpperCase()],
      latitude: null,
      longitude: null,
      distanceFromDelhiKm: v.distanceFromDelhiKm,
      defaultShipUnloadToRailDays: v.defaultShipUnloadToRailDays,
      discoveredFrom: 'Baseline Seed',
    });
  }

  for (const [k, v] of Object.entries(DRY_PORT_DEFINITIONS)) {
    if (k === 'DEFAULT_NCR') continue;
    const shortName = v.label.replace(/\s*\(.*?\)\s*/g, '').replace(/\/.*$/, '').trim();
    runtimePortMap.set(`DRY:${k}`, {
      portKey: `DRY:${k}`,
      displayName: v.label,
      shortName,
      portType: 'DRY_PORT',
      customsCode: v.customsCode,
      isProvisionalCode: false,
      aliases: [k.replace(/_/g, ' '), shortName.toUpperCase(), v.customsCode.toUpperCase()],
      latitude: null,
      longitude: null,
      distanceFromDelhiKm: v.distanceFromDelhiKm,
      defaultShipUnloadToRailDays: 0,
      discoveredFrom: 'Baseline Seed',
    });
  }
}

seedBaselinePortsIntoMemory();

export async function hydrateDynamicPortRegistry(): Promise<void> {
  seedBaselinePortsIntoMemory();
  if (dbHydrated) return;
  if (hydratingPromise) return hydratingPromise;
  if (!isPostgresEnabled() && mongoose.connection.readyState !== 1) return;

  hydratingPromise = (async () => {
    try {
      const docs = await PortRegistry.find({}).lean();
      for (const d of docs) {
        if (d?.portKey) {
          runtimePortMap.set(d.portKey, {
            portKey: d.portKey,
            displayName: d.displayName,
            shortName: d.shortName,
            portType: d.portType,
            customsCode: d.customsCode,
            isProvisionalCode: Boolean(d.isProvisionalCode),
            aliases: Array.isArray(d.aliases) ? d.aliases : [],
            latitude: d.latitude ?? null,
            longitude: d.longitude ?? null,
            distanceFromDelhiKm: Number(d.distanceFromDelhiKm) || 1150,
            defaultShipUnloadToRailDays: Number(d.defaultShipUnloadToRailDays) || 3,
            discoveredFrom: d.discoveredFrom || 'MongoDB Registry',
          });
        }
      }
      dbHydrated = true;
    } catch {
      // Non-fatal if DB not yet connected
    } finally {
      hydratingPromise = null;
    }
  })();

  return hydratingPromise;
}

export function estimateRailDistanceKmFromCoords(
  lat1: number,
  lon1: number,
  lat2: number = DELHI_LAT,
  lon2: number = DELHI_LON
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  const airKm = 2 * R * Math.asin(Math.sqrt(a));
  return Math.max(25, Math.round(airKm * RAIL_CIRCUITY_FACTOR));
}

function stripGenericPlaceholders(raw?: string): string {
  return String(raw || '')
    .replace(/Gateway\s+Sea\s+Port\s*\(?\s*Nhava\s*Sheva\s*\/\s*Mundra\s*\)?/gi, '')
    .replace(/Nhava\s*Sheva\s*\/\s*Mundra(?:\s*,\s*India)?/gi, '')
    .replace(/^\s*(?:India\s*Port|China\s*Port|Pending|In\s*Transit|N\/A|—|-)\s*$/gi, '')
    .trim();
}

function deriveProvisionalIndianCustomsCode(cityToken: string, portType: DynamicPortType): string {
  const letters = cityToken.replace(/[^A-Z]/gi, '').toUpperCase();
  // Consonant-priority 3-letter code similar to UN/LOCODE convention (e.g. MORADABAD -> MRD -> INMRD6, TUTICORIN -> TUT -> INTUT1)
  const consonants = letters[0] + letters.slice(1).replace(/[AEIOU]/g, '');
  const tri = (consonants.length >= 3 ? consonants.slice(0, 3) : letters.padEnd(3, 'X').slice(0, 3));
  return `IN${tri}${portType === 'DRY_PORT' ? '6' : '1'}`;
}

async function geocodeIndianPortCoordinates(queryText: string): Promise<{ lat: number; lon: number } | null> {
  try {
    const q = `${queryText}, India`;
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=in&q=${encodeURIComponent(q)}`;
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'CargoLogisticsTracker/2.0 (DynamicPortDiscovery)',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return null;
    const arr = await res.json().catch(() => null);
    if (Array.isArray(arr) && arr[0]?.lat && arr[0]?.lon) {
      const lat = parseFloat(arr[0].lat);
      const lon = parseFloat(arr[0].lon);
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        return { lat, lon };
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Synchronous lookup across all known + dynamically learned ports in memory.
 * Never fails on unseen ports: if not in memory yet, extracts explicit `INxxx1`/`INxxx6` code or constructs a clean dynamic port descriptor on the fly!
 */
export function lookupOrInferPortSync(
  rawText?: string,
  expectedType?: DynamicPortType
): IDynamicPortEntry | null {
  seedBaselinePortsIntoMemory();
  const cleaned = stripGenericPlaceholders(rawText);
  if (!cleaned) return null;
  const upper = cleaned.toUpperCase();

  // Ignore non-Indian origin ports (China / Singapore / Colombo / Malaysia transshipment hubs)
  if (
    /\b(CHINA|NINGBO|SHANGHAI|NANSHA|GUANGZHOU|YIWU|SHEKOU|YANTIAN|QINGDAO|XIAMEN|TIANJIN|SINGAPORE|COLOMBO|PORT\s*KLANG|TANJUNG\s*PELEPAS|JEBEL\s*ALI|BUSAN|HONG\s*KONG)\b/i.test(
      upper
    ) &&
    !/\bINDIA\b|\bICD\b|\bIN[A-Z]{3}[16]\b/i.test(upper)
  ) {
    return null;
  }

  // 1. Exact Customs Code match (`INxxx1` or `INxxx6`)
  const explicitCodeMatch = upper.match(/\b(IN[A-Z]{3}([146]))\b/);
  const explicitCode = explicitCodeMatch ? explicitCodeMatch[1] : '';
  if (explicitCode) {
    for (const entry of runtimePortMap.values()) {
      if (entry.customsCode.toUpperCase() === explicitCode) {
        return entry;
      }
    }
  }

  // 2. Alias / Name match in runtimePortMap (includes MongoDB learned ports + baseline seeds)
  for (const entry of runtimePortMap.values()) {
    if (expectedType && entry.portType !== expectedType) continue;
    for (const alias of entry.aliases) {
      if (alias.length >= 3 && upper.includes(alias.toUpperCase())) {
        return entry;
      }
    }
  }

  // 3. Brand-new unseen Indian Sea Port or Dry Port/ICD returned by Website / LDB / BOE!
  const inferredType: DynamicPortType =
    expectedType ||
    (explicitCodeMatch?.[2] === '6' || /\b(ICD|CFS|PFT|CONCOR|DRY\s*PORT|INLAND|RAIL\s*TERMINAL)\b/i.test(upper)
      ? 'DRY_PORT'
      : 'SEA_PORT');

  // Extract clean location city/terminal name (e.g. "TUTICORIN, INDIA" -> "Tuticorin", "ICD MORADABAD, INDIA" -> "ICD Moradabad")
  const primaryPart = cleaned
    .split(/➔|->|\|/)[0]
    .replace(/,\s*INDIA\b/gi, '')
    .replace(/\bCONTAINER\s+CORPORATION\s+OF\s+INDIA\s+LTD\.?,?\s*/gi, 'ICD ')
    .replace(/\bPVT\.?\s*LTD\.?\b|\bLIMITED\b|\bTERMINAL\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!primaryPart || primaryPart.length < 3) return null;

  const titleCased = primaryPart
    .split(' ')
    .map((w) => (/^(ICD|CFS|PFT|JNPT|ACTL|TKD|PPG)$/i.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()))
    .join(' ')
    .trim();

  const shortName =
    inferredType === 'DRY_PORT'
      ? /^ICD\b/i.test(titleCased)
        ? titleCased
        : `ICD ${titleCased}`
      : titleCased.replace(/\s*Port\s*$/i, '').trim();

  const displayName = inferredType === 'DRY_PORT' ? shortName : `${shortName} Port`;
  const cityToken = shortName.replace(/^ICD\s+/i, '').trim();
  const customsCode = explicitCode || deriveProvisionalIndianCustomsCode(cityToken, inferredType);
  const isProvisionalCode = !explicitCode;
  const canonicalSlug = cityToken.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');
  if (!canonicalSlug) return null;

  return {
    portKey: `${inferredType === 'DRY_PORT' ? 'DRY' : 'SEA'}:${canonicalSlug}`,
    displayName,
    shortName,
    portType: inferredType,
    customsCode,
    isProvisionalCode,
    aliases: Array.from(new Set([cityToken.toUpperCase(), shortName.toUpperCase(), customsCode.toUpperCase()])),
    latitude: null,
    longitude: null,
    distanceFromDelhiKm: inferredType === 'DRY_PORT' ? 250 : 1450,
    defaultShipUnloadToRailDays: inferredType === 'SEA_PORT' ? 3 : 0,
    discoveredFrom: 'Live Website Auto-Inference',
  };
}

/**
 * Asynchronous self-learning discovery & MongoDB persistence:
 * When a carrier website (HMM/FindTEU/MSC/COSCO/etc.), LDB Gatishakti (`orgLatitude`/`orgLongitude`),
 * or BOE document returns a port that is NOT hardcoded and NOT yet in `port_registries`,
 * automatically geocodes its coordinates, computes rail distance from Delhi, caches it in memory,
 * and saves it permanently in MongoDB `port_registries`!
 */
export async function discoverAndPersistPortIfUnknown(params: {
  rawLocationText?: string;
  expectedType?: DynamicPortType;
  explicitCustomsCode?: string;
  latitude?: number | null;
  longitude?: number | null;
  discoveredFrom: string;
}): Promise<IDynamicPortEntry | null> {
  await hydrateDynamicPortRegistry();
  const combined = [params.rawLocationText || '', params.explicitCustomsCode || ''].filter(Boolean).join(' ').trim();
  const inferred = lookupOrInferPortSync(combined, params.expectedType);
  if (!inferred) return null;

  // If already a known confirmed port in memory and no new official EDI code or GPS coordinates arrived, return fast
  const existing = runtimePortMap.get(inferred.portKey);
  const hasNewOfficialCode = Boolean(
    params.explicitCustomsCode &&
      /^IN[A-Z]{3}[146]$/i.test(params.explicitCustomsCode.trim()) &&
      existing?.isProvisionalCode
  );
  const hasNewCoords = Boolean(
    params.latitude && params.longitude && existing && (existing.latitude === null || existing.longitude === null)
  );
  if (existing && !existing.isProvisionalCode && !hasNewCoords && existing.discoveredFrom !== 'Live Website Auto-Inference') {
    return existing;
  }
  if (existing && existing.discoveredFrom !== 'Live Website Auto-Inference' && !hasNewOfficialCode && !hasNewCoords) {
    return existing;
  }

  let lat = params.latitude ?? existing?.latitude ?? null;
  let lon = params.longitude ?? existing?.longitude ?? null;
  if (lat === null || lon === null) {
    const geo = await geocodeIndianPortCoordinates(inferred.shortName.replace(/^ICD\s+/i, ''));
    if (geo) {
      lat = geo.lat;
      lon = geo.lon;
    }
  }

  const distanceFromDelhiKm =
    lat !== null && lon !== null
      ? estimateRailDistanceKmFromCoords(lat, lon, DELHI_LAT, DELHI_LON)
      : existing?.distanceFromDelhiKm ?? inferred.distanceFromDelhiKm;

  const finalCode =
    params.explicitCustomsCode && /^IN[A-Z]{3}[146]$/i.test(params.explicitCustomsCode.trim())
      ? params.explicitCustomsCode.trim().toUpperCase()
      : existing && !existing.isProvisionalCode
      ? existing.customsCode
      : inferred.customsCode;

  const finalEntry: IDynamicPortEntry = {
    ...inferred,
    customsCode: finalCode,
    isProvisionalCode:
      params.explicitCustomsCode && /^IN[A-Z]{3}[146]$/i.test(params.explicitCustomsCode.trim())
        ? false
        : existing
        ? existing.isProvisionalCode
        : inferred.isProvisionalCode,
    aliases: Array.from(new Set([...(existing?.aliases || []), ...inferred.aliases, finalCode])),
    latitude: lat,
    longitude: lon,
    distanceFromDelhiKm,
    discoveredFrom: params.discoveredFrom,
  };

  runtimePortMap.set(finalEntry.portKey, finalEntry);

  if (isPostgresEnabled() || mongoose.connection.readyState === 1) {
    await PortRegistry.findOneAndUpdate(
      { portKey: finalEntry.portKey },
      { $set: finalEntry },
      { upsert: true, new: true }
    ).catch(() => null);
  }

  return finalEntry;
}
