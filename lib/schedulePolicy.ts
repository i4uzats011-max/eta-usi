import ApiUsageLog from '@/models/ApiUsageLog';
import WarehouseReceipt from '@/models/WarehouseReceipt';

const IST_OFFSET_MS = 330 * 60 * 1000;

export interface IstClock {
  nowUtc: Date;
  istDate: Date;
  istYmd: string;
  istHHMM: string;
  istHour: number;
  istMinute: number;
  istMinsOfDay: number;
  istDayOfWeek: number; // 0 = Sunday
}

export function getIstClock(now: Date = new Date()): IstClock {
  const istDate = new Date(now.getTime() + IST_OFFSET_MS);
  const istHour = istDate.getUTCHours();
  const istMinute = istDate.getUTCMinutes();
  return {
    nowUtc: now,
    istDate,
    istYmd: istDate.toISOString().slice(0, 10),
    istHHMM: istDate.toISOString().slice(11, 16),
    istHour,
    istMinute,
    istMinsOfDay: istHour * 60 + istMinute,
    istDayOfWeek: istDate.getUTCDay(),
  };
}

export function formatIstMins(totalMins: number): string {
  const m = ((Math.round(totalMins) % 1440) + 1440) % 1440;
  const hh = Math.floor(m / 60);
  const mm = m % 60;
  const period = hh >= 12 ? 'PM' : 'AM';
  const hh12 = hh % 12 === 0 ? 12 : hh % 12;
  return `${String(hh12).padStart(2, '0')}:${String(mm).padStart(2, '0')} ${period} IST`;
}

export function toIstHHMMFromDate(d: Date): string {
  return new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(11, 16);
}

export const VERCEL_HOBBY_LIMITS = {
  // Vercel Hobby Monthly Included Active CPU: 4 hours (14,400,000 ms) -> 40% Cap for Background Agents/ML = 5,760,000 ms (1.6 hrs)
  maxMonthlyBgCpuMsTotal: 14_400_000,
  maxMonthlyBgCpuMs40Pct: 5_760_000,
  // Vercel Hobby Monthly Invocations: 100,000 -> 40% Cap for Background Crons = 40,000 invocations/month
  maxMonthlyBgInvocations40Pct: 40_000,
  // Daily guard: ~192s (3.2 mins/day) background compute budget across all crons so monthly quota never burns out early
  maxDailyBgCpuMs40Pct: 192_000,
};

const BG_CRON_API_NAMES = [
  'ml_cron_15m',
  'cron_12am_routine',
  'tracking_agent_cron',
  'china_cron_1h',
];

/**
 * Enforces the User's strict 40% Vercel Hobby Free-Plan Background Quota Cap
 * (Reserving 60%+ of monthly compute & invocations strictly for interactive user traffic).
 */
