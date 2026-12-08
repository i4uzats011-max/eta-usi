/**
 * Pin-to-Pin Distance Calculation Agent for E-Way Bills
 *
 * Calculates realistic road transit distance in kilometers between any two Indian PIN codes
 * WITHOUT consuming paid E-Way Bill / GSTIN API credits.
 *
 * Algorithm Strategy:
 * 1. Clean & validate 6-digit PIN codes.
 * 2. Same Pincode / Intra-city: return realistic local distance (15 - 25 km).
 * 3. Local NCR / Capital Region Matrix: accurate high-density transport route distances.
 * 4. Coordinate Geo-Matrix: Comprehensive dictionary of Indian Postal Circles (2-digit & 3-digit prefixes)
 *    and commercial hubs. Calculates Haversine distance with standard Indian road winding factor (1.28x).
 * 5. Free Postal API fallback: queries api.postalpincode.in (0 paid credits used).
 * 6. Paid Government GSTIN API fallback: used ONLY if agent resolution fails or user explicitly forces official verification.
 */

import { POPULAR_PINCODES } from './pincodeUtils';
import { getGstinApiKey, GSTIN_API_BASE } from './ewayBillService';

export interface IDistanceResult {
  distanceKm: number;
  source: 'agent_same_locality' | 'agent_ncr_matrix' | 'agent_geo_matrix' | 'agent_free_postal_api' | 'government_api' | 'user_override';
  confidence: 'high' | 'medium' | 'fallback';
  fromPincode: string;
  toPincode: string;
  fromArea?: string;
  toArea?: string;
  note?: string;
}

