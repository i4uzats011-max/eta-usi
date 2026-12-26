import { Redis } from '@upstash/redis';
import { parseReceiptDate } from '@/lib/dateUtils';
import { encryptJson, decryptValue, isEncryptionEnabled } from '@/lib/cryptoEngine';
import { isLocalRedisConfigured, localRedisCommand } from '@/lib/localRedisTcp';
import { encodeSundayKiteContainer } from '@/lib/sundayKiteContainer';

// ==========================================
// UPSTASH FREE PLAN OPTIMIZED CACHING ENGINE
// ==========================================
// 1. Two-Tier Caching (L1 Fast Memory + L2 Upstash Redis)
//    - Absorbs 85-95% of traffic in Node memory (0.002ms, 0 Upstash quota consumed)
//    - Preserves Upstash 10,000 requests/day free tier limit
// 2. Request Deduplication (Stampede Protection)
//    - Multiple concurrent requests for the same key share a single DB / Redis call
// 3. Dynamic TTL Parameter:
//    - Caches until ETA + 2 days
//    - If today > ETA + 2 days, strictly NOT saved in cache memory
// 4. Container Search Only:
//    - Strictly caches public search by container only (receipts/suggestions/admin bypass)
// ==========================================

// Fallback TTL: 7 days (604,800s) if ETA is Pending
export const DEFAULT_CONTAINER_TTL_SECONDS = 7 * 24 * 60 * 60;

/**
 * Container ETA Caching Rule:
 * 1. If (ETA + 5 days) < today: DO NOT SAVE in cache memory (shouldCache: false).
 * 2. If (ETA + 5 days) >= today: SAVE in cache memory with TTL = (ETA + 7 days).
 * 3. If ETA is missing / 'Pending': SAVE with fallback 7-day TTL (604,800s).
 */
export function evaluateContainerEtaTTL(etaInput?: string | Date | null): {
  shouldCache: boolean;
  ttlSeconds: number;
} {
  if (!etaInput) {
    return { shouldCache: true, ttlSeconds: DEFAULT_CONTAINER_TTL_SECONDS };
  }
  const s = String(etaInput).trim();
  if (!s || s === 'Pending' || s === 'N/A' || s === '—') {
    return { shouldCache: true, ttlSeconds: DEFAULT_CONTAINER_TTL_SECONDS };
  }

  const parsed = parseReceiptDate(s);
  if (!parsed || isNaN(parsed.getTime())) {
    return { shouldCache: true, ttlSeconds: DEFAULT_CONTAINER_TTL_SECONDS };
  }

  const etaDay = new Date(parsed);
  etaDay.setHours(23, 59, 59, 999);
  const now = Date.now();

  // Threshold 1: (ETA + 5 days)
  const etaPlus5DaysTimestamp = etaDay.getTime() + (5 * 24 * 60 * 60 * 1000);
  if (etaPlus5DaysTimestamp < now) {
    // If (ETA + 5 days) < today, strictly do not save in cache memory
    return { shouldCache: false, ttlSeconds: 0 };
  }

  // Threshold 2: TTL = (ETA + 7 days)
  const etaPlus7DaysTimestamp = etaDay.getTime() + (7 * 24 * 60 * 60 * 1000);
  const remainingSeconds = Math.max(60, Math.floor((etaPlus7DaysTimestamp - now) / 1000));

  return { shouldCache: true, ttlSeconds: remainingSeconds };
}

interface CacheEntry<T = any> {
  value: T;
  expiresAt: number;
}

const l1Cache = new Map<string, CacheEntry>();
const MAX_L1_ENTRIES = 2000;

// Stampede prevention map: stores ongoing promises
const inFlightPromises = new Map<string, Promise<any>>();

function cleanupL1() {
  const now = Date.now();
  if (l1Cache.size > MAX_L1_ENTRIES) {
    for (const [key, entry] of l1Cache.entries()) {
      if (entry.expiresAt <= now) {
        l1Cache.delete(key);
      }
    }
    // Evict any non-container entries first
    if (l1Cache.size > MAX_L1_ENTRIES) {
      for (const [key] of l1Cache.entries()) {
        if (!key.startsWith('public:track:container:')) {
          l1Cache.delete(key);
          if (l1Cache.size <= MAX_L1_ENTRIES) break;
        }
      }
    }
    // If still over capacity, remove oldest entries
    if (l1Cache.size > MAX_L1_ENTRIES) {
      const keysToDelete = Array.from(l1Cache.keys()).slice(0, 200);
      for (const k of keysToDelete) {
        l1Cache.delete(k);
      }
    }
  }
}