export async function checkVercelFree40PctQuota(clock: IstClock = getIstClock()): Promise<{
  allowed: boolean;
  reason: string;
  usage: {
    monthCalls: number;
    monthLatencyMs: number;
    monthCpuPctUsed: number;
    todayLatencyMs: number;
    todayCpuPctUsed: number;
  };
}> {
  if (process.env.VERCEL !== '1') {
    return {
      allowed: true,
      reason: 'Dedicated Hostinger KVM4 VPS runtime (no Vercel 40% free-tier cap)',
      usage: { monthCalls: 0, monthLatencyMs: 0, monthCpuPctUsed: 0, todayLatencyMs: 0, todayCpuPctUsed: 0 },
    };
  }
  const monthStartIstMs =
    Date.UTC(clock.istDate.getUTCFullYear(), clock.istDate.getUTCMonth(), 1, 0, 0, 0) - IST_OFFSET_MS;
  const dayStartIstMs =
    Date.UTC(
      clock.istDate.getUTCFullYear(),
      clock.istDate.getUTCMonth(),
      clock.istDate.getUTCDate(),
      0,
      0,
      0
    ) - IST_OFFSET_MS;

  const [monthAgg, todayAgg] = await Promise.all([
    ApiUsageLog.aggregate([
      { $match: { apiName: { $in: BG_CRON_API_NAMES }, createdAt: { $gte: new Date(monthStartIstMs) } } },
      { $group: { _id: null, calls: { $sum: 1 }, latencyMs: { $sum: { $ifNull: ['$latencyMs', 2000] } } } },
    ]).catch(() => []),
    ApiUsageLog.aggregate([
      { $match: { apiName: { $in: BG_CRON_API_NAMES }, createdAt: { $gte: new Date(dayStartIstMs) } } },
      { $group: { _id: null, calls: { $sum: 1 }, latencyMs: { $sum: { $ifNull: ['$latencyMs', 2000] } } } },
    ]).catch(() => []),
  ]);

  const monthCalls = Number(monthAgg[0]?.calls || 0);
  const monthLatencyMs = Number(monthAgg[0]?.latencyMs || 0);
  const todayLatencyMs = Number(todayAgg[0]?.latencyMs || 0);
  const monthCpuPctUsed = Number(((monthLatencyMs / VERCEL_HOBBY_LIMITS.maxMonthlyBgCpuMsTotal) * 100).toFixed(2));
  const todayCpuPctUsed = Number(((todayLatencyMs / VERCEL_HOBBY_LIMITS.maxDailyBgCpuMs40Pct) * 40).toFixed(1));

  const usage = { monthCalls, monthLatencyMs, monthCpuPctUsed, todayLatencyMs, todayCpuPctUsed };

  if (monthLatencyMs >= VERCEL_HOBBY_LIMITS.maxMonthlyBgCpuMs40Pct) {
    return {
      allowed: false,
      reason: `Paused by 40% Vercel Free-Plan Monthly CPU Guard (${monthCpuPctUsed}% used >= 40% limit; 60% reserved for live portal)`,
      usage,
    };
  }
  if (monthCalls >= VERCEL_HOBBY_LIMITS.maxMonthlyBgInvocations40Pct) {
    return {
      allowed: false,
      reason: `Paused by 40% Vercel Free-Plan Invocation Guard (${monthCalls} / 40,000 monthly bg limit reached)`,
      usage,
    };
  }
  if (todayLatencyMs >= VERCEL_HOBBY_LIMITS.maxDailyBgCpuMs40Pct) {
    return {
      allowed: false,
      reason: `Paused by 40% Daily Background Compute Pacing Guard (${Math.round(todayLatencyMs / 1000)}s / ${Math.round(VERCEL_HOBBY_LIMITS.maxDailyBgCpuMs40Pct / 1000)}s today)`,
      usage,
    };
  }

  return { allowed: true, reason: `Within 40% Vercel Free-Plan background cap (${monthCpuPctUsed}% monthly CPU used)`, usage };
}

/**
 * 1. ML Auto-Tune & Inter-Model Nightly Sync Schedule:
 *    - Allowed ONLY between 12:00 AM (00:00) and 08:00 AM (08:00) IST
 *    - Frequency: Strictly MAX 4 times per night inside 12 AM - 8 AM IST (~1h 45m gap)
 *    - Protected by 40% Vercel Hobby Free-Plan monthly compute quota
 */
export async function checkMlAutoTuneSchedule(options: { bypass?: boolean } = {}) {
  const clock = getIstClock();
  const quota = await checkVercelFree40PctQuota(clock);
  if (options.bypass) {
    return { allowed: true, reason: 'Admin forced override', clock, quota };
  }
  if (!quota.allowed) {
    return { allowed: false, reason: quota.reason, clock, quota };
  }

  const inMidnightMorningWindow = clock.istHour >= 0 && clock.istHour < 8;
  if (!inMidnightMorningWindow) {
    return {
      allowed: false,
      reason: `Inter-Model ML Sync paused during daytime/evening (runs 4 times nightly only 12:00 AM – 08:00 AM IST; current: ${formatIstMins(clock.istMinsOfDay)})`,
      clock,
      quota,
    };
  }

  const istMidnightMs = Date.UTC(
    clock.istDate.getUTCFullYear(),
    clock.istDate.getUTCMonth(),
    clock.istDate.getUTCDate(),
    0,
    0,
    0
  ) - IST_OFFSET_MS;

  const nightlyRuns: any[] = await ApiUsageLog.find({
    apiName: 'ml_cron_15m',
    status: 'success',
    createdAt: { $gte: new Date(istMidnightMs) },
  })
    .sort({ createdAt: -1 })
    .select('createdAt')
    .lean();

  if (nightlyRuns.length >= 4) {
    return {
      allowed: false,
      reason: `Inter-Model ML Sync completed all 4 scheduled runs for tonight (${nightlyRuns.length}/4 between 12:00 AM – 08:00 AM IST)`,
      clock,
      quota,
    };
  }

  if (nightlyRuns[0]?.createdAt) {
    const elapsedMs = clock.nowUtc.getTime() - new Date(nightlyRuns[0].createdAt).getTime();
    const minIntervalMs = 105 * 60 * 1000;
    if (elapsedMs < minIntervalMs) {
      const waitMin = Math.ceil((minIntervalMs - elapsedMs) / 60000);
      return {
        allowed: false,
        reason: `Inter-Model ML Sync cooldown active (4x/night 12 AM–8 AM IST; run ${nightlyRuns.length}/4 done, next in ~${Math.max(1, waitMin)} min)`,
        clock,
        quota,
      };
    }
  }

  return {
    allowed: true,
    reason: `Within 12:00 AM – 08:00 AM IST Inter-Model ML Sync window (run ${nightlyRuns.length + 1}/4)`,
    clock,
    quota,
  };
}