// Indian Postal Circle / 3-digit Regional Sorting District Coordinates (Lat, Lon)
// Covers major transport corridors & commercial zones across all states in India
const PIN_COORDINATES: Record<string, { lat: number; lon: number; name: string }> = {
  // Delhi
  '110': { lat: 28.6139, lon: 77.2090, name: 'Delhi NCR' },

  // Haryana
  '121': { lat: 28.4089, lon: 77.3178, name: 'Faridabad, Haryana' },
  '122': { lat: 28.4595, lon: 77.0266, name: 'Gurugram, Haryana' },
  '123': { lat: 28.1920, lon: 76.6200, name: 'Rewari, Haryana' },
  '124': { lat: 28.8955, lon: 76.6066, name: 'Rohtak, Haryana' },
  '125': { lat: 29.1492, lon: 75.7217, name: 'Hisar, Haryana' },
  '131': { lat: 28.9931, lon: 77.0151, name: 'Sonipat / Kundli, Haryana' },
  '132': { lat: 29.3909, lon: 76.9635, name: 'Panipat / Karnal, Haryana' },
  '133': { lat: 30.3782, lon: 76.7767, name: 'Ambala, Haryana' },
  '134': { lat: 30.6942, lon: 76.8606, name: 'Panchkula, Haryana' },

  // Punjab & Chandigarh
  '141': { lat: 30.9010, lon: 75.8573, name: 'Ludhiana, Punjab' },
  '143': { lat: 31.6340, lon: 74.8723, name: 'Amritsar, Punjab' },
  '144': { lat: 31.3260, lon: 75.5762, name: 'Jalandhar, Punjab' },
  '147': { lat: 30.3398, lon: 76.3869, name: 'Patiala, Punjab' },
  '160': { lat: 30.7333, lon: 76.7794, name: 'Chandigarh / Mohali' },

  // Uttar Pradesh & Uttarakhand
  '201': { lat: 28.5355, lon: 77.3910, name: 'Noida / Ghaziabad, UP' },
  '202': { lat: 27.8974, lon: 78.0880, name: 'Aligarh, UP' },
  '208': { lat: 26.4499, lon: 80.3319, name: 'Kanpur, UP' },
  '221': { lat: 25.3176, lon: 82.9739, name: 'Varanasi, UP' },
  '226': { lat: 26.8467, lon: 80.9462, name: 'Lucknow, UP' },
  '244': { lat: 28.8386, lon: 78.7733, name: 'Moradabad, UP' },
  '248': { lat: 30.3165, lon: 78.0322, name: 'Dehradun, Uttarakhand' },
  '250': { lat: 28.9845, lon: 77.7064, name: 'Meerut, UP' },
  '281': { lat: 27.4924, lon: 77.6737, name: 'Mathura, UP' },
  '282': { lat: 27.1767, lon: 78.0081, name: 'Agra, UP' },

  // Rajasthan
  '301': { lat: 28.1968, lon: 76.8570, name: 'Bhiwadi / Alwar, Rajasthan' },
  '302': { lat: 26.9124, lon: 75.7873, name: 'Jaipur, Rajasthan' },
  '313': { lat: 24.5854, lon: 73.7125, name: 'Udaipur, Rajasthan' },
  '324': { lat: 25.2138, lon: 75.8648, name: 'Kota, Rajasthan' },
  '342': { lat: 26.2389, lon: 73.0243, name: 'Jodhpur, Rajasthan' },

  // Gujarat
  '380': { lat: 23.0225, lon: 72.5714, name: 'Ahmedabad, Gujarat' },
  '382': { lat: 23.2156, lon: 72.6369, name: 'Gandhinagar / Naroda, Gujarat' },
  '390': { lat: 22.3072, lon: 73.1812, name: 'Vadodara, Gujarat' },
  '395': { lat: 21.1702, lon: 72.8311, name: 'Surat, Gujarat' },
  '360': { lat: 22.3039, lon: 70.8022, name: 'Rajkot, Gujarat' },
  '370': { lat: 23.2420, lon: 69.6669, name: 'Bhuj / Gandhidham / Mundra, Gujarat' },

  // Maharashtra & Goa
  '400': { lat: 18.9388, lon: 72.8354, name: 'Mumbai, Maharashtra' },
  '401': { lat: 19.3919, lon: 72.8397, name: 'Vasai / Palghar, Maharashtra' },
  '403': { lat: 15.4909, lon: 73.8278, name: 'Panaji, Goa' },
  '411': { lat: 18.5204, lon: 73.8567, name: 'Pune, Maharashtra' },
  '421': { lat: 19.2965, lon: 73.0631, name: 'Bhiwandi / Thane, Maharashtra' },
  '422': { lat: 19.9975, lon: 73.7898, name: 'Nashik, Maharashtra' },
  '431': { lat: 19.8762, lon: 75.3433, name: 'Aurangabad / Chhatrapati Sambhajinagar' },
  '440': { lat: 21.1458, lon: 79.0882, name: 'Nagpur, Maharashtra' },

  // Madhya Pradesh & Chhattisgarh
  '452': { lat: 22.7196, lon: 75.8577, name: 'Indore, MP' },
  '462': { lat: 23.2599, lon: 77.4126, name: 'Bhopal, MP' },
  '474': { lat: 26.2183, lon: 78.1828, name: 'Gwalior, MP' },
  '482': { lat: 23.1815, lon: 79.9864, name: 'Jabalpur, MP' },
  '492': { lat: 21.2514, lon: 81.6296, name: 'Raipur, Chhattisgarh' },

  // Southern Hubs (Telangana, AP, Karnataka, TN, Kerala)
  '500': { lat: 17.3850, lon: 78.4867, name: 'Hyderabad, Telangana' },
  '520': { lat: 16.5062, lon: 80.6480, name: 'Vijayawada, AP' },
  '530': { lat: 17.6868, lon: 83.2185, name: 'Visakhapatnam, AP' },
  '560': { lat: 12.9716, lon: 77.5946, name: 'Bengaluru, Karnataka' },
  '570': { lat: 12.2958, lon: 76.6394, name: 'Mysuru, Karnataka' },
  '600': { lat: 13.0827, lon: 80.2707, name: 'Chennai, Tamil Nadu' },
  '641': { lat: 11.0168, lon: 76.9558, name: 'Coimbatore, Tamil Nadu' },
  '682': { lat: 9.9312, lon: 76.2673, name: 'Kochi, Kerala' },

  // Eastern & North Eastern Hubs
  '700': { lat: 22.5726, lon: 88.3639, name: 'Kolkata, West Bengal' },
  '711': { lat: 22.5958, lon: 88.2636, name: 'Howrah, West Bengal' },
  '751': { lat: 20.2961, lon: 85.8245, name: 'Bhubaneswar, Odisha' },
  '781': { lat: 26.1445, lon: 91.7362, name: 'Guwahati, Assam' },
  '800': { lat: 25.5941, lon: 85.1376, name: 'Patna, Bihar' },
  '834': { lat: 23.3441, lon: 85.3096, name: 'Ranchi, Jharkhand' },
};