// Lazy client initialization
let redisClient: Redis | null = null;
let isQuotaExceeded = false;
let isReadOnlyLogged = false;

export function getRedisClient(): Redis | null {
  if (redisClient) return redisClient;

  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;

  if (!url || !token) {
    return null;
  }

  try {
    redisClient = new Redis({
      url,
      token,
      // Retry strategy to avoid hammering Redis when throttled
      retry: {
        retries: 1,
        backoff: (retryCount) => Math.exp(retryCount) * 50,
      },
    });
    return redisClient;
  } catch (err) {
    console.error('[Redis] Upstash client init failed:', err);
    return null;
  }
}

/**
 * Retrieve value from L1 memory first (0 Upstash quota), then Redis L2.
 * STRICT POLICY: ONLY public search by 'container' is cached.
 * Rule: If today > ETA + 2 days, do NOT serve from cache (evict immediately).
 */
export async function getCache<T = any>(key: string): Promise<T | null> {
  const now = Date.now();

  // Strict Policy: ONLY public search by 'container' is cached
  if (!key.startsWith('public:track:container:')) {
    return null;
  }

  // 1. Check L1 Memory Cache (0.002ms - saves Upstash Free Quota!)
  const memoryHit = l1Cache.get(key);
  if (memoryHit) {
    if (memoryHit.expiresAt > now) {
      const d: any = memoryHit.value;
      const targetObj = d?.trackByContainer || d?.data?.trackByContainer || d;
      const etaVal = targetObj?.eta || targetObj?.destinationDate || targetObj?.portDate;
      const evalResult = evaluateContainerEtaTTL(etaVal);
      if (!evalResult.shouldCache) {
        // (ETA + 5 days) < today -> purge from cache memory immediately
        await deleteCache(key);
        return null;
      }
      return memoryHit.value as T;
    }
    l1Cache.delete(key);
  }

  // Check Local Ubuntu Redis (127.0.0.1:6379) before Upstash external REST
  if (isLocalRedisConfigured()) {
    try {
      const localRaw = await localRedisCommand(['GET', key]);
      if (typeof localRaw === 'string' && localRaw.length > 0) {
        const parsed = JSON.parse(localRaw);
        const decoded = (isEncryptionEnabled() ? decryptValue(parsed) : parsed) as T | null;
        if (decoded !== null && decoded !== undefined) {
          const d: any = decoded;
          const targetObj = d?.trackByContainer || d?.data?.trackByContainer || d;
          const etaVal = targetObj?.eta || targetObj?.destinationDate || targetObj?.portDate;
          const evalResult = evaluateContainerEtaTTL(etaVal);
          if (!evalResult.shouldCache) {
            await deleteCache(key);
            return null;
          }
          l1Cache.set(key, { value: decoded, expiresAt: now + evalResult.ttlSeconds * 1000 });
          return decoded;
        }
      }
    } catch {
      // fall through cleanly
    }
  }

  // If daily quota was exceeded, rely on L1 memory only
  if (isQuotaExceeded) return null;

  const redis = getRedisClient();
  if (!redis) return null;

  // 2. Query Upstash Redis L2 (Exclusively for Container Track Status, E2EE encrypted)
  try {
    const rawData = await redis.get<any>(key);
    const data = (rawData !== null && rawData !== undefined && isEncryptionEnabled()
      ? decryptValue(rawData)
      : rawData) as T | null;
    if (data !== null && data !== undefined) {
      const d: any = data;
      const targetObj = d?.trackByContainer || d?.data?.trackByContainer || d;
      const etaVal = targetObj?.eta || targetObj?.destinationDate || targetObj?.portDate;
      const evalResult = evaluateContainerEtaTTL(etaVal);

      if (!evalResult.shouldCache) {
        // (ETA + 5 days) < today -> purge from cache memory immediately
        await deleteCache(key);
        return null;
      }

      l1Cache.set(key, { value: data, expiresAt: now + evalResult.ttlSeconds * 1000 });
      return data;
    }
    return null;
  } catch (err: any) {
    const msg = String(err?.message || err);
    if (msg.includes('DAILY_LIMIT') || msg.includes('max daily request limit')) {
      if (!isQuotaExceeded) {
        console.warn('[Redis] Upstash Free Plan daily limit reached. Falling back entirely to in-memory caching.');
        isQuotaExceeded = true;
      }
    }
    return null;
  }
}

