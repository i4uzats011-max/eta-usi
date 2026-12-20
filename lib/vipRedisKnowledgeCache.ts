import crypto from 'crypto';
import { connectToDatabase } from '@/lib/mongodb';
import Container from '@/models/Container';
import Shipment from '@/models/Shipment';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import FrozenLoadingPlan from '@/models/FrozenLoadingPlan';
import DraftLoadingPlan from '@/models/DraftLoadingPlan';
import DispatchRequest from '@/models/DispatchRequest';
import Bill from '@/models/Bill';
import AccountingLedger from '@/models/AccountingLedger';
import KhataContact from '@/models/KhataContact';
import InventoryExceptionLog from '@/models/InventoryExceptionLog';
import ChinaSyncMismatch from '@/models/ChinaSyncMismatch';
import DailyTask from '@/models/DailyTask';
import { isLocalRedisConfigured, localRedisCommand } from '@/lib/localRedisTcp';
import { parseReceiptDate } from '@/lib/dateUtils';

export type VipAdminDomainKey =
  | 'executive'
  | 'containers'
  | 'clearance'
  | 'warehouses'
  | 'loading_plans'
  | 'dispatch'
  | 'billing'
  | 'accounting'
  | 'exceptions'
  | 'tasks';

export interface VipDomainSlice {
  domain: VipAdminDomainKey;
  title: string;
  filePrefix: string;
  summaryText: string;
  rows: Array<Record<string, any>>;
  count: number;
}

export interface VipAdminRedisSnapshot {
  version: string;
  generatedAt: string;
  generatedAtIst: string;
  ttlSeconds: number;
  storageBackend: 'local_redis' | 'memory_only';
  counts: {
    containersTotal: number;
    containersInTransit: number;
    containersAtPortOrClearance: number;
    containersDelayed: number;
    containersDeliveredRecent: number;
    warehouseReceiptsTotal: number;
    warehouseInStock: number;
    frozenPlans: number;
    draftPlans: number;
    dispatchPending: number;
    dispatchTotalRecent: number;
    billsRecent: number;
    ledgersActive: number;
    khataContacts: number;
    unresolvedExceptions: number;
    unresolvedMismatches: number;
    openTasks: number;
  };
  domains: Record<VipAdminDomainKey, VipDomainSlice>;
}

const SNAPSHOT_VERSION = 'v1';
const SNAPSHOT_REDIS_KEY = `vip:admin:snapshot:${SNAPSHOT_VERSION}`;
const DOMAIN_KEY_PREFIX = `vip:admin:domain:${SNAPSHOT_VERSION}:`;
const VIP_QA_KEY_PREFIX = `vip:admin:qa:${SNAPSHOT_VERSION}:`;
const PUBLIC_CONT_KEY_PREFIX = `pub:track:container:${SNAPSHOT_VERSION}:`;
const PUBLIC_RCPT_KEY_PREFIX = `pub:track:receipt:${SNAPSHOT_VERSION}:`;
const PUBLIC_META_KEY = `pub:track:meta:${SNAPSHOT_VERSION}`;
const SNAPSHOT_TTL_SECONDS = 360; // 6 min in Redis, refreshed smoothly every 5 min
const PUBLIC_TRACK_TTL_SECONDS = 420; // 7 min in Redis for public-link-safe customer tracking
const VIP_QA_TTL_SECONDS = 180; // 3 min fast Redis reply cache for repeated VIP queries

export interface PublicSafeContainerTrack {
  container: string;
  eta: string;
  status: string;
  isDelivered: boolean;
  deliveryDate: string;
  shippedFrom: string;
  shippedTo: string;
}

export interface PublicSafeReceiptTrack {
  receipt: string;
  container: string;
  commodity: string;
  quantity: number;
  weight: string;
  volume: string;
  eta: string;
  status: string;
  isDelivered: boolean;
  deliveryDate: string;
}

const l1PublicContainers = new Map<string, { val: PublicSafeContainerTrack; exp: number }>();
const l1PublicReceipts = new Map<string, { val: PublicSafeReceiptTrack; exp: number }>();