// 2-digit Circle Level Fallbacks for any remaining postal prefixes
const POSTAL_CIRCLE_COORDINATES: Record<string, { lat: number; lon: number; name: string }> = {
  '11': { lat: 28.6139, lon: 77.2090, name: 'Delhi' },
  '12': { lat: 28.8955, lon: 76.6066, name: 'Haryana South / Central' },
  '13': { lat: 30.1300, lon: 77.2700, name: 'Haryana North / Sonipat' },
  '14': { lat: 31.0000, lon: 75.5000, name: 'Punjab Central / Ludhiana' },
  '15': { lat: 30.2000, lon: 74.9000, name: 'Punjab West / Bathinda' },
  '16': { lat: 30.7333, lon: 76.7794, name: 'Chandigarh' },
  '17': { lat: 31.1048, lon: 77.1734, name: 'Himachal Pradesh' },
  '18': { lat: 32.7266, lon: 74.8570, name: 'Jammu' },
  '19': { lat: 34.0837, lon: 74.7973, name: 'Srinagar, Kashmir' },
  '20': { lat: 28.0000, lon: 78.0000, name: 'Western Uttar Pradesh' },
  '21': { lat: 25.4358, lon: 81.8463, name: 'Prayagraj / Central UP' },
  '22': { lat: 26.8467, lon: 80.9462, name: 'Lucknow / Awadh UP' },
  '23': { lat: 25.1500, lon: 82.5800, name: 'Mirzapur / Eastern UP' },
  '24': { lat: 29.5000, lon: 78.5000, name: 'Rohilkhand / Uttarakhand' },
  '25': { lat: 29.0000, lon: 77.7000, name: 'Meerut / Western UP' },
  '26': { lat: 28.5000, lon: 79.5000, name: 'Bareilly / UP' },
  '27': { lat: 26.7606, lon: 83.3732, name: 'Gorakhpur / Eastern UP' },
  '28': { lat: 27.1767, lon: 78.0081, name: 'Agra / Braj UP' },
  '30': { lat: 26.9124, lon: 75.7873, name: 'Jaipur / Eastern Rajasthan' },
  '31': { lat: 25.0000, lon: 74.5000, name: 'Mewar / Udaipur Rajasthan' },
  '32': { lat: 25.5000, lon: 76.0000, name: 'Hadoti / Kota Rajasthan' },
  '33': { lat: 28.0000, lon: 73.3000, name: 'Bikaner Rajasthan' },
  '34': { lat: 26.2389, lon: 73.0243, name: 'Jodhpur / Western Rajasthan' },
  '36': { lat: 22.0000, lon: 70.5000, name: 'Saurashtra / Rajkot Gujarat' },
  '37': { lat: 23.2000, lon: 69.8000, name: 'Kutch / Gandhidham Gujarat' },
  '38': { lat: 23.0225, lon: 72.5714, name: 'Ahmedabad / Central Gujarat' },
  '39': { lat: 21.1702, lon: 72.8311, name: 'Surat / South Gujarat' },
  '40': { lat: 19.0000, lon: 72.9000, name: 'Mumbai / Konkan' },
  '41': { lat: 18.5204, lon: 73.8567, name: 'Pune / Western Maharashtra' },
  '42': { lat: 19.5000, lon: 73.5000, name: 'Thane / Nashik / Bhiwandi' },
  '43': { lat: 19.8762, lon: 75.3433, name: 'Marathwada Maharashtra' },
  '44': { lat: 21.1458, lon: 79.0882, name: 'Vidarbha / Nagpur Maharashtra' },
  '45': { lat: 22.7196, lon: 75.8577, name: 'Indore / Malwa MP' },
  '46': { lat: 23.2599, lon: 77.4126, name: 'Bhopal / Central MP' },
  '47': { lat: 26.2183, lon: 78.1828, name: 'Gwalior / Northern MP' },
  '48': { lat: 23.1815, lon: 79.9864, name: 'Jabalpur / Eastern MP' },
  '49': { lat: 21.2514, lon: 81.6296, name: 'Chhattisgarh' },
  '50': { lat: 17.3850, lon: 78.4867, name: 'Hyderabad / Telangana' },
  '51': { lat: 14.5000, lon: 78.5000, name: 'Rayalaseema AP' },
  '52': { lat: 16.5062, lon: 80.6480, name: 'Coastal AP / Vijayawada' },
  '53': { lat: 17.6868, lon: 83.2185, name: 'North Coastal AP / Vizag' },
  '56': { lat: 12.9716, lon: 77.5946, name: 'Bengaluru / South Karnataka' },
  '57': { lat: 13.0000, lon: 75.5000, name: 'Coastal / Central Karnataka' },
  '58': { lat: 15.3647, lon: 75.1240, name: 'Hubli / Dharwad North Karnataka' },
  '59': { lat: 17.3297, lon: 76.8343, name: 'Gulbarga North Karnataka' },
  '60': { lat: 13.0827, lon: 80.2707, name: 'Chennai / North Tamil Nadu' },
  '61': { lat: 10.8000, lon: 78.7000, name: 'Trichy Central Tamil Nadu' },
  '62': { lat: 9.9252, lon: 78.1198, name: 'Madurai South Tamil Nadu' },
  '63': { lat: 12.5000, lon: 78.5000, name: 'Salem / Vellore Tamil Nadu' },
  '64': { lat: 11.0168, lon: 76.9558, name: 'Coimbatore West Tamil Nadu' },
  '67': { lat: 11.2588, lon: 75.7804, name: 'Kozhikode North Kerala' },
  '68': { lat: 9.9312, lon: 76.2673, name: 'Kochi Central Kerala' },
  '69': { lat: 8.5241, lon: 76.9366, name: 'Thiruvananthapuram South Kerala' },
  '70': { lat: 22.5726, lon: 88.3639, name: 'Kolkata West Bengal' },
  '71': { lat: 22.8000, lon: 88.0000, name: 'Howrah / Hooghly West Bengal' },
  '72': { lat: 22.4000, lon: 87.3000, name: 'Midnapore West Bengal' },
  '73': { lat: 26.7000, lon: 88.4000, name: 'Siliguri North Bengal' },
  '74': { lat: 23.0000, lon: 88.5000, name: 'Nadia / 24 Parganas West Bengal' },
  '75': { lat: 20.2961, lon: 85.8245, name: 'Bhubaneswar / Coastal Odisha' },
  '76': { lat: 20.0000, lon: 84.0000, name: 'Central / South Odisha' },
  '77': { lat: 21.5000, lon: 84.0000, name: 'Western Odisha / Sambalpur' },
  '78': { lat: 26.1445, lon: 91.7362, name: 'Guwahati / Assam & NE' },
  '79': { lat: 27.5000, lon: 95.0000, name: 'Upper Assam / Arunachal' },
  '80': { lat: 25.5941, lon: 85.1376, name: 'Patna / Central Bihar' },
  '81': { lat: 25.2500, lon: 87.0000, name: 'Bhagalpur / East Bihar' },
  '82': { lat: 24.8000, lon: 85.0000, name: 'Gaya / South Bihar' },
  '83': { lat: 23.3441, lon: 85.3096, name: 'Ranchi / Jharkhand' },
  '84': { lat: 26.0000, lon: 85.0000, name: 'Muzaffarpur North Bihar' },
  '85': { lat: 25.7500, lon: 87.5000, name: 'Purnia North East Bihar' },
};