/**
 * 2. Customs / Warehouse Rules Bulk Recalculation Schedule:
 *    - Runs ONCE a week on SUNDAY inside 12:00 AM – 08:00 AM IST (protected by 40% quota cap)
 */
export async function checkSundayCustomsSchedule(options: { bypass?: boolean } = {}) {
  const clock = getIstClock();
  const quota = await checkVercelFree40PctQuota(clock);
  if (options.bypass) {
    return { allowed: true, reason: 'Admin/migration override', clock, quota };
  }
  if (!quota.allowed) {
    return { allowed: false, reason: quota.reason, clock, quota };
  }

  if (clock.istDayOfWeek !== 0) {
    return {
      allowed: false,
      reason: `Warehouse Customs Rules & Exception ML Sync runs weekly on Sunday IST 12 AM–8 AM (today is ${clock.istDate.toUTCString().slice(0, 3)})`,
      clock,
      quota,
    };
  }
  if (clock.istHour >= 8) {
    return {
      allowed: false,
      reason: `Sunday Customs & Exception ML window is 12:00 AM – 08:00 AM IST (current: ${formatIstMins(clock.istMinsOfDay)})`,
      clock,
      quota,
    };
  }

  const istMidnightMs = Date.UTC(
    clock.istDate.getUTCFullYear(),
    clock.istDate.getUTCMonth(),
    clock.istDate.getUTCDate(),
    0,
    0,
    0
  ) - IST_OFFSET_MS;

  const alreadyRanToday: any = await ApiUsageLog.findOne({
    apiName: 'cron_12am_routine',
    status: 'success',
    createdAt: { $gte: new Date(istMidnightMs) },
  })
    .select('createdAt')
    .lean();

  if (alreadyRanToday) {
    return {
      allowed: false,
      reason: `Weekly Sunday Customs Rules Sync already completed today (${clock.istYmd})`,
      clock,
      quota,
    };
  }

  return { allowed: true, reason: 'Sunday weekly Customs Rules update due (12 AM–8 AM IST)', clock, quota };
}

/**
 * 3. ETA Tracking Agent Schedule:
 *    - Allowed ONLY between 12:00 AM (00:00) and 08:00 AM (08:00) IST
 *    - Strictly MAX 2 checks inside that overnight 8-hour window (>= 3h gap)
 */
export async function checkTrackingAgentSchedule(options: { bypass?: boolean } = {}) {
  const clock = getIstClock();
  const quota = await checkVercelFree40PctQuota(clock);
  if (options.bypass) {
    return { allowed: true, runsInWindow: 0, reason: 'Admin forced override', clock, quota };
  }
  if (!quota.allowed) {
    return { allowed: false, runsInWindow: 0, reason: quota.reason, clock, quota };
  }

  const inNightWindow = clock.istHour >= 0 && clock.istHour < 8;
  if (!inNightWindow) {
    return {
      allowed: false,
      runsInWindow: 0,
      reason: `ETA Tracking Agent paused during 08:00 AM – 12:00 AM IST (runs max 2x only 12:00 AM – 08:00 AM IST; current: ${formatIstMins(clock.istMinsOfDay)})`,
      clock,
      quota,
    };
  }

  const windowStartUtcMs =
    Date.UTC(
      clock.istDate.getUTCFullYear(),
      clock.istDate.getUTCMonth(),
      clock.istDate.getUTCDate(),
      0,
      0,
      0
    ) - IST_OFFSET_MS;

  const windowRuns = await ApiUsageLog.find({
    apiName: 'tracking_agent_cron',
    status: 'success',
    createdAt: { $gte: new Date(windowStartUtcMs) },
  })
    .sort({ createdAt: -1 })
    .select('createdAt')
    .lean();

  if (windowRuns.length >= 2) {
    return {
      allowed: false,
      runsInWindow: windowRuns.length,
      reason: `ETA Tracking Agent already completed 2/2 checks for tonight's 12:00 AM – 08:00 AM IST window`,
      clock,
      quota,
    };
  }

  if (windowRuns.length === 1 && windowRuns[0]?.createdAt) {
    const elapsedMs = clock.nowUtc.getTime() - new Date(windowRuns[0].createdAt).getTime();
    const minSpacingMs = 3 * 60 * 60 * 1000;
    if (elapsedMs < minSpacingMs) {
      const waitMin = Math.ceil((minSpacingMs - elapsedMs) / 60000);
      return {
        allowed: false,
        runsInWindow: windowRuns.length,
        reason: `ETA Tracking Agent check #2 spaced >= 3h after check #1 (next check allowed in ~${waitMin} min)`,
        clock,
        quota,
      };
    }
  }

  return {
    allowed: true,
    runsInWindow: windowRuns.length,
    reason: `Overnight check #${windowRuns.length + 1}/2 allowed (12:00 AM – 08:00 AM IST)`,
    clock,
    quota,
  };
}