function normTrackKey(raw: string): string {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function sanitizePublicLocation(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  // Strictly strip internal port/ICD/yard/customs names (Khatuwas, Nhava Sheva, Mundra, TKD, etc.) for unregistered public customers
  if (/(khatuwas|nhava|sheva|mundra|pipavav|tkd|tughlakabad|dadri|icd|cfs|port|custom)/i.test(s)) {
    return 'India';
  }
  return s;
}

let l1Snapshot: { data: VipAdminRedisSnapshot; expiresAt: number } | null = null;
let inFlightBuild: Promise<VipAdminRedisSnapshot> | null = null;

function formatIstNow(): { iso: string; istDisplay: string; todayIso: string } {
  const now = new Date();
  const ist = new Date(now.getTime() + 5.5 * 3600 * 1000);
  const todayIso = ist.toISOString().slice(0, 10);
  return {
    iso: now.toISOString(),
    istDisplay: ist.toISOString().replace('T', ' ').slice(0, 16) + ' IST',
    todayIso,
  };
}

function isContainerDelayed(c: any, nowMs: number): boolean {
  if (c.isDelivered || /delivered/i.test(String(c.status || ''))) return false;
  const etaStr = String(c.eta || c.destinationDate || '').trim();
  if (!etaStr || /^(pending|n\/a|-|tbd)$/i.test(etaStr)) return false;
  const parsed = parseReceiptDate(etaStr);
  if (!parsed || isNaN(parsed.getTime())) return false;
  return parsed.getTime() + 24 * 3600 * 1000 < nowMs;
}

function isContainerAtPortOrClearance(c: any): boolean {
  if (c.isDelivered || /delivered/i.test(String(c.status || ''))) return false;
  const blob = `${c.currentLocation || ''} ${c.status || ''} ${c.portDate || ''} ${c.railOutDate || ''} ${c.remarks || ''}`;
  return /(port|nhava|sheva|mundra|pipavav|khatuwas|icd|tkd|custom|clearance|be\s|rail\s*out|arrived|discharge)/i.test(blob);
}

/**
 * Queries ALL 9 operational application domains in parallel and persists a compact,
 * instant-queryable VIP Admin Snapshot into Local VPS Redis + L1 RAM.
 */
export async function refreshVipAdminRedisSnapshot(): Promise<VipAdminRedisSnapshot> {
  if (inFlightBuild) return inFlightBuild;

  inFlightBuild = (async () => {
    await connectToDatabase();
    const { iso, istDisplay, todayIso } = formatIstNow();
    const nowMs = Date.now();

    const [
      containersRaw,
      whRaw,
      frozenRaw,
      draftRaw,
      dispatchRaw,
      billsRaw,
      ledgersRaw,
      khataRaw,
      exceptionsRaw,
      mismatchesRaw,
      tasksRaw,
      recentShipmentsRaw,
      recentShipmentsCount,
    ] = await Promise.all([
      Container.find({})
        .sort({ updatedAt: -1, createdAt: -1 })
        .select(
          'container containerNumber shippingLine vesselName shippedFrom shippedTo currentLocation loadingDate portDate railOutDate eta destinationDate deliveryDate isDelivered status remarks',
        )
        .limit(220)
        .lean()
        .catch(() => []) as Promise<any[]>,
      WarehouseReceipt.find({})
        .sort({ createdAt: -1 })
        .select('receipt warehouse date party mainMarka english commodity quantity loadedQuantity remainingQuantity weight volume status stockstatus salesRate rate')
        .limit(600)
        .lean()
        .catch(() => []) as Promise<any[]>,
      FrozenLoadingPlan.find({})
        .sort({ frozen_at: -1, createdAt: -1 })
        .select('plan_name warehouse status frozen_at item_count total_cartons total_cbm total_weight_kg items')
        .limit(20)
        .lean()
        .catch(() => []) as Promise<any[]>,
      DraftLoadingPlan.find({})
        .sort({ updatedAt: -1, createdAt: -1 })
        .select('plan_name warehouse status total_cartons total_cbm total_weight_kg items')
        .limit(15)
        .lean()
        .catch(() => []) as Promise<any[]>,
      DispatchRequest.find({})
        .sort({ createdAt: -1 })
        .select('receipt container marka party commodity vehicleNumber cartonCount totalCartons place status initiatedByName billNumber initiatedAt remarks')
        .limit(100)
        .lean()
        .catch(() => []) as Promise<any[]>,
      Bill.find({})
        .sort({ createdAt: -1 })
        .select('billNumber receipt container party mainMarka commodity totalCartons dispatchedCartons remainingCartons taxableValue igstAmount cgstAmount sgstAmount totalAmount sellerName purchaserName createdAt')
        .limit(100)
        .lean()
        .catch(() => []) as Promise<any[]>,
      AccountingLedger.find({ isActive: true })
        .select('ledgerCode ledgerName partyName mobileNo currentBalance defaultMarkas')
        .limit(250)
        .lean()
        .catch(() => []) as Promise<any[]>,
      KhataContact.find({})
        .sort({ updatedAt: -1 })
        .select('name phone currentBalance openingBalance notes')
        .limit(150)
        .lean()
        .catch(() => []) as Promise<any[]>,
      InventoryExceptionLog.find({ status: 'UNRESOLVED' })
        .sort({ lastDetectedAt: -1 })
        .select('receipt itemName warehouse party exceptionType received loaded availableToLoad variance status lastDetectedAt')
        .limit(80)
        .lean()
        .catch(() => []) as Promise<any[]>,
      ChinaSyncMismatch.find({ resolved: { $ne: true } })
        .sort({ createdAt: -1 })
        .limit(60)
        .lean()
        .catch(() => []) as Promise<any[]>,
      DailyTask.find({ status: { $nin: ['Completed', 'Done', 'Closed', 'completed', 'done'] } })
        .sort({ createdAt: -1 })
        .limit(40)
        .lean()
        .catch(() => []) as Promise<any[]>,
      Shipment.find({})
        .sort({ updatedAt: -1, createdAt: -1 })
        .select('receipt container english commodity quantity weight volume eta destinationDate deliveryDate isDelivered status')
        .limit(350)
        .lean()
        .catch(() => []) as Promise<any[]>,
      Shipment.countDocuments({}).catch(() => 0),
    ]);

    // 1. Containers & Clearance
    const inTransitConts = containersRaw.filter((c) => !c.isDelivered && !/delivered/i.test(String(c.status || '')));
    const deliveredConts = containersRaw.filter((c) => c.isDelivered || /delivered/i.test(String(c.status || '')));
    const delayedConts = inTransitConts.filter((c) => isContainerDelayed(c, nowMs));
    const clearanceConts = inTransitConts.filter((c) => isContainerAtPortOrClearance(c));

    const containerRows = inTransitConts.slice(0, 120).map((c) => ({
      Container: c.container || '-',
      ISO: c.containerNumber || '-',
      Line: c.shippingLine || '-',
      Vessel: c.vesselName || '-',
      Route: `${c.shippedFrom || '-'} -> ${c.shippedTo || '-'}`,
      Location: c.currentLocation || '-',
      ETA: c.eta || c.destinationDate || '-',
      Status: isContainerDelayed(c, nowMs) ? `DELAYED (${c.status || 'In Transit'})` : c.status || 'In Transit',
    }));
    const containersSummary = [
      `[REDIS LIVE CONTAINERS SNAPSHOT | ${istDisplay}] Total=${containersRaw.length}, Active/InTransit=${inTransitConts.length}, AtPort/Clearance=${clearanceConts.length}, Delayed=${delayedConts.length}, DeliveredRecent=${deliveredConts.length}, TotalShipmentsDB=${recentShipmentsCount}`,
      ...inTransitConts.slice(0, 22).map(
        (c, i) =>
          `${i + 1}. ${c.container || '-'} (ISO=${c.containerNumber || '-'}) | Line=${c.shippingLine || '-'} | Loc=${c.currentLocation || '-'} | Route=${c.shippedFrom || '?'}->${c.shippedTo || '?'} | ETA=${c.eta || c.destinationDate || '-'} | Status=${c.status || 'In Transit'}${isContainerDelayed(c, nowMs) ? ' [DELAYED]' : ''}`,
      ),
    ].join('\n');

    const clearanceRows = clearanceConts.slice(0, 100).map((c) => ({
      Container: c.container || '-',
      ISO: c.containerNumber || '-',
      Line: c.shippingLine || '-',
      PortOrICD: c.currentLocation || c.shippedTo || '-',
      PortDate: c.portDate || '-',
      RailOut: c.railOutDate || '-',
      ETA: c.eta || c.destinationDate || '-',
      Status: c.status || 'At Port/Clearance',
      Remarks: String(c.remarks || '-').slice(0, 60),
    }));
    const clearanceSummary = [
      `[REDIS PORT & CLEARANCE SNAPSHOT | ${istDisplay}] AtPort/ICD/Clearance=${clearanceConts.length}, Delayed=${delayedConts.length}`,
      ...clearanceConts.slice(0, 20).map(
        (c, i) =>
          `${i + 1}. ${c.container || '-'} (${c.containerNumber || '-'}) | Loc=${c.currentLocation || c.shippedTo || '-'} | PortDate=${c.portDate || '-'} | RailOut=${c.railOutDate || '-'} | ETA=${c.eta || '-'} | Status=${c.status || '-'}`,
      ),
    ].join('\n');

    // 2. Warehouses (RS-21, AS-14, YW, GZ, AIR, etc.)
    const whMap = new Map<string, { receipts: number; inStock: number; totalCtn: number; remCtn: number; cbm: number; wt: number; todayCount: number; markas: Set<string> }>();
    let whInStockCount = 0;
    let whTotalRemCtn = 0;
    let whTotalCbm = 0;
    const whInStockRows: Array<Record<string, any>> = [];
    for (const r of whRaw) {
      const wh = String(r.warehouse || 'CHINA').trim() || 'CHINA';
      const qty = Number(r.quantity || 0) || 0;
      const loaded = Number(r.loadedQuantity || 0) || 0;
      const rem = r.remainingQuantity !== undefined && r.remainingQuantity !== null ? Math.max(0, Number(r.remainingQuantity) || 0) : Math.max(0, qty - loaded);
      const st = String(r.status || r.stockstatus || '').toLowerCase();
      const isAvail = rem > 0 || (!/loaded|shipped|delivered|closed/i.test(st) && qty > 0);
      const cbm = Number(r.volume || 0) || 0;
      const wt = Number(r.weight || 0) || 0;
      const isToday = String(r.date || '').includes(todayIso) || (r.createdAt && new Date(r.createdAt).toISOString().startsWith(todayIso));
      const b = whMap.get(wh) || { receipts: 0, inStock: 0, totalCtn: 0, remCtn: 0, cbm: 0, wt: 0, todayCount: 0, markas: new Set<string>() };
      b.receipts += 1;
      b.totalCtn += qty;
      b.remCtn += rem;
      b.cbm += cbm;
      b.wt += wt;
      if (isToday) b.todayCount += 1;
      if (isAvail) {
        b.inStock += 1;
        whInStockCount += 1;
        whTotalRemCtn += rem;
        whTotalCbm += cbm;
        if (whInStockRows.length < 120) {
          whInStockRows.push({
            Receipt: r.receipt || '-',
            Warehouse: wh,
            Date: r.date || '-',
            Marka: r.mainMarka || '-',
            Party: r.party || '-',
            Item: r.english || r.commodity || '-',
            TotalCTN: qty,
            RemainingCTN: rem,
            WeightKG: wt,
            CBM: cbm,
            Status: r.status || r.stockstatus || 'In Stock',
          });
        }
      }
      if (r.mainMarka) b.markas.add(String(r.mainMarka));
      whMap.set(wh, b);
    }
    const whSummaryLines = Array.from(whMap.entries())
      .sort((a, b) => b[1].remCtn - a[1].remCtn)
      .map(
        ([wh, b]) =>
          `- ${wh}: ${b.receipts} receipts (${b.inStock} in-stock, Today=${b.todayCount}) | Rem=${b.remCtn} CTN / Tot=${b.totalCtn} CTN | ${b.cbm.toFixed(2)} CBM | ${b.wt.toFixed(1)} KG | Markas=${b.markas.size}`,
      );
    const warehousesSummary = [
      `[REDIS ALL-WAREHOUSE INVENTORY | ${istDisplay}] Scanned=${whRaw.length}, InStock=${whInStockCount}, AvailableCTN=${whTotalRemCtn}, AvailableCBM=${whTotalCbm.toFixed(2)}`,
      ...whSummaryLines.slice(0, 18),
    ].join('\n');

    // 3. Loading Plans (Frozen + Draft)
    const planRows: Array<Record<string, any>> = [
      ...frozenRaw.map((fp) => ({
        Type: 'FROZEN',
        PlanName: fp.plan_name || '-',
        Warehouse: fp.warehouse || '-',
        Status: fp.status || 'Frozen',
        Date: fp.frozen_at ? new Date(fp.frozen_at).toISOString().slice(0, 10) : '-',
        Receipts: fp.item_count || (Array.isArray(fp.items) ? fp.items.length : 0),
        CTN: Number(fp.total_cartons || 0),
        CBM: Number(fp.total_cbm || 0),
        WeightKG: Number(fp.total_weight_kg || 0),
      })),
      ...draftRaw.map((dp) => ({
        Type: 'DRAFT',
        PlanName: dp.plan_name || String(dp._id || '-'),
        Warehouse: dp.warehouse || '-',
        Status: dp.status || 'Draft',
        Date: '-',
        Receipts: Array.isArray(dp.items) ? dp.items.length : 0,
        CTN: Number(dp.total_cartons || 0),
        CBM: Number(dp.total_cbm || 0),
        WeightKG: Number(dp.total_weight_kg || 0),
      })),
    ];
    const loadingPlansSummary = [
      `[REDIS LOADING PLANS | ${istDisplay}] Frozen=${frozenRaw.length}, Draft=${draftRaw.length}`,
      ...planRows.slice(0, 15).map(
        (p, i) => `${i + 1}. [${p.Type}] ${p.PlanName} (${p.Warehouse}) | Receipts=${p.Receipts} | ${p.CTN} CTN | ${p.CBM} CBM | ${p.WeightKG} KG | Status=${p.Status}`,
      ),
    ].join('\n');

    // 4. Dispatch Requests (/dispatcher)
    const pendingDispatch = dispatchRaw.filter((d) => String(d.status || '').toLowerCase() === 'pending');
    const dispatchRows = dispatchRaw.slice(0, 100).map((d) => ({
      Receipt: d.receipt || '-',
      Container: d.container || '-',
      Marka: d.marka || '-',
      Party: d.party || '-',
      Vehicle: d.vehicleNumber || '-',
      CTN: Number(d.cartonCount || 0),
      Place: d.place || '-',
      BillNo: d.billNumber || '-',
      Status: d.status || 'Pending',
    }));
    const dispatchSummary = [
      `[REDIS DISPATCH QUEUE | ${istDisplay}] RecentTotal=${dispatchRaw.length}, Pending=${pendingDispatch.length}, Billed/Completed=${dispatchRaw.length - pendingDispatch.length}`,
      ...dispatchRaw.slice(0, 18).map(
        (d, i) =>
          `${i + 1}. [${d.status}] #${d.receipt || '-'} (${d.container || '-'}) | Marka=${d.marka || '-'} | Party=${d.party || '-'} | Gaadi=${d.vehicleNumber || '-'} | ${d.cartonCount || 0} CTN | Place=${d.place || '-'}${d.billNumber ? ` | Bill=${d.billNumber}` : ''}`,
      ),
    ].join('\n');

    // 5. Billing & GST Invoices (/biller, /eway)
    const totalBilledAmt = billsRaw.reduce((s, b) => s + (Number(b.totalAmount) || 0), 0);
    const billRows = billsRaw.slice(0, 100).map((b) => ({
      BillNo: b.billNumber || '-',
      Receipt: b.receipt || '-',
      Container: b.container || '-',
      Marka: b.mainMarka || '-',
      Party: b.purchaserName || b.party || '-',
      Item: b.commodity || '-',
      CTN: Number(b.dispatchedCartons || b.totalCartons || 0),
      TaxableINR: Math.round(Number(b.taxableValue || 0)),
      TotalINR: Math.round(Number(b.totalAmount || 0)),
    }));
    const billingSummary = [
      `[REDIS BILLING & GST INVOICES | ${istDisplay}] RecentBills=${billsRaw.length}, TotalBilledValue=INR ${Math.round(totalBilledAmt).toLocaleString('en-IN')}`,
      ...billsRaw.slice(0, 18).map(
        (b, i) =>
          `${i + 1}. Bill ${b.billNumber || '-'} | #${b.receipt || '-'} (${b.container || '-'}) | Marka=${b.mainMarka || '-'} | Purchaser=${b.purchaserName || b.party || '-'} | Taxable=INR ${Math.round(Number(b.taxableValue || 0))} | Total=INR ${Math.round(Number(b.totalAmount || 0))}`,
      ),
    ].join('\n');

    // 6. Accounting Ledgers & Khata (/accounting)
    let totalReceivable = 0;
    let totalPayable = 0;
    const combinedAccounts: Array<{ Source: string; Name: string; Marka: string; Phone: string; BalanceINR: number; Type: string }> = [];
    for (const l of ledgersRaw) {
      const bal = Number(l.currentBalance || 0) || 0;
      if (bal > 0) totalReceivable += bal;
      else if (bal < 0) totalPayable += Math.abs(bal);
      combinedAccounts.push({
        Source: 'Ledger',
        Name: String(l.partyName || l.ledgerName || l.ledgerCode || '-'),
        Marka: Array.isArray(l.defaultMarkas) ? l.defaultMarkas.slice(0, 3).join(', ') : '-',
        Phone: String(l.mobileNo || '-'),
        BalanceINR: Math.round(bal),
        Type: bal > 0 ? 'Receivable' : bal < 0 ? 'Payable' : 'Settled',
      });
    }
    for (const k of khataRaw) {
      const bal = Number(k.currentBalance || 0) || 0;
      if (bal > 0) totalReceivable += bal;
      else if (bal < 0) totalPayable += Math.abs(bal);
      combinedAccounts.push({
        Source: 'Khata',
        Name: String(k.name || '-'),
        Marka: '-',
        Phone: String(k.phone || '-'),
        BalanceINR: Math.round(bal),
        Type: bal > 0 ? 'Lena Hai' : bal < 0 ? 'Dena Hai' : 'Settled',
      });
    }
    combinedAccounts.sort((a, b) => Math.abs(b.BalanceINR) - Math.abs(a.BalanceINR));
    const accountingSummary = [
      `[REDIS ACCOUNTING & KHATA | ${istDisplay}] ActiveLedgers=${ledgersRaw.length}, KhataContacts=${khataRaw.length}, TotalReceivable(Lena)=INR ${Math.round(totalReceivable).toLocaleString('en-IN')}, TotalPayable(Dena)=INR ${Math.round(totalPayable).toLocaleString('en-IN')}`,
      ...combinedAccounts.slice(0, 20).map(
        (a, i) => `${i + 1}. [${a.Source}] ${a.Name}${a.Marka && a.Marka !== '-' ? ` (Marka: ${a.Marka})` : ''} | Mob=${a.Phone} | Balance=INR ${a.BalanceINR.toLocaleString('en-IN')} (${a.Type})`,
      ),
    ].join('\n');

    // 7. Exception Report & Sync Mismatches (/exception-report)
    const exceptionRows: Array<Record<string, any>> = [
      ...exceptionsRaw.map((e) => ({
        Source: 'InventoryException',
        Receipt: e.receipt || '-',
        Warehouse: e.warehouse || '-',
        Party: e.party || '-',
        Item: e.itemName || '-',
        Issue: e.exceptionType || '-',
        Status: e.status || 'UNRESOLVED',
      })),
      ...delayedConts.slice(0, 40).map((c) => ({
        Source: 'DelayedContainer',
        Receipt: c.container || '-',
        Warehouse: c.shippedFrom || '-',
        Party: c.shippingLine || '-',
        Item: c.currentLocation || '-',
        Issue: `ETA ${c.eta || c.destinationDate || '-'} Overdue`,
        Status: c.status || 'Delayed',
      })),
    ];
    const exceptionsSummary = [
      `[REDIS EXCEPTIONS & ALERTS | ${istDisplay}] UnresolvedInventoryExceptions=${exceptionsRaw.length}, ChinaSyncMismatches=${mismatchesRaw.length}, DelayedContainers=${delayedConts.length}`,
      ...exceptionRows.slice(0, 20).map(
        (e, i) => `${i + 1}. [${e.Source}] ${e.Receipt} (${e.Warehouse}) | Party=${e.Party} | ${e.Issue} | Status=${e.Status}`,
      ),
    ].join('\n');

    // 8. Daily Tasks
    const taskRows = tasksRaw.slice(0, 40).map((t: any) => ({
      Title: t.title || t.task || t.description || '-',
      AssignedTo: t.assignedTo || t.assignee || '-',
      Priority: t.priority || '-',
      DueDate: t.dueDate || t.date || '-',
      Status: t.status || 'Open',
    }));
    const tasksSummary = [
      `[REDIS OPEN DAILY TASKS | ${istDisplay}] OpenTasks=${tasksRaw.length}`,
      ...taskRows.slice(0, 12).map((t, i) => `${i + 1}. ${t.Title} | By/To=${t.AssignedTo} | Priority=${t.Priority} | Status=${t.Status}`),
    ].join('\n');

    // 9. Executive Master Overview (All App Modules Combined)
    const executiveSummary = [
      `[EXECUTIVE ALL-MODULE LIVE SNAPSHOT | ${istDisplay}]`,
      `• Containers: ${inTransitConts.length} Active/In-Transit | ${clearanceConts.length} At Port/ICD Clearance | ${delayedConts.length} Delayed | ${deliveredConts.length} Delivered (recent)`,
      `• Warehouses: ${whInStockCount} In-Stock Receipts (${whTotalRemCtn} CTN, ${whTotalCbm.toFixed(2)} CBM) across ${whMap.size} warehouses (${Array.from(whMap.keys()).slice(0, 8).join(', ')})`,
      `• Loading Plans: ${frozenRaw.length} Frozen Plans | ${draftRaw.length} Draft Plans`,
      `• Dispatch Queue: ${pendingDispatch.length} Pending Dispatches (${dispatchRaw.length} recent total)`,
      `• Billing/GST: ${billsRaw.length} Recent Bills (Total INR ${Math.round(totalBilledAmt).toLocaleString('en-IN')})`,
      `• Accounting/Khata: Receivable INR ${Math.round(totalReceivable).toLocaleString('en-IN')} | Payable INR ${Math.round(totalPayable).toLocaleString('en-IN')} (${ledgersRaw.length} ledgers, ${khataRaw.length} khata)`,
      `• Exceptions/Mismatches: ${exceptionsRaw.length} Unresolved Inventory Exceptions | ${mismatchesRaw.length} China Sync Mismatches | ${tasksRaw.length} Open Tasks`,
    ].join('\n');

    const domains: Record<VipAdminDomainKey, VipDomainSlice> = {
      executive: {
        domain: 'executive',
        title: 'US International Executive Dashboard Summary',
        filePrefix: 'executive_summary',
        summaryText: executiveSummary,
        rows: containerRows.slice(0, 60),
        count: inTransitConts.length,
      },
      containers: {
        domain: 'containers',
        title: 'Active Containers & Transit Report',
        filePrefix: 'active_containers',
        summaryText: containersSummary,
        rows: containerRows,
        count: inTransitConts.length,
      },
      clearance: {
        domain: 'clearance',
        title: 'Port & ICD Clearance Status Report',
        filePrefix: 'clearance_status',
        summaryText: clearanceSummary,
        rows: clearanceRows,
        count: clearanceConts.length,
      },
      warehouses: {
        domain: 'warehouses',
        title: 'All China & Air Warehouse Stock Report',
        filePrefix: 'all_warehouse_stock',
        summaryText: warehousesSummary,
        rows: whInStockRows,
        count: whInStockCount,
      },
      loading_plans: {
        domain: 'loading_plans',
        title: 'Frozen & Draft Loading Plans Report',
        filePrefix: 'loading_plans',
        summaryText: loadingPlansSummary,
        rows: planRows,
        count: planRows.length,
      },
      dispatch: {
        domain: 'dispatch',
        title: 'Dispatch Queue & Vehicle Report',
        filePrefix: 'dispatch_report',
        summaryText: dispatchSummary,
        rows: dispatchRows,
        count: dispatchRaw.length,
      },
      billing: {
        domain: 'billing',
        title: 'Billing & GST Invoices Report',
        filePrefix: 'billing_invoices',
        summaryText: billingSummary,
        rows: billRows,
        count: billsRaw.length,
      },
      accounting: {
        domain: 'accounting',
        title: 'Accounting Ledgers & Khata Outstanding Report',
        filePrefix: 'accounting_khata',
        summaryText: accountingSummary,
        rows: combinedAccounts.slice(0, 120),
        count: combinedAccounts.length,
      },
      exceptions: {
        domain: 'exceptions',
        title: 'Inventory Exceptions & Delayed Containers Report',
        filePrefix: 'exception_report',
        summaryText: exceptionsSummary,
        rows: exceptionRows,
        count: exceptionRows.length,
      },
      tasks: {
        domain: 'tasks',
        title: 'Open Daily Tasks Report',
        filePrefix: 'open_tasks',
        summaryText: tasksSummary,
        rows: taskRows,
        count: tasksRaw.length,
      },
    };

    let storageBackend: 'local_redis' | 'memory_only' = 'memory_only';
    const snapshot: VipAdminRedisSnapshot = {
      version: SNAPSHOT_VERSION,
      generatedAt: iso,
      generatedAtIst: istDisplay,
      ttlSeconds: SNAPSHOT_TTL_SECONDS,
      storageBackend,
      counts: {
        containersTotal: containersRaw.length,
        containersInTransit: inTransitConts.length,
        containersAtPortOrClearance: clearanceConts.length,
        containersDelayed: delayedConts.length,
        containersDeliveredRecent: deliveredConts.length,
        warehouseReceiptsTotal: whRaw.length,
        warehouseInStock: whInStockCount,
        frozenPlans: frozenRaw.length,
        draftPlans: draftRaw.length,
        dispatchPending: pendingDispatch.length,
        dispatchTotalRecent: dispatchRaw.length,
        billsRecent: billsRaw.length,
        ledgersActive: ledgersRaw.length,
        khataContacts: khataRaw.length,
        unresolvedExceptions: exceptionsRaw.length,
        unresolvedMismatches: mismatchesRaw.length,
        openTasks: tasksRaw.length,
      },
      domains,
    };

    // Persist full snapshot + per-domain slices into Local VPS Redis (sub-millisecond reads, zero external quota)
    // AND separately pre-warm strictly sanitized Public-Link-Safe container & receipt keys (ZERO cross-leakage!)
    const pubExp = Date.now() + 240 * 1000;
    const pubContPairs: Array<[string, PublicSafeContainerTrack]> = [];
    for (const c of containersRaw) {
      const alias = String(c.container || '').trim();
      if (!alias) continue;
      const safeObj: PublicSafeContainerTrack = {
        container: alias,
        eta: String(c.eta || c.destinationDate || 'Pending').trim(),
        status: c.isDelivered || /delivered/i.test(String(c.status || '')) ? 'Delivered' : 'In Transit',
        isDelivered: Boolean(c.isDelivered || /delivered/i.test(String(c.status || ''))),
        deliveryDate: String(c.deliveryDate || '').trim(),
        shippedFrom: sanitizePublicLocation(String(c.shippedFrom || 'China')),
        shippedTo: sanitizePublicLocation(String(c.shippedTo || 'India')),
      };
      const k1 = normTrackKey(alias);
      if (k1) {
        l1PublicContainers.set(k1, { val: safeObj, exp: pubExp });
        pubContPairs.push([k1, safeObj]);
      }
      // Also allow USI-380 / USSI-380 interchangeable lookup
      const uM = /^USS?I0*(\d{1,5})$/.exec(k1);
      if (uM) {
        for (const alt of [`USI${uM[1]}`, `USSI${uM[1]}`]) {
          if (alt !== k1) {
            l1PublicContainers.set(alt, { val: safeObj, exp: pubExp });
            pubContPairs.push([alt, safeObj]);
          }
        }
      }
    }

    const pubRcptPairs: Array<[string, PublicSafeReceiptTrack]> = [];
    for (const s of recentShipmentsRaw) {
      const rcpt = String(s.receipt || '').trim();
      if (!rcpt) continue;
      const rk = normTrackKey(rcpt);
      if (!rk) continue;
      const safeR: PublicSafeReceiptTrack = {
        receipt: rcpt,
        container: String(s.container || '').trim(),
        commodity: String(s.english || s.commodity || 'General Cargo').trim().slice(0, 60),
        quantity: Number(s.quantity || 0) || 0,
        weight: s.weight ? `${s.weight} KG` : '',
        volume: s.volume ? `${s.volume} CBM` : '',
        eta: String(s.eta || s.destinationDate || 'Pending').trim(),
        status: s.isDelivered || /delivered/i.test(String(s.status || '')) ? 'Delivered' : 'In Transit',
        isDelivered: Boolean(s.isDelivered || /delivered/i.test(String(s.status || ''))),
        deliveryDate: String(s.deliveryDate || '').trim(),
      };
      l1PublicReceipts.set(rk, { val: safeR, exp: pubExp });
      pubRcptPairs.push([rk, safeR]);
    }

    if (isLocalRedisConfigured()) {
      try {
        snapshot.storageBackend = 'local_redis';
        await localRedisCommand(['SET', SNAPSHOT_REDIS_KEY, JSON.stringify(snapshot), 'EX', SNAPSHOT_TTL_SECONDS]);
        await Promise.all(
          (Object.keys(domains) as VipAdminDomainKey[]).map((dk) =>
            localRedisCommand([
              'SET',
              `${DOMAIN_KEY_PREFIX}${dk}`,
              JSON.stringify(domains[dk]),
              'EX',
              SNAPSHOT_TTL_SECONDS,
            ]).catch(() => null),
          ),
        );
        // Write public-safe tracking keys in small parallel batches (zero sensitive data!)
        const writePublicBatch = async (items: Array<[string, any]>, prefix: string) => {
          for (let i = 0; i < items.length; i += 25) {
            const slice = items.slice(i, i + 25);
            await Promise.all(
              slice.map(([k, v]) =>
                localRedisCommand(['SET', `${prefix}${k}`, JSON.stringify(v), 'EX', PUBLIC_TRACK_TTL_SECONDS]).catch(() => null),
              ),
            );
          }
        };
        await writePublicBatch(pubContPairs, PUBLIC_CONT_KEY_PREFIX);
        await writePublicBatch(pubRcptPairs, PUBLIC_RCPT_KEY_PREFIX);
        await localRedisCommand([
          'SET',
          PUBLIC_META_KEY,
          JSON.stringify({
            updatedAt: iso,
            publicContainersCached: pubContPairs.length,
            publicReceiptsCached: pubRcptPairs.length,
          }),
          'EX',
          PUBLIC_TRACK_TTL_SECONDS,
        ]).catch(() => null);
      } catch {
        snapshot.storageBackend = 'memory_only';
      }
    }

    l1Snapshot = { data: snapshot, expiresAt: Date.now() + 180 * 1000 };
    return snapshot;
  })();

  try {
    return await inFlightBuild;
  } finally {
    inFlightBuild = null;
  }
}

/**
 * Instant sub-millisecond read from L1 -> Local VPS Redis -> DB rebuild.
 */
export async function getVipAdminRedisSnapshot(): Promise<VipAdminRedisSnapshot> {
  if (l1Snapshot && l1Snapshot.expiresAt > Date.now()) {
    return l1Snapshot.data;
  }
  if (isLocalRedisConfigured()) {
    try {
      const raw = await localRedisCommand(['GET', SNAPSHOT_REDIS_KEY]);
      if (raw && typeof raw === 'string') {
        const parsed = JSON.parse(raw) as VipAdminRedisSnapshot;
        if (parsed && parsed.domains && parsed.counts) {
          l1Snapshot = { data: parsed, expiresAt: Date.now() + 120 * 1000 };
          return parsed;
        }
      }
    } catch {
      // fall through to rebuild
    }
  }
  return refreshVipAdminRedisSnapshot();
}

/**
 * Maps ANY VIP WhatsApp question (Hindi / Hinglish / English) to the exact relevant
 * application domains pre-warmed in Redis.
 */
export function detectVipAdminQueryDomains(query: string): VipAdminDomainKey[] {
  const q = String(query || '');
  const matched: VipAdminDomainKey[] = [];

  if (/\b(dispatch|dispatcher|gaadi|gadi|truck|vehicle|transport|lr\b|delivery\s*pending|bhejna)\b|डिस्पैच|गाड़ी|ट्रक/i.test(q)) {
    matched.push('dispatch');
  }
  if (/\b(bill|bills|billing|invoice|gst|igst|cgst|sgst|eway|e-way|taxable|biller)\b|बिल|इनवॉइस|जीएसटी|ई-वे/i.test(q)) {
    matched.push('billing');
  }
  if (/\b(account|accounting|ledger|khata|balance|payment|due|dues|outstanding|receivable|payable|paisa|paise|lena|dena|hisab|hisaab)\b|खाता|हिसाब|बैलेंस|पेमेंट|लेना|देना|बकाया|लेजर/i.test(q)) {
    matched.push('accounting');
  }
  if (/\b(exception|mismatch|variance|error|issue|problem|gadbad|shortage|missing|overdue|delayed|late|stuck)\b|एक्सेप्शन|गड़बड़|मिसमैच|देरी|लेट/i.test(q)) {
    matched.push('exceptions');
  }
  if (/\b(clearance|clear|customs|be\b|port|icd|nhava|sheva|mundra|khatuwas|tkd|rail\s*out|duty|hsn)\b|क्लियरेंस|कस्टम|पोर्ट|खटुवास/i.test(q)) {
    matched.push('clearance');
  }
  if (/\b(loading\s*plan|frozen|draft\s*plan)\b|लोडिंग\s*प्लान/i.test(q)) {
    matched.push('loading_plans');
  }
  if (/\b(task|tasks|todo|pending\s*work|kaam)\b|टास्क|पेंडिंग\s*काम/i.test(q)) {
    matched.push('tasks');
  }
  if (/\b(all\s*container|active\s*container|transit|kitne\s*container|kaunse\s*container|container\s*list|arriving|weekly\s*arrival|upcoming)\b|कितने\s*कंटेनर|कंटेनर\s*लिस्ट|ट्रांजिट/i.test(q)) {
    matched.push('containers');
  }
  if (/\b(all\s*warehouse|china\s*warehouse|total\s*stock|overall\s*stock|warehouse\s*summary|kitna\s*maal\s*hai)\b|सभी\s*वेयरहाउस|कुल\s*स्टॉक|टोटल\s*स्टॉक/i.test(q)) {
    matched.push('warehouses');
  }
  if (
    matched.length === 0 &&
    /\b(dashboard|overview|summary|status|report|aaj\s*kya|today\s*summary|sab\s*batao|full\s*update|company\s*status)\b|डैशबोर्ड|समरी|ओवरव्यू|आज\s*का\s*अपडेट|पूरा\s*स्टेटस/i.test(q)
  ) {
    matched.push('executive');
  }

  return Array.from(new Set(matched));
}

export function buildVipQaRedisKey(normalizedQuery: string, lang: string): string {
  const hash = crypto
    .createHash('sha1')
    .update(`${lang}:${normalizedQuery.toLowerCase().replace(/\s+/g, ' ').trim()}`)
    .digest('hex')
    .slice(0, 20);
  return `${VIP_QA_KEY_PREFIX}${hash}`;
}

export async function getCachedVipQaReply(query: string, lang: string): Promise<string | null> {
  if (!isLocalRedisConfigured()) return null;
  try {
    const key = buildVipQaRedisKey(query, lang);
    const val = await localRedisCommand(['GET', key]);
    return val && typeof val === 'string' && val.length >= 10 ? val : null;
  } catch {
    return null;
  }
}

export async function setCachedVipQaReply(query: string, lang: string, replyText: string): Promise<void> {
  if (!isLocalRedisConfigured() || !replyText || replyText.length < 10) return;
  try {
    const key = buildVipQaRedisKey(query, lang);
    await localRedisCommand(['SET', key, replyText.slice(0, 6000), 'EX', VIP_QA_TTL_SECONDS]);
  } catch {
    // non-fatal
  }
}

/**
 * Strictly PUBLIC-LINK-SAFE Redis lookup for unregistered WhatsApp customers.
 * Uses an isolated namespace (`pub:track:*`) containing ONLY sanitized ETA/Status/Commodity/CTN/Weight/CBM.
 * NEVER exposes ISO container codes, B/L numbers, shipping lines, internal ports/Khatuwas, buying rates, or other parties.
 */
export async function lookupPublicSafeRedisContainer(containerAlias: string): Promise<PublicSafeContainerTrack | null> {
  const k = normTrackKey(containerAlias);
  if (!k || /^[A-Z]{4}\d{7}$/.test(k)) return null; // Never match ISO container numbers for unregistered public customers
  const hit = l1PublicContainers.get(k);
  if (hit && hit.exp > Date.now()) return hit.val;
  if (!isLocalRedisConfigured()) return null;
  try {
    const raw = await localRedisCommand(['GET', `${PUBLIC_CONT_KEY_PREFIX}${k}`]);
    if (raw && typeof raw === 'string') {
      const parsed = JSON.parse(raw) as PublicSafeContainerTrack;
      if (parsed && parsed.container) {
        l1PublicContainers.set(k, { val: parsed, exp: Date.now() + 180 * 1000 });
        return parsed;
      }
    }
  } catch {
    // non-fatal
  }
  return null;
}

export async function lookupPublicSafeRedisReceipt(receiptNo: string): Promise<PublicSafeReceiptTrack | null> {
  const k = normTrackKey(receiptNo);
  if (!k) return null;
  const hit = l1PublicReceipts.get(k);
  if (hit && hit.exp > Date.now()) return hit.val;
  if (!isLocalRedisConfigured()) return null;
  try {
    const raw = await localRedisCommand(['GET', `${PUBLIC_RCPT_KEY_PREFIX}${k}`]);
    if (raw && typeof raw === 'string') {
      const parsed = JSON.parse(raw) as PublicSafeReceiptTrack;
      if (parsed && parsed.receipt) {
        l1PublicReceipts.set(k, { val: parsed, exp: Date.now() + 180 * 1000 });
        return parsed;
      }
    }
  } catch {
    // non-fatal
  }
  return null;
}