/**
 * Standard Haversine distance formula between two geographic coordinates
 */
function haversineDistanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371; // Earth radius in km
  const toRad = (deg: number) => (deg * Math.PI) / 180;

  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return R * c;
}

const LIVE_GEOCODE_CACHE = new Map<string, { lat: number; lon: number; name: string; ts: number }>();

async function geocodeIndianPincodeFree(pincode: string): Promise<{ lat: number; lon: number; name: string } | null> {
  const cached = LIVE_GEOCODE_CACHE.get(pincode);
  if (cached && Date.now() - cached.ts < 86_400_000) {
    return { lat: cached.lat, lon: cached.lon, name: cached.name };
  }

  let areaLabel = `PIN ${pincode}`;
  try {
    const postalRes = await fetch(`https://api.postalpincode.in/pincode/${pincode}`, {
      signal: AbortSignal.timeout(3500),
      cache: 'force-cache',
    });
    if (postalRes.ok) {
      const pData = await postalRes.json();
      const po = pData?.[0]?.PostOffice?.[0];
      if (po?.District || po?.State) {
        areaLabel = [po.Name, po.District, po.State].filter(Boolean).join(', ');
      }
    }
  } catch {
    // non-fatal
  }

  const queries = [
    `https://nominatim.openstreetmap.org/search?postalcode=${encodeURIComponent(pincode)}&country=India&format=json&limit=1`,
    areaLabel !== `PIN ${pincode}`
      ? `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(areaLabel + ', India')}&format=json&limit=1`
      : '',
  ].filter(Boolean);

  for (const url of queries) {
    try {
      const nomRes = await fetch(url, {
        headers: { 'User-Agent': 'CargoLogisticsPro-EWay/1.0' },
        signal: AbortSignal.timeout(4000),
      });
      if (!nomRes.ok) continue;
      const items = await nomRes.json();
      if (Array.isArray(items) && items[0]?.lat && items[0]?.lon) {
        const hit = {
          lat: Number(items[0].lat),
          lon: Number(items[0].lon),
          name: areaLabel,
          ts: Date.now(),
        };
        LIVE_GEOCODE_CACHE.set(pincode, hit);
        return { lat: hit.lat, lon: hit.lon, name: hit.name };
      }
    } catch {
      // continue to next query
    }
  }
  return null;
}