function parsePortalTimestampIstMins(rawCst: string): number | null {
  const m = String(rawCst || '').trim().match(/(\d{4}-\d{2}-\d{2})[T\s](\d{2}):(\d{2})/);
  if (!m) return null;
  const utcMs = Date.parse(`${m[1]}T${m[2]}:${m[3]}:00+08:00`);
  if (isNaN(utcMs)) return null;
  const ist = new Date(utcMs + IST_OFFSET_MS);
  return ist.getUTCHours() * 60 + ist.getUTCMinutes();
}

/**
 * 4. China Warehouse API Sync Schedule (ALL IST):
 *    - Operating Window: 10:00 AM IST through 08:00 AM IST next morning (paused only 08:00 AM – 10:00 AM IST)
 *    - Frequency: Once every 1 hour (58m jitter tolerance)
 */
export async function computeChinaSyncWindowIst(): Promise<{
  startMinsIST: number;
  stopMinsIST: number;
  firstEntryLogMinsIST: number | null;
  lastEntryLogMinsIST: number | null;
  startLabel: string;
  stopLabel: string;
}> {
  const startMinsIST = 10 * 60; // 10:00 AM IST
  const stopMinsIST = 8 * 60;   // 08:00 AM IST (wraps overnight 10:00 AM -> 08:00 AM)

  return {
    startMinsIST,
    stopMinsIST,
    firstEntryLogMinsIST: startMinsIST,
    lastEntryLogMinsIST: stopMinsIST,
    startLabel: '10:00 AM IST',
    stopLabel: '08:00 AM IST',
  };
}

export async function checkChinaSyncSchedule(options: { bypass?: boolean } = {}) {
  const clock = getIstClock();
  const quota = await checkVercelFree40PctQuota(clock);
  const windowInfo = await computeChinaSyncWindowIst();

  if (options.bypass) {
    return { allowed: true, reason: 'Manual/Admin override', clock, windowInfo, quota };
  }
  if (!quota.allowed) {
    return { allowed: false, reason: quota.reason, clock, windowInfo, quota };
  }

  // Overnight wrap window: 10:00 AM IST (istHour >= 10) through 08:00 AM IST (istHour < 8)
  const inOperatingWindow = clock.istHour >= 10 || clock.istHour < 8;
  if (!inOperatingWindow) {
    return {
      allowed: false,
      reason: `China Warehouse API Sync paused during 08:00 AM – 10:00 AM IST (active 10:00 AM – 08:00 AM IST; current: ${formatIstMins(clock.istMinsOfDay)})`,
      clock,
      windowInfo,
    };
  }

  const lastHourlyRun: any = await ApiUsageLog.findOne({
    apiName: 'china_cron_1h',
    status: 'success',
  })
    .sort({ createdAt: -1 })
    .select('createdAt')
    .lean();

  if (lastHourlyRun?.createdAt) {
    const elapsedMs = clock.nowUtc.getTime() - new Date(lastHourlyRun.createdAt).getTime();
    const minIntervalMs = 58 * 60 * 1000;
    if (elapsedMs < minIntervalMs) {
      const waitMin = Math.ceil((60 * 60 * 1000 - elapsedMs) / 60000);
      return {
        allowed: false,
        reason: `China Warehouse hourly sync cooldown active (1 call/hour; next allowed in ~${Math.max(1, waitMin)} min)`,
        clock,
        windowInfo,
      };
    }
  }

  return {
    allowed: true,
    reason: `Within hourly China Sync window (${windowInfo.startLabel} – ${windowInfo.stopLabel})`,
    clock,
    windowInfo,
  };
}