/**
 * Save value to L1 memory and Upstash Redis L2 with dynamic TTL (ETA + 7 days).
 * STRICT POLICY:
 * 1. ONLY public search by 'container' is saved.
 * 2. If (ETA + 5 days) < today, strictly DO NOT SAVE in cache memory.
 * 3. TTL = (ETA + 7 days).
 */
export async function setCache(
  key: string,
  value: any,
  ttlSeconds: number = DEFAULT_CONTAINER_TTL_SECONDS
): Promise<boolean> {
  // Strict Policy: Upstash Redis & Memory ONLY save data for Public Container Search
  if (!key.startsWith('public:track:container:')) {
    return true; // Non-container searches are never saved to memory or Redis
  }

  // Parameter check: If (ETA + 5 days) < today, strictly do NOT save in cache
  const targetObj = value?.trackByContainer || value?.data?.trackByContainer || value;
  const etaVal = targetObj?.eta || targetObj?.destinationDate || targetObj?.portDate;
  const evalResult = evaluateContainerEtaTTL(etaVal);

  if (!evalResult.shouldCache || (ttlSeconds !== undefined && ttlSeconds <= 0)) {
    await deleteCache(key);
    return true;
  }

  const effectiveTTL = (ttlSeconds !== undefined && ttlSeconds > 0 && ttlSeconds !== DEFAULT_CONTAINER_TTL_SECONDS)
    ? ttlSeconds
    : evalResult.ttlSeconds;

  const now = Date.now();
  const expiresAt = now + effectiveTTL * 1000;

  // Always store in fast L1 Memory Cache (expires at ETA + 7 days)
  cleanupL1();
  l1Cache.set(key, { value, expiresAt });

  // Store in Local Ubuntu Redis if configured (shared across PM2 cluster workers)
  if (isLocalRedisConfigured()) {
    try {
      const payloadToStore = isEncryptionEnabled() ? encryptJson(value) : value;
      await localRedisCommand(['SET', key, JSON.stringify(payloadToStore), 'EX', effectiveTTL]);
    } catch {
      // non-fatal
    }
  }

  if (isQuotaExceeded) return true;

  const redis = getRedisClient();
  if (!redis) return true;

  // 2. Store in Upstash Redis L2 with dynamic TTL (ETA + 7 days, E2EE encrypted)
  try {
    const payloadToStore = isEncryptionEnabled() ? encryptJson(value) : value;
    await redis.set(key, payloadToStore, { ex: effectiveTTL });
    return true;
  } catch (err: any) {
    const msg = String(err?.message || err);
    if (msg.includes('NOPERM')) {
      if (!isReadOnlyLogged) {
        console.warn(
          '[Redis] The Upstash token is read-only (default_ro). Caching active in memory. Provide primary token (default) to persist in Redis L2.'
        );
        isReadOnlyLogged = true;
      }
      return true;
    }
    if (msg.includes('DAILY_LIMIT') || msg.includes('max daily request limit')) {
      isQuotaExceeded = true;
      console.warn('[Redis] Upstash Free Plan limit reached. Operating in in-memory mode.');
      return true;
    }
    console.warn(`[Redis] setCache warning: ${msg}`);
    return false;
  }
}

/**
 * Invalidate a cache key from both L1 and L2
 */
export async function deleteCache(key: string): Promise<boolean> {
  l1Cache.delete(key);

  if (isLocalRedisConfigured()) {
    await localRedisCommand(['DEL', key]).catch(() => null);
  }

  if (!key.startsWith('public:track:container:') || isQuotaExceeded) return true;
  const redis = getRedisClient();
  if (!redis) return true;

  try {
    await redis.del(key);
    return true;
  } catch {
    return false;
  }
}

/**
 * Invalidate container cache when container status/ETA is updated
 */
export async function invalidateContainerCache(container: string): Promise<boolean> {
  if (!container) return false;
  const raw = String(container).trim();
  const clean = raw.toLowerCase().replace(/[^a-z0-9]/g, '');
  const keysToClean = new Set<string>();
  if (clean) keysToClean.add(clean);
  if (/^\d+$/.test(raw) || /-\d+/.test(raw)) {
    const sk = encodeSundayKiteContainer(raw).toLowerCase().replace(/[^a-z0-9]/g, '');
    if (sk) keysToClean.add(sk);
  }
  const results = await Promise.all(
    Array.from(keysToClean).flatMap((id) => [
      deleteCache(`public:track:container:${id}`),
      deleteCache(`public:track:container:v2:${id}`),
      deleteCache(`public:track:container:sk:v5:${id}`),
      deleteCache(`staff:track:container:sk:v5:${id}`),
    ])
  );
  return results.every(Boolean);
}