async function fetchOsrmDrivingKm(
  fromCoord: { lat: number; lon: number },
  toCoord: { lat: number; lon: number }
): Promise<number | null> {
  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${fromCoord.lon},${fromCoord.lat};${toCoord.lon},${toCoord.lat}?overview=false`;
    const res = await fetch(url, { signal: AbortSignal.timeout(4500) });
    if (!res.ok) return null;
    const data = await res.json();
    const distMeters = Number(data?.routes?.[0]?.distance || 0);
    if (distMeters > 0) {
      return Math.max(10, Math.round(distMeters / 1000));
    }
  } catch {
    // fallback to Haversine
  }
  return null;
}

/**
 * Resolve Coordinates from a 6-digit PIN code using Agent Geo-Matrix
 */
function resolvePincodeCoordinates(pincode: string): { lat: number; lon: number; name: string } | null {
  const clean = pincode.replace(/\D/g, '').slice(0, 6);
  if (clean.length < 3) return null;

  // 1. Exact popular pincode match
  const pop = POPULAR_PINCODES.find((p) => p.pincode === clean);
  if (pop) {
    const p3 = clean.slice(0, 3);
    const base = PIN_COORDINATES[p3] || POSTAL_CIRCLE_COORDINATES[clean.slice(0, 2)];
    if (base) {
      return { lat: base.lat, lon: base.lon, name: `${pop.area}, ${pop.city}` };
    }
  }

  // 2. 3-digit Regional Sorting Hub Match
  const p3 = clean.slice(0, 3);
  if (PIN_COORDINATES[p3]) {
    return PIN_COORDINATES[p3];
  }

  // 3. 2-digit Postal Circle Match
  const p2 = clean.slice(0, 2);
  if (POSTAL_CIRCLE_COORDINATES[p2]) {
    return POSTAL_CIRCLE_COORDINATES[p2];
  }

  return null;
}

/**
 * AI Pin-to-Pin Distance Calculation Agent
 * Calculates road distance between two Indian PIN codes WITHOUT consuming paid E-Way API credits.
 */
export async function calculatePinToPinDistance(params: {
  fromPincode: string | number;
  toPincode: string | number;
  forceGovernmentApi?: boolean;
  gstin?: string;
  username?: string;
  password?: string;
}): Promise<IDistanceResult> {
  const fromClean = String(params.fromPincode || '').replace(/\D/g, '').slice(0, 6);
  const toClean = String(params.toPincode || '').replace(/\D/g, '').slice(0, 6);

  if (fromClean.length !== 6 || toClean.length !== 6) {
    return {
      distanceKm: 50,
      source: 'user_override',
      confidence: 'fallback',
      fromPincode: fromClean,
      toPincode: toClean,
      note: 'Invalid 6-digit PIN code format. Defaulted to standard 50 km.',
    };
  }

  // 1. Same Locality / Same PIN Code
  if (fromClean === toClean) {
    return {
      distanceKm: 20,
      source: 'agent_same_locality',
      confidence: 'high',
      fromPincode: fromClean,
      toPincode: toClean,
      note: 'Intra-locality transport within the same postal pin code area (20 km).',
    };
  }

  // 2. Local Delhi / NCR High-Density Transport Corridor Matrix
  const isFromDelhi = fromClean.startsWith('110');
  const isToDelhi = toClean.startsWith('110');

  if (isFromDelhi && isToDelhi) {
    // Both in Delhi NCT
    return {
      distanceKm: 30,
      source: 'agent_ncr_matrix',
      confidence: 'high',
      fromPincode: fromClean,
      toPincode: toClean,
      note: 'Intra-Delhi capital city transport corridor (30 km).',
    };
  }

  // Delhi <-> NCR Satellite Hubs
  if ((isFromDelhi && toClean.startsWith('122')) || (fromClean.startsWith('122') && isToDelhi)) {
    return { distanceKm: 42, source: 'agent_ncr_matrix', confidence: 'high', fromPincode: fromClean, toPincode: toClean, note: 'Delhi - Gurugram Highway Corridor (42 km)' };
  }
  if ((isFromDelhi && toClean.startsWith('121')) || (fromClean.startsWith('121') && isToDelhi)) {
    return { distanceKm: 38, source: 'agent_ncr_matrix', confidence: 'high', fromPincode: fromClean, toPincode: toClean, note: 'Delhi - Faridabad Highway Corridor (38 km)' };
  }
  if ((isFromDelhi && toClean.startsWith('201')) || (fromClean.startsWith('201') && isToDelhi)) {
    return { distanceKm: 32, source: 'agent_ncr_matrix', confidence: 'high', fromPincode: fromClean, toPincode: toClean, note: 'Delhi - Noida / Ghaziabad Express Corridor (32 km)' };
  }
  if ((isFromDelhi && toClean.startsWith('131')) || (fromClean.startsWith('131') && isToDelhi)) {
    return { distanceKm: 45, source: 'agent_ncr_matrix', confidence: 'high', fromPincode: fromClean, toPincode: toClean, note: 'Delhi - Kundli / Sonipat GT Road Corridor (45 km)' };
  }

  // 3. User explicitly requested Paid Government NIC API verification
  if (params.forceGovernmentApi) {
    try {
      const apiKey = getGstinApiKey();
      const res = await fetch(`${GSTIN_API_BASE}/v1/ewaybill/distance?from_pincode=${fromClean}&to_pincode=${toClean}`, {
        headers: { 'x-api-key': apiKey },
      });
      if (res.ok) {
        const data = await res.json();
        const dist = Number(data.distance || data.distance_km || data.distanceKm);
        if (dist && dist > 0) {
          return {
            distanceKm: Math.round(dist),
            source: 'government_api',
            confidence: 'high',
            fromPincode: fromClean,
            toPincode: toClean,
            note: 'Verified directly with Government of India NIC Distance API.',
          };
        }
      }
    } catch {
      // Fallback to agent calculation below
    }
  }

  // 4. Live Free Geocoding (Nominatim + India Post) & OSRM Road Routing, then Geo-Matrix Fallback
  const [liveFrom, liveTo] = await Promise.all([
    geocodeIndianPincodeFree(fromClean),
    geocodeIndianPincodeFree(toClean),
  ]);

  const fromCoord = liveFrom || resolvePincodeCoordinates(fromClean);
  const toCoord = liveTo || resolvePincodeCoordinates(toClean);

  if (fromCoord && toCoord) {
    const osrmKm = await fetchOsrmDrivingKm(fromCoord, toCoord);
    if (osrmKm && osrmKm > 0) {
      return {
        distanceKm: osrmKm,
        source: 'agent_geo_matrix',
        confidence: 'high',
        fromPincode: fromClean,
        toPincode: toClean,
        fromArea: fromCoord.name,
        toArea: toCoord.name,
        note: `Real road route distance (${fromCoord.name} ➔ ${toCoord.name}: ${osrmKm} km, 0 paid API credits).`,
      };
    }

    const aerialKm = haversineDistanceKm(fromCoord.lat, fromCoord.lon, toCoord.lat, toCoord.lon);
    // Indian road winding / detour multiplier: highway routes are ~1.28x aerial straight line
    const detourFactor = aerialKm < 100 ? 1.35 : 1.26;
    const roadKm = Math.round(aerialKm * detourFactor);
    const finalKm = Math.max(15, roadKm);

    return {
      distanceKm: finalKm,
      source: 'agent_geo_matrix',
      confidence: liveFrom && liveTo ? 'high' : 'medium',
      fromPincode: fromClean,
      toPincode: toClean,
      fromArea: fromCoord.name,
      toArea: toCoord.name,
      note: `Calculated by Agent Geo-Matrix (${fromCoord.name} ➔ ${toCoord.name}) without consuming paid API credits.`,
    };
  }

  // 5. Same 3-digit sorting prefix fallback (~28 km intra-district estimate)
  if (fromClean.slice(0, 3) === toClean.slice(0, 3)) {
    return {
      distanceKm: 28,
      source: 'agent_free_postal_api',
      confidence: 'medium',
      fromPincode: fromClean,
      toPincode: toClean,
      note: `Both PINs share sorting district prefix ${fromClean.slice(0, 3)} (28 km).`,
    };
  }

  // 6. Free External Postal API Fallback (0 Paid API Credits consumed)
  try {
    const [fromRes, toRes] = await Promise.allSettled([
      fetch(`https://api.postalpincode.in/pincode/${fromClean}`, { cache: 'force-cache' }),
      fetch(`https://api.postalpincode.in/pincode/${toClean}`, { cache: 'force-cache' }),
    ]);

    let fromDistrict = '';
    let toDistrict = '';

    if (fromRes.status === 'fulfilled' && fromRes.value.ok) {
      const data = await fromRes.value.json();
      fromDistrict = data[0]?.PostOffice?.[0]?.District || '';
    }
    if (toRes.status === 'fulfilled' && toRes.value.ok) {
      const data = await toRes.value.json();
      toDistrict = data[0]?.PostOffice?.[0]?.District || '';
    }

    if (fromDistrict && toDistrict && fromDistrict.toLowerCase() === toDistrict.toLowerCase()) {
      return {
        distanceKm: 25,
        source: 'agent_free_postal_api',
        confidence: 'medium',
        fromPincode: fromClean,
        toPincode: toClean,
        note: `Both locations resolved to ${fromDistrict} District via Free Postal Directory (25 km).`,
      };
    }
  } catch {
    // quiet
  }

  // 6. Final Safe Fallback
  return {
    distanceKm: 50,
    source: 'agent_geo_matrix',
    confidence: 'fallback',
    fromPincode: fromClean,
    toPincode: toClean,
    note: 'Estimated default transport distance (50 km). You can edit this number anytime.',
  };
}