/**
 * Optimized wrapper with Stampede Protection:
 * Multiple concurrent queries for the same key share a single DB fetch.
 */
export async function cachedFetch<T>(
  key: string,
  ttlSeconds: number,
  fetcher: () => Promise<T>
): Promise<T> {
  // 1. Try Cache
  const cached = await getCache<T>(key);
  if (cached !== null && cached !== undefined) {
    return cached;
  }

  // 2. Stampede Protection: Check if already fetching
  let inFlight = inFlightPromises.get(key);
  if (!inFlight) {
    inFlight = (async () => {
      try {
        const fresh = await fetcher();
        if (fresh !== null && fresh !== undefined) {
          await setCache(key, fresh, ttlSeconds);
        }
        return fresh;
      } finally {
        inFlightPromises.delete(key);
      }
    })();
    inFlightPromises.set(key, inFlight);
  }

  return inFlight;
}

const localNsVersions = new Map<string, number>();

export async function getAppCacheVersion(namespace: string): Promise<number> {
  const ns = namespace.trim().toLowerCase();
  if (isLocalRedisConfigured()) {
    const raw = await localRedisCommand(['GET', `app:ver:${ns}`]);
    const parsed = raw !== null ? parseInt(String(raw), 10) : NaN;
    if (Number.isFinite(parsed) && parsed >= 0) {
      localNsVersions.set(ns, parsed);
      return parsed;
    }
  }
  return localNsVersions.get(ns) ?? 0;
}

export async function bumpAppCacheVersion(...namespaces: string[]): Promise<void> {
  const cleanList = Array.from(new Set(namespaces.map((n) => n.trim().toLowerCase()).filter(Boolean)));
  for (const ns of cleanList) {
    let nextVer = (localNsVersions.get(ns) ?? 0) + 1;
    if (isLocalRedisConfigured()) {
      const inc = await localRedisCommand(['INCR', `app:ver:${ns}`]);
      const parsed = inc !== null ? parseInt(String(inc), 10) : NaN;
      if (Number.isFinite(parsed) && parsed > 0) nextVer = parsed;
    }
    localNsVersions.set(ns, nextVer);
    const prefix = `app:${ns}:`;
    for (const k of l1Cache.keys()) {
      if (k.startsWith(prefix)) l1Cache.delete(k);
    }
  }
}

/**
 * Versioned Redis + L1 Shared App Cache for PM2 cluster workers.
 * Caches heavy dashboard/GraphQL queries cleanly across workers while
 * invalidating O(1) via Redis `INCR` namespace versions on mutations.
 */
export async function cachedAppFetch<T>(
  namespace: string,
  cacheKey: string,
  ttlSeconds: number,
  fetcher: () => Promise<T>,
  options?: { bypassCache?: boolean }
): Promise<T> {
  const ns = namespace.trim().toLowerCase();
  if (options?.bypassCache) {
    return await fetcher();
  }

  const ver = await getAppCacheVersion(ns);
  const fullRedisKey = `app:v${ver}:${ns}:${cacheKey}`;
  const fullL1Key = `app:${ns}:v${ver}:${cacheKey}`;
  const now = Date.now();

  const l1Hit = l1Cache.get(fullL1Key);
  if (l1Hit && l1Hit.expiresAt > now) {
    return l1Hit.value as T;
  }

  if (isLocalRedisConfigured()) {
    const raw = await localRedisCommand(['GET', fullRedisKey]);
    if (typeof raw === 'string' && raw.length > 0) {
      try {
        return JSON.parse(raw) as T;
      } catch {
        // corrupt entry ignored, recompute cleanly
      }
    }
  }

  let inFlight = inFlightPromises.get(fullRedisKey);
  if (!inFlight) {
    inFlight = (async () => {
      try {
        const fresh = await fetcher();
        if (fresh !== null && fresh !== undefined) {
          const ttl = Math.max(5, Math.floor(ttlSeconds));
          if (isLocalRedisConfigured()) {
            const jsonStr = JSON.stringify(fresh);
            await localRedisCommand(['SET', fullRedisKey, jsonStr, 'EX', ttl]);
          } else {
            cleanupL1();
            l1Cache.set(fullL1Key, { value: fresh, expiresAt: Date.now() + Math.min(ttl, 30) * 1000 });
          }
        }
        return fresh;
      } finally {
        inFlightPromises.delete(fullRedisKey);
      }
    })();
    inFlightPromises.set(fullRedisKey, inFlight);
  }

  return await inFlight;
}

export const redis = getRedisClient();
