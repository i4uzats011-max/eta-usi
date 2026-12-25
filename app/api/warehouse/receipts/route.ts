import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import { triggerLiveLoadingPlanRecalculation } from '@/lib/warehouseLoadingHook';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import Warehouse from '@/models/Warehouse';
import Shipment from '@/models/Shipment';
import Container from '@/models/Container';
import { isStaffOrAdminAuthenticated, isSuperAdminAuthenticated, getAuthenticatedUser } from '@/lib/auth';
import { recordEditLog } from '@/lib/auditLog';
import {
  translateCommodity,
  translatePackaging,
  translateWarehouse,
  translateMark,
  hasChineseCharacters,
} from '@/lib/translate';
import { indexSingleWarehouseReceipt, deleteSingleWarehouseReceipt } from '@/lib/typesense';
import { calculateReceiptBalance } from '@/lib/metricUtils';
import {
  buildSimpleEnglishClearanceRemark,
  ensureAiVerificationForCommodities,
  loadRemarkComputationContext,
} from '@/lib/salesClearanceRemarkEngine';
import {
  fetchSingleReceiptFromChina,
  syncRecentChinaUpdatesIfStale,
} from '@/lib/chinaSyncEngine';
import { resolveRowCostTag } from '@/lib/costTagLookup';
import { ensureWarehouseEntryDbPriorsLoaded, evaluateWarehouseEntryAnomaly } from '@/lib/warehouseEntryMlModel';
import { computeReceiptUniqueKey, formatReceiptUniqueLabel } from '@/lib/receiptUniqueKey';
import { bumpAppCacheVersion, cachedAppFetch } from '@/lib/redis';
import { canonicalWarehouseGroup } from '@/lib/warehouseStockReconciler';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// GET: Fetch China Warehouse Inward Receipts
export async function GET(req: NextRequest) {
  if (!isStaffOrAdminAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const warehouse = searchParams.get('warehouse')?.trim();
  const status = searchParams.get('status')?.trim();
  const search = searchParams.get('search')?.trim();
  const daysParam = searchParams.get('days')?.trim();
  const limitParam = searchParams.get('limit');
  const pageParam = searchParams.get('page');

  try {
    await connectToDatabase();
    await ensureWarehouseEntryDbPriorsLoaded();

    const page = Math.max(1, parseInt(pageParam || '1', 10) || 1);
    const limit = Math.min(Math.max(1, parseInt(limitParam || '250', 10) || 250), 1500);
    const skip = (page - 1) * limit;
    const isRecentWindowOnly = !search && daysParam !== 'all';
    const recentDays = isRecentWindowOnly
      ? Math.min(365, Math.max(1, parseInt(daysParam || '15', 10) || 15))
      : null;

    const payload = await cachedAppFetch(
      'warehouse',
      `receipts:${warehouse || 'ALL'}:${status || 'all'}:${daysParam || '15'}:p${page}:l${limit}`,
      45,
      async () => {
    const query: Record<string, any> = { quantity: { $gt: 0 } };

    if (warehouse && warehouse !== 'ALL') {
      query.warehouse = new RegExp(`^${warehouse.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
    }

    if (status && status !== 'all') {
      query.status = status;
    }

    if (search) {
      const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(escaped, 'i');
      query.$or = [
        { receipt: regex },
        { warehouse: regex },
        { warehouseEntry: regex },
        { commodity: regex },
        { chinese: regex },
        { english: regex },
        { mainMarka: regex },
        { subMarka: regex },
        { 'items.itemName': regex },
        { 'items.english': regex },
        { 'items.chinese': regex },
      ];
    } else if (recentDays !== null) {
      const cutoffDate = new Date(Date.now() - recentDays * 86_400_000);
      const cutoffIso10 = cutoffDate.toISOString().slice(0, 10);
      query.$or = [
        { date: { $gte: cutoffIso10 } },
        { uploadedAt: { $gte: cutoffDate } },
      ];
    }

    let [totalCount, receipts, distinctWarehouses] = await Promise.all([
      WarehouseReceipt.countDocuments(query),
      WarehouseReceipt.find(query)
        .select(
          'receipt party warehouse warehouseEntry date quantity loadedQuantity remainingQuantity weight loadedWeight remainingWeight volume loadedVolume remainingVolume commodity chinese english packaging mainMarka subMarka items status stockstatus deliveryDate isDelivered notes remarks isLabblerGoods rate rateFixed totalCost cost goodsItems uploadedAt phone costTag costTagDetails partyProfileTag partyProfileDetails aiClearanceDetails'
        )
        .sort({ uploadedAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      WarehouseReceipt.distinct('warehouse', { quantity: { $gt: 0 } }),
    ]);

    // If searching for a specific receipt number (e.g. 261202025) and missing locally, auto-fetch on the spot from China portal
    if (search && /^[A-Z0-9-]{5,24}$/i.test(search) && totalCount === 0) {
      const autoFetched = await fetchSingleReceiptFromChina(search, warehouse || 'ALL').catch(() => null);
      if (autoFetched?.success) {
        [totalCount, receipts] = await Promise.all([
          WarehouseReceipt.countDocuments(query),
          WarehouseReceipt.find(query)
            .select(
              'receipt party warehouse warehouseEntry date quantity loadedQuantity remainingQuantity weight loadedWeight remainingWeight volume loadedVolume remainingVolume commodity chinese english packaging mainMarka subMarka items status stockstatus deliveryDate isDelivered notes remarks isLabblerGoods rate rateFixed totalCost cost goodsItems uploadedAt phone'
            )
            .sort({ uploadedAt: -1 })
            .skip(skip)
            .limit(limit)
            .lean(),
        ]);
      }
    } else if (!search) {
      // China portal sync runs hourly on /api/cron/china-sync inside IST operating hours (never block interactive reads)
    }

    // Attach active container allocations to each receipt using indexed $in queries (never O(N) RegExp $or!)
    const receiptIds = receipts.map((r: any) => r._id);
    const receiptNoVariants = new Set<string>();
    for (const r of receipts as any[]) {
      const rec = String(r.receipt || '').trim();
      if (!rec) continue;
      receiptNoVariants.add(rec);
      receiptNoVariants.add(rec.toUpperCase());
      receiptNoVariants.add(rec.toLowerCase());
    }
    const receiptNos = Array.from(receiptNoVariants);

    const activeShipments =
      receiptIds.length === 0
        ? []
        : await Shipment.find({
            $or: [
              { receiptId: { $in: receiptIds } },
              ...(receiptNos.length > 0 ? [{ receipt: { $in: receiptNos } }] : []),
            ],
          })
            .select('receipt receiptId warehouse container containerNumber shippingLine quantity weight volume commodity english goodsItems isDelivered deliveryDate status')
            .lean();

    const containerMapById = new Map<string, Array<any>>();
    const containerMapByWarehouseAndNum = new Map<string, Array<any>>();

    for (const s of activeShipments) {
      const entry = {
        container: s.container,
        containerNumber: s.containerNumber || '',
        shippingLine: s.shippingLine || 'MSC',
        quantity: s.quantity || '0',
        weight: s.weight || '',
        volume: s.volume || '',
        commodity: s.commodity || '',
        english: s.english || '',
        goodsItems: s.goodsItems || [],
        warehouse: s.warehouse || '',
        isDelivered: Boolean(s.isDelivered),
        deliveryDate: s.deliveryDate || '',
        status: s.status || '',
      };
      if (s.receiptId) {
        const idKey = String(s.receiptId);
        if (!containerMapById.has(idKey)) containerMapById.set(idKey, []);
        containerMapById.get(idKey)!.push(entry);
      }
      if (s.receipt && s.warehouse) {
        const compositeKey = `${canonicalWarehouseGroup(s.warehouse)}___${s.receipt.trim().toUpperCase()}`;
        if (!containerMapByWarehouseAndNum.has(compositeKey)) containerMapByWarehouseAndNum.set(compositeKey, []);
        containerMapByWarehouseAndNum.get(compositeKey)!.push(entry);
      }
    }

    const enhancedReceipts = receipts.map((r: any) => {
      const idKey = String(r._id);
      const rWhGroup = canonicalWarehouseGroup(r.warehouse);
      const compositeKey = `${rWhGroup}___${(r.receipt || '').trim().toUpperCase()}`;

      let rawContainers = containerMapById.get(idKey);
      // Filter out any cross-warehouse contamination while matching canonical warehouse aliases (RS-21=GZ=Guangzhou, AS-14=YW=Yiwu)
      if (rawContainers && rWhGroup) {
        rawContainers = rawContainers.filter((c) => !c.warehouse || canonicalWarehouseGroup(c.warehouse) === rWhGroup);
      }
      const containers = (rawContainers && rawContainers.length > 0)
        ? rawContainers
        : (containerMapByWarehouseAndNum.get(compositeKey) || []);

      const bal = calculateReceiptBalance(r, containers);

      // Calculate actual delivered cartons
      let actualDelivered = 0;
      for (const c of containers) {
        if (c.isDelivered) {
          const q = parseInt(String(c.quantity || 0), 10);
          if (!isNaN(q)) actualDelivered += q;
        }
      }

      const totalQty = r.quantity || 0;
      const loaded = bal.loadedQty;
      const remaining = bal.balanceQty;

      let status = 'Received in Warehouse';
      let isDelivered = false;

      if (actualDelivered > 0) {
        if (actualDelivered >= totalQty && totalQty > 0 && remaining === 0) {
          status = 'Delivered';
          isDelivered = true;
        } else {
          status = 'Partially Delivered';
          isDelivered = false;
        }
      } else if (containers.length > 0 && loaded > 0) {
        if (loaded >= totalQty && totalQty > 0) {
          status = 'Fully Loaded';
        } else {
          status = 'Partially Loaded';
        }
      }

      return {
        ...r,
        loadedQuantity: loaded,
        remainingQuantity: remaining,
        deliveredQuantity: actualDelivered,
        loadedVolume: bal.loadedCbm,
        remainingVolume: bal.balanceCbm,
        loadedWeight: bal.loadedWeight,
        remainingWeight: bal.balanceWeight,
        balanceItem: {
          name: bal.balanceName,
          ctn: bal.balanceQty,
          cbm: bal.balanceCbm,
          weight: bal.balanceWeight,
        },
        ...(bal.loadedItems.length > 0 ? { loadedItems: bal.loadedItems } : {}),
        isDelivered,
        status,
        warehouseEntryAnomaly: evaluateWarehouseEntryAnomaly({
          english: r.english,
          commodity: r.commodity,
          weight: r.weight,
          volume: r.volume,
          quantity: r.quantity,
        }),
        ...resolveRowCostTag({
          receipt: r.receipt,
          commodity: r.english || r.commodity || '',
          mainMarka: r.mainMarka || '',
          warehouse: r.warehouse || '',
          date: r.date || '',
          weight: r.weight || '',
          volume: r.volume || '',
          existingCostTag: r.costTag,
          existingCostTagDetails: r.costTagDetails,
          existingPartyProfileTag: r.partyProfileTag,
          existingPartyProfileDetails: r.partyProfileDetails,
          hsnCode: r.aiClearanceDetails?.hsnCode,
          isDelivered,
        }),
        containers: containers.map((c) => ({
          container: c.container,
          containerNumber: c.containerNumber,
          shippingLine: c.shippingLine,
          quantity: c.quantity,
        })),
      };
    });

    distinctWarehouses.sort();

    return {
      success: true,
      count: enhancedReceipts.length,
      totalCount,
      recentDays,
      isRecentWindowOnly,
      pagination: {
        page,
        limit,
        totalCount,
        totalPages: Math.max(1, Math.ceil(totalCount / limit)),
        hasMore: skip + enhancedReceipts.length < totalCount,
      },
      receipts: enhancedReceipts,
      warehouses: distinctWarehouses.filter(Boolean),
    };
      },
      { bypassCache: Boolean(search) || searchParams.get('refresh') === '1' }
    );

    return NextResponse.json(payload);
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Failed to fetch warehouse receipts' }, { status: 500 });
  }
}

// POST: Create or Edit Warehouse Inward Receipt
export async function POST(req: NextRequest) {
  if (!isSuperAdminAuthenticated(req)) {
    return NextResponse.json(
      { error: 'Forbidden: Any change in data can only be made by Super Admin.' },
      { status: 403 }
    );
  }

  try {
    const body = await req.json();
    const { receipt, warehouse, quantity, commodity, packaging, mainMarka, subMarka, loadIntoPlan, loadingPlan, ...rest } = body;

    if (!receipt || !String(receipt).trim()) {
      return NextResponse.json({ error: 'Receipt number is mandatory. An entry cannot be created without a receipt number.' }, { status: 400 });
    }

    if (!body.date || !String(body.date).trim()) {
      return NextResponse.json({ error: 'Receipt Date is mandatory. An entry cannot be created without a receipt date.' }, { status: 400 });
    }

    if (!warehouse || !String(warehouse).trim() || String(warehouse).trim() === 'ALL') {
      return NextResponse.json(
        { error: 'China Warehouse selection is strictly mandatory. You cannot enter received goods until a warehouse is created and selected.' },
        { status: 400 }
      );
    }

    const cleanPlan = loadingPlan ? String(loadingPlan).trim().toUpperCase() : '';
    if (loadIntoPlan && !cleanPlan) {
      return NextResponse.json(
        { error: 'Loading Plan Number (Internal Container Number) is mandatory when loading goods into a plan.' },
        { status: 400 }
      );
    }

    await connectToDatabase();

    const totalWarehouses = await Warehouse.countDocuments();
    if (totalWarehouses === 0) {
      return NextResponse.json(
        { error: 'No warehouse found in system. You cannot enter received goods until at least one China warehouse is created. Please create a warehouse first.' },
        { status: 400 }
      );
    }

    const cleanReceipt = receipt.trim();
    const cleanWarehouse = translateWarehouse(warehouse.trim());
    const qtyNumber = parseInt(String(quantity || 0), 10) || 0;

    // Verify warehouse exists in Warehouse collection
    const whDoc = await Warehouse.findOne({
      name: new RegExp(`^${cleanWarehouse.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
    });
    if (!whDoc) {
      return NextResponse.json(
        { error: `Warehouse '${cleanWarehouse}' does not exist in the system. Please create the warehouse first before receiving goods.` },
        { status: 400 }
      );
    }

    // Chinese to English translation
    const rawCommodity = commodity ? String(commodity).trim() : '';
    const { english: translatedEnglish, chinese: translatedChinese } = translateCommodity(rawCommodity);
    const finalEnglish = (rest.english && rest.english !== 'General Merchandise' && !hasChineseCharacters(rest.english)) ? rest.english : translatedEnglish;
    const finalChinese = rest.chinese || translatedChinese;
    const finalPackaging = translatePackaging(packaging);
    const finalMainMark = translateMark(mainMarka);
    const finalSubMark = translateMark(subMarka);

    // Process multiple items if provided
    const rawItems = Array.isArray(body.items) ? body.items : [];
    const processedItems = rawItems
      .filter((it: any) => it && (it.itemName || it.commodity || it.english || it.quantity))
      .map((it: any) => {
        const rawName = String(it.itemName || it.commodity || it.english || '').trim();
        const { english: itEn, chinese: itCn } = translateCommodity(rawName);
        return {
          itemName: rawName,
          english: (it.english && it.english !== 'General Merchandise' && !hasChineseCharacters(it.english)) ? it.english : itEn,
          chinese: it.chinese || itCn,
          quantity: parseInt(String(it.quantity || 0), 10) || 0,
          packaging: translatePackaging(it.packaging || packaging || 'Carton'),
          weight: it.weight ? String(it.weight).trim() : '',
          volume: it.volume ? String(it.volume).trim() : '',
          rate: it.rate !== undefined ? it.rate : '',
          rateUnit: it.rateUnit || 'CTN',
          cost: it.cost !== undefined ? it.cost : '',
          remarks: it.remarks ? String(it.remarks).trim() : '',
          mainMarka: it.mainMarka ? translateMark(it.mainMarka) : finalMainMark,
          subMarka: it.subMarka ? translateMark(it.subMarka) : finalSubMark,
        };
      });

    // If multiple items provided, auto-calculate total quantity and composite commodity string
    let effectiveQuantity = qtyNumber;
    let effectiveCommodity = finalEnglish;
    let effectiveChinese = finalChinese;

    if (processedItems.length > 0) {
      const itemsSum = processedItems.reduce((sum: number, it: any) => sum + (it.quantity || 0), 0);
      if (itemsSum > 0) {
        effectiveQuantity = itemsSum;
      }
      if (!rawCommodity || rawCommodity === 'General Goods') {
        effectiveCommodity = processedItems.map((it: any) => `${it.itemName}${it.quantity ? ` (${it.quantity} CTN)` : ''}`).join(', ');
        effectiveChinese = processedItems.map((it: any) => it.chinese).filter(Boolean).join(', ');
      }
    }

    const targetId = rest.id || rest._id || body.id || body._id;
    const isEditMode = Boolean(targetId);
    const cleanDateStr = String(body.date || '').trim().slice(0, 10);
    const candidateUniqueKey = computeReceiptUniqueKey({
      warehouse: cleanWarehouse,
      receipt: cleanReceipt,
      date: cleanDateStr,
      mainMarka: finalMainMark,
      subMarka: finalSubMark,
    });

    // Safely drop legacy 2-field unique index (receipt_1_warehouse_1) if still present in MongoDB
    await WarehouseReceipt.collection.dropIndex('receipt_1_warehouse_1').catch(() => null);

    // Enforce 4-part unique definition: Warehouse Name + Receipt No. + Date + Marks = ALWAYS UNIQUE
    let existingInSameWarehouse = candidateUniqueKey
      ? await WarehouseReceipt.findOne({ receiptUniqueKey: candidateUniqueKey })
      : null;

    if (!existingInSameWarehouse) {
      const sameRecWhCandidates = await WarehouseReceipt.find({
        receipt: new RegExp(`^${cleanReceipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
        warehouse: new RegExp(`^${cleanWarehouse.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
      });
      existingInSameWarehouse =
        sameRecWhCandidates.find(
          (cand) =>
            computeReceiptUniqueKey({
              warehouse: cand.warehouse,
              receipt: cand.receipt,
              date: cand.date,
              mainMarka: cand.mainMarka,
              subMarka: cand.subMarka,
            }) === candidateUniqueKey
        ) || null;
    }

    const isExistingDifferentDoc = Boolean(existingInSameWarehouse && (!isEditMode || String(existingInSameWarehouse._id) !== String(targetId)));
    const shouldAppendStock = Boolean(existingInSameWarehouse && (body.appendStock || body.addFoundStock || body.allowAppend));

    if (isExistingDifferentDoc && !shouldAppendStock) {
      const uniqueDesc = formatReceiptUniqueLabel({
        warehouse: cleanWarehouse,
        receipt: cleanReceipt,
        date: cleanDateStr,
        mainMarka: finalMainMark,
        subMarka: finalSubMark,
      });
      return NextResponse.json(
        {
          error: `Duplicate Receipt Error: (${uniqueDesc}) already exists. Warehouse Name + Receipt No. + Date + Marks must always be unique.`,
          isDuplicate: true,
          receipt: cleanReceipt,
          warehouse: cleanWarehouse,
          date: cleanDateStr,
          marks: finalMainMark || finalSubMark || '',
          existingReceipt: {
            _id: existingInSameWarehouse!._id,
            receipt: existingInSameWarehouse!.receipt,
            warehouse: existingInSameWarehouse!.warehouse,
            date: existingInSameWarehouse!.date,
            mainMarka: existingInSameWarehouse!.mainMarka,
            quantity: existingInSameWarehouse!.quantity,
            loadedQuantity: existingInSameWarehouse!.loadedQuantity || 0,
            remainingQuantity: existingInSameWarehouse!.remainingQuantity || 0,
            status: existingInSameWarehouse!.status,
            isDelivered: Boolean(existingInSameWarehouse!.isDelivered),
            party: existingInSameWarehouse!.party,
          },
          canAppend: true,
        },
        { status: 400 }
      );
    }

    if (shouldAppendStock && existingInSameWarehouse) {
      // Staff is adjusting godown stock (can add positive or negative quantities, weights, volumes)
      const addedQty = effectiveQuantity;
      const newTotalQty = (existingInSameWarehouse.quantity || 0) + addedQty;

      // Recalculate mapped shipments
      const mappedShipments = await Shipment.find({
        $or: [
          { receiptId: existingInSameWarehouse._id },
          {
            receipt: new RegExp(`^${cleanReceipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
            warehouse: new RegExp(`^${cleanWarehouse.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
          },
        ],
      });
      const actualLoaded = mappedShipments.reduce((sum, s) => sum + (parseInt(String(s.quantity || 0), 10) || 0), 0);
      const deliveredShipments = mappedShipments.filter((s) => Boolean(s.isDelivered));

      if (newTotalQty < actualLoaded) {
        return NextResponse.json(
          {
            error: `Cannot reduce total quantity (${newTotalQty} CTN) below already loaded quantity (${actualLoaded} CTN). At most you can reduce ${existingInSameWarehouse.quantity - actualLoaded} CTN.`,
          },
          { status: 400 }
        );
      }

      if (newTotalQty < 0) {
        return NextResponse.json(
          {
            error: `Total quantity cannot be negative (${newTotalQty} CTN).`,
          },
          { status: 400 }
        );
      }

      existingInSameWarehouse.quantity = newTotalQty;
      existingInSameWarehouse.loadedQuantity = actualLoaded;
      existingInSameWarehouse.remainingQuantity = Math.max(0, newTotalQty - actualLoaded);

      if (existingInSameWarehouse.remainingQuantity > 0) {
        existingInSameWarehouse.isDelivered = false;
        existingInSameWarehouse.status = deliveredShipments.length > 0 ? 'Partially Delivered' : (actualLoaded > 0 ? 'Partially Loaded' : 'Received in Warehouse');
        existingInSameWarehouse.stockstatus = deliveredShipments.length > 0 ? 'Partially Delivered' : (actualLoaded > 0 ? 'Partially Dispatched' : 'In Stock');
      } else {
        if (actualLoaded > 0 && deliveredShipments.length > 0 && deliveredShipments.length === mappedShipments.length) {
          existingInSameWarehouse.isDelivered = true;
          existingInSameWarehouse.status = 'Delivered';
          existingInSameWarehouse.stockstatus = 'Delivered';
        } else if (actualLoaded > 0) {
          existingInSameWarehouse.isDelivered = false;
          existingInSameWarehouse.status = 'Fully Loaded';
          existingInSameWarehouse.stockstatus = 'Dispatched';
        } else {
          existingInSameWarehouse.isDelivered = false;
          existingInSameWarehouse.status = 'Received in Warehouse';
          existingInSameWarehouse.stockstatus = 'In Stock';
        }
      }

      // Add or reduce weight (KG) and volume (CBM)
      const addedWeightNum = parseFloat(String(body.addedWeight !== undefined ? body.addedWeight : (body.weight || 0))) || 0;
      const addedVolumeNum = parseFloat(String(body.addedVolume !== undefined ? body.addedVolume : (body.volume || 0))) || 0;

      if (addedWeightNum !== 0) {
        const curWeightNum = parseFloat(String(existingInSameWarehouse.weight || 0)) || 0;
        const newWeightNum = Math.max(0, Math.round((curWeightNum + addedWeightNum) * 1000) / 1000);
        existingInSameWarehouse.weight = String(newWeightNum);
      }
      if (addedVolumeNum !== 0) {
        const curVolumeNum = parseFloat(String(existingInSameWarehouse.volume || 0)) || 0;
        const newVolumeNum = Math.max(0, Math.round((curVolumeNum + addedVolumeNum) * 1000) / 1000);
        existingInSameWarehouse.volume = String(newVolumeNum);
      }

      await existingInSameWarehouse.save();

      // Update all mapped shipments to isSplit: true and update originalTotalQuantity
      await Shipment.updateMany(
        {
          $or: [
            { receiptId: existingInSameWarehouse._id },
            {
              receipt: new RegExp(`^${cleanReceipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
              warehouse: new RegExp(`^${cleanWarehouse.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
            },
          ],
        },
        {
          $set: {
            isSplit: true,
            originalTotalQuantity: String(newTotalQty),
          },
        }
      );

      // If user chose to immediately load the newly found packages into a container plan:
      if (loadIntoPlan && cleanPlan && addedQty > 0) {
        let containerDoc = await Container.findOne({ container: cleanPlan });
        if (!containerDoc) {
          containerDoc = await Container.create({
            container: cleanPlan,
            planNumber: cleanPlan,
            containerNumber: '',
            shippingLine: 'MSC',
            warehouse: cleanWarehouse,
            planStatus: 'Planning',
            isFinalized: false,
            shippedFrom: `${cleanWarehouse}, China`,
            shippedTo: 'Nhava Sheva / Mundra, India',
            status: 'Planning',
            eta: 'Pending',
            totalQuantity: 0,
            shipmentCount: 0,
          });
        }

        await Shipment.create({
          receipt: cleanReceipt,
          receiptId: existingInSameWarehouse._id,
          party: existingInSameWarehouse.party || 'General Party',
          container: cleanPlan,
          containerNumber: containerDoc.containerNumber || '',
          shippingLine: containerDoc.shippingLine || 'MSC',
          stockstatus: 'Dispatched',
          warehouse: cleanWarehouse,
          date: existingInSameWarehouse.date || new Date().toISOString().split('T')[0],
          quantity: String(addedQty),
          originalTotalQuantity: String(newTotalQty),
          isSplit: true,
          splitIndex: mappedShipments.length + 1,
          weight: rest.weight || existingInSameWarehouse.weight || '',
          volume: rest.volume || existingInSameWarehouse.volume || '',
          commodity: existingInSameWarehouse.commodity || finalEnglish,
          chinese: existingInSameWarehouse.chinese || finalChinese,
          english: existingInSameWarehouse.english || finalEnglish,
          packaging: existingInSameWarehouse.packaging || finalPackaging,
          subMarka: existingInSameWarehouse.subMarka || finalSubMark,
          mainMarka: existingInSameWarehouse.mainMarka || finalMainMark,
          shippedTo: 'Nhava Sheva / Mundra, India',
          status: 'Loaded',
          eta: containerDoc.eta || 'Pending',
          uploadedAt: new Date(),
        });

        existingInSameWarehouse.loadedQuantity += addedQty;
        existingInSameWarehouse.remainingQuantity = Math.max(0, newTotalQty - existingInSameWarehouse.loadedQuantity);
        if (existingInSameWarehouse.remainingQuantity === 0) {
          existingInSameWarehouse.status = deliveredShipments.length > 0 ? 'Partially Delivered' : 'Fully Loaded';
          existingInSameWarehouse.stockstatus = deliveredShipments.length > 0 ? 'Partially Delivered' : 'Dispatched';
        }
        await existingInSameWarehouse.save();

        const totalQty = await Shipment.aggregate([
          { $match: { container: cleanPlan } },
          { $group: { _id: null, total: { $sum: { $toDouble: { $ifNull: ['$quantity', '0'] } } }, count: { $sum: 1 } } },
        ]);
        if (totalQty.length > 0) {
          await Container.updateOne(
            { container: cleanPlan },
            { $set: { totalQuantity: totalQty[0].total, shipmentCount: totalQty[0].count } }
          );
        }
      }

      indexSingleWarehouseReceipt(existingInSameWarehouse).catch(() => {});

      const parts: string[] = [];
      if (addedQty !== 0) {
        parts.push(addedQty > 0 ? `added ${addedQty} CTN` : `reduced ${Math.abs(addedQty)} CTN`);
      }
      if (addedWeightNum !== 0) {
        parts.push(addedWeightNum > 0 ? `added ${addedWeightNum} KG` : `reduced ${Math.abs(addedWeightNum)} KG`);
      }
      if (addedVolumeNum !== 0) {
        parts.push(addedVolumeNum > 0 ? `added ${addedVolumeNum} CBM` : `reduced ${Math.abs(addedVolumeNum)} CBM`);
      }
      const summaryMsg = parts.length > 0 ? parts.join(', ') : 'adjusted stock';

      await recordEditLog(req, {
        action: 'UPDATE',
        entityType: 'WarehouseReceipt',
        entityId: cleanReceipt,
        description: `Updated receipt #${cleanReceipt} in ${cleanWarehouse}: ${summaryMsg} (Total: ${newTotalQty} CTN)`,
        details: { receipt: cleanReceipt, warehouse: cleanWarehouse, addedQuantity: addedQty, totalQuantity: newTotalQty },
      });

      await bumpAppCacheVersion('warehouse', 'sales', 'loading_plan', 'graphql');

      return NextResponse.json({
        success: true,
        message: `Successfully ${summaryMsg} for Receipt #${cleanReceipt} in ${cleanWarehouse}. Total quantity is now ${newTotalQty} CTN (${existingInSameWarehouse.remainingQuantity} CTN ready in stock).`,
        receipt: existingInSameWarehouse,
        addedQuantity: addedQty,
        totalQuantity: newTotalQty,
      });
    }

    if (isEditMode) {
      const existing = await WarehouseReceipt.findById(targetId);
      if (existing) {
        const oldReceipt = existing.receipt;
        const oldWarehouse = existing.warehouse;

        // Fetch active mapped shipments to accurately recalculate actualLoaded and delivered quantity
        const mappedShipments = await Shipment.find({
          $or: [
            { receiptId: existing._id },
            {
              receipt: new RegExp(`^${oldReceipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
              warehouse: new RegExp(`^${oldWarehouse.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
            },
          ],
        });
        const actualLoaded = mappedShipments.reduce((sum, s) => sum + (parseInt(String(s.quantity || 0), 10) || 0), 0);
        const deliveredShipments = mappedShipments.filter((s) => Boolean(s.isDelivered));
        const deliveredQty = deliveredShipments.reduce((sum, s) => sum + (parseInt(String(s.quantity || 0), 10) || 0), 0);

        existing.receipt = cleanReceipt;
        existing.warehouse = cleanWarehouse;
        existing.quantity = effectiveQuantity;
        existing.loadedQuantity = actualLoaded;
        existing.remainingQuantity = Math.max(0, effectiveQuantity - actualLoaded);

        // Lifecycle & Delivery Status Management:
        if (existing.remainingQuantity > 0) {
          existing.isDelivered = false;
          if (deliveredShipments.length > 0) {
            existing.status = 'Partially Delivered';
            existing.stockstatus = 'Partially Delivered';
          } else if (actualLoaded > 0) {
            existing.status = 'Partially Loaded';
            existing.stockstatus = 'Partially Dispatched';
          } else {
            existing.status = 'Received in Warehouse';
            existing.stockstatus = 'In Stock';
          }
        } else {
          // remainingQuantity === 0
          if (mappedShipments.length > 0 && deliveredShipments.length === mappedShipments.length && deliveredQty >= effectiveQuantity) {
            existing.isDelivered = true;
            existing.status = 'Delivered';
            existing.stockstatus = 'Delivered';
          } else if (deliveredShipments.length > 0) {
            existing.isDelivered = false;
            existing.status = 'Partially Delivered';
            existing.stockstatus = 'Partially Delivered';
          } else if (actualLoaded > 0) {
            existing.isDelivered = false;
            existing.status = 'Fully Loaded';
            existing.stockstatus = 'Dispatched';
          } else {
            existing.isDelivered = false;
            existing.status = 'Received in Warehouse';
            existing.stockstatus = 'In Stock';
          }
        }

        if (effectiveCommodity) {
          existing.commodity = effectiveCommodity;
          existing.english = effectiveCommodity;
          existing.chinese = effectiveChinese;
        }
        if (packaging !== undefined) existing.packaging = finalPackaging;
        if (mainMarka !== undefined) existing.mainMarka = finalMainMark;
        if (subMarka !== undefined) existing.subMarka = finalSubMark;
        if (processedItems.length > 0 || Array.isArray(body.items)) {
          existing.items = processedItems;
        }
        Object.assign(existing, rest);
        await existing.save();

        // Cascade update across all mapped Shipment records throughout the database
        const isSplitNow = mappedShipments.length > 1 || effectiveQuantity > actualLoaded;
        const shipmentUpdates: Record<string, any> = {
          receipt: cleanReceipt,
          warehouse: cleanWarehouse,
          commodity: existing.commodity,
          english: existing.english,
          chinese: existing.chinese,
          packaging: existing.packaging,
          mainMarka: existing.mainMarka,
          subMarka: existing.subMarka,
          isSplit: isSplitNow,
          originalTotalQuantity: String(effectiveQuantity),
        };
        if (existing.party !== undefined) shipmentUpdates.party = existing.party;
        if (existing.weight !== undefined) shipmentUpdates.weight = existing.weight;
        if (existing.volume !== undefined) shipmentUpdates.volume = existing.volume;

        const oldReceiptRegex = new RegExp(`^${oldReceipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
        const oldWhRegex = new RegExp(`^${oldWarehouse.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
        const cascadeRes = await Shipment.updateMany(
          {
            $or: [
              { receiptId: existing._id },
              { receipt: oldReceiptRegex, warehouse: oldWhRegex },
            ],
          },
          { $set: shipmentUpdates }
        );

        indexSingleWarehouseReceipt(existing).catch(() => {});
        await bumpAppCacheVersion('warehouse', 'sales', 'containers', 'loading_plan', 'graphql');

        return NextResponse.json({
          success: true,
          message: `Warehouse receipt '${cleanReceipt}' updated successfully in ${cleanWarehouse}.${cascadeRes.modifiedCount > 0 ? ` Cascaded updates across ${cascadeRes.modifiedCount} mapped shipment(s).` : ''}`,
          receipt: existing,
          cascadedShipments: cascadeRes.modifiedCount,
        });
      }
    }

    // Create new
    if (effectiveQuantity <= 0) {
      return NextResponse.json(
        { error: 'Inward quantity must be greater than 0. Entries with 0 inward quantity are not allowed.' },
        { status: 400 }
      );
    }
    const isPlanAllocation = Boolean(loadIntoPlan && cleanPlan);
    const initialLoaded = isPlanAllocation ? effectiveQuantity : 0;
    const initialRemaining = isPlanAllocation ? 0 : effectiveQuantity;
    const initialStatus = isPlanAllocation ? 'Fully Loaded' : 'Received';
    const initialStockStatus = isPlanAllocation ? 'Dispatched' : 'In Stock';

    await ensureAiVerificationForCommodities([effectiveCommodity]).catch(() => 0);
    const remarkCtx = await loadRemarkComputationContext().catch(() => ({}));
    const compRemark = buildSimpleEnglishClearanceRemark(
      {
        receipt: cleanReceipt,
        warehouse: cleanWarehouse,
        quantity: effectiveQuantity,
        commodity: effectiveCommodity,
        chinese: effectiveChinese,
        english: effectiveCommodity,
        mainMarka: finalMainMark,
        subMarka: finalSubMark,
        items: processedItems,
        ...rest,
      },
      {
        isLoaded: isPlanAllocation,
        forceTodayWarehouseEvaluation: !isPlanAllocation,
        loadingDate: isPlanAllocation ? String((rest as any).loadingDate || (rest as any).date || '') : '',
        receiptDate: String((rest as any).date || ''),
        context: remarkCtx,
      }
    );

    const newReceipt = await WarehouseReceipt.create({
      receipt: cleanReceipt,
      warehouse: cleanWarehouse,
      quantity: effectiveQuantity,
      loadedQuantity: initialLoaded,
      remainingQuantity: initialRemaining,
      commodity: effectiveCommodity,
      chinese: effectiveChinese,
      english: effectiveCommodity,
      packaging: finalPackaging,
      mainMarka: finalMainMark,
      subMarka: finalSubMark,
      items: processedItems,
      status: initialStatus,
      stockstatus: initialStockStatus,
      salesRemarks: (rest as any).salesRemarks || '',
      salesRemarksUpdatedAt: (rest as any).salesRemarks ? new Date() : null,
      salesRemarksUpdatedBy: (rest as any).salesRemarks ? 'manual' : '',
      aiClearanceSummary: compRemark.remark,
      aiClearanceDetails: compRemark.details,
      clearanceRiskPct: compRemark.riskPct,
      bisRequired: compRemark.bisRequired,
      clearanceMovementStatus: compRemark.movementStatus,
      cargoLocationStatus: compRemark.cargoLocationStatus,
      aiRemarksEvaluatedAt: new Date(),
      aiRemarksEvaluatedOnce: compRemark.details.ruleBasis === 'loading_date',
      uploadedAt: new Date(),
      ...rest,
    });

    if (isPlanAllocation) {
      let containerDoc = await Container.findOne({ container: cleanPlan });
      if (!containerDoc) {
        containerDoc = await Container.create({
          container: cleanPlan,
          planNumber: cleanPlan,
          containerNumber: '',
          shippingLine: 'MSC',
          warehouse: cleanWarehouse,
          planStatus: 'Planning',
          isFinalized: false,
          shippedFrom: `${cleanWarehouse}, China`,
          shippedTo: 'Nhava Sheva / Mundra, India',
          status: 'Planning',
          eta: 'Pending',
          totalQuantity: 0,
          shipmentCount: 0,
        });
      }

      await Shipment.create({
        receipt: cleanReceipt,
        receiptId: newReceipt._id,
        party: newReceipt.party || 'General Party',
        container: cleanPlan,
        containerNumber: containerDoc.containerNumber || '',
        shippingLine: containerDoc.shippingLine || 'MSC',
        stockstatus: 'Dispatched',
        warehouse: cleanWarehouse,
        date: newReceipt.date || new Date().toISOString().split('T')[0],
        quantity: String(qtyNumber),
        weight: newReceipt.weight || '',
        volume: newReceipt.volume || '',
        commodity: finalEnglish,
        chinese: finalChinese,
        english: finalEnglish,
        packaging: finalPackaging,
        subMarka: finalSubMark,
        mainMarka: finalMainMark,
        shippedTo: 'Nhava Sheva / Mundra, India',
        status: 'Pending',
        eta: containerDoc.eta || 'Pending',
        uploadedAt: new Date(),
      });

      const totalQty = await Shipment.aggregate([
        { $match: { container: cleanPlan } },
        { $group: { _id: null, total: { $sum: { $toDouble: { $ifNull: ['$quantity', '0'] } } }, count: { $sum: 1 } } },
      ]);
      if (totalQty.length > 0) {
        await Container.updateOne(
          { container: cleanPlan },
          { $set: { totalQuantity: totalQty[0].total, shipmentCount: totalQty[0].count } }
        );
      }
    }

    // Async index to Typesense
    indexSingleWarehouseReceipt(newReceipt).catch(() => {});

    await recordEditLog(req, {
      action: 'CREATE',
      entityType: 'WarehouseReceipt',
      entityId: cleanReceipt,
      description: isPlanAllocation
        ? `Created receipt #${cleanReceipt} and loaded into plan '${cleanPlan}' in ${cleanWarehouse} (${newReceipt.quantity} CTN)`
        : `Created receipt #${cleanReceipt} in ${cleanWarehouse} (${newReceipt.quantity} CTN)`,
      details: { receipt: cleanReceipt, warehouse: cleanWarehouse, quantity: newReceipt.quantity, commodity: newReceipt.commodity },
    });

    triggerLiveLoadingPlanRecalculation('warehouse_receipt_created');
    await bumpAppCacheVersion('warehouse', 'sales', 'containers', 'loading_plan', 'graphql');

    return NextResponse.json({
      success: true,
      message: isPlanAllocation
        ? `Warehouse receipt '${cleanReceipt}' created and loaded into Plan '${cleanPlan}' in ${cleanWarehouse}`
        : `Warehouse receipt '${cleanReceipt}' created successfully in ${cleanWarehouse}`,
      receipt: newReceipt,
    });
  } catch (error: any) {
    if (error?.code === 11000 || (error?.message && error.message.includes('E11000 duplicate key error'))) {
      return NextResponse.json(
        {
          error: `Duplicate Receipt Error: A receipt with this number already exists in this warehouse. Every warehouse must have strictly unique receipt numbers.`,
          isDuplicate: true,
        },
        { status: 400 }
      );
    }
    return NextResponse.json({ error: error?.message || 'Failed to save warehouse receipt' }, { status: 500 });
  }
}

// DELETE: Delete Wrongly Uploaded Warehouse Receipt
export async function DELETE(req: NextRequest) {
  if (!isSuperAdminAuthenticated(req)) {
    return NextResponse.json(
      { error: 'Forbidden: Any change in data can only be made by Super Admin.' },
      { status: 403 }
    );
  }

  const { searchParams } = new URL(req.url);
  const id = searchParams.get('id')?.trim();
  const receipt = searchParams.get('receipt')?.trim();
  const warehouse = searchParams.get('warehouse')?.trim();
  const unloadFirst = searchParams.get('unloadFirst') === 'true' || searchParams.get('force') === 'true';

  if (!id && !receipt) {
    return NextResponse.json({ error: 'Receipt ID or Receipt Number is required' }, { status: 400 });
  }

  try {
    await connectToDatabase();
    await ensureWarehouseEntryDbPriorsLoaded();

    const query: Record<string, any> = id ? { _id: id } : { receipt: new RegExp(`^${receipt!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') };
    if (!id && warehouse) {
      query.warehouse = new RegExp(`^${warehouse.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
    }
    const existing: any = await WarehouseReceipt.findOne(query);

    if (!existing) {
      return NextResponse.json({ error: 'Warehouse receipt not found' }, { status: 404 });
    }

    // Check if any goods from this receipt have already been loaded into containers (Scoped to this warehouse receipt)
    const rawLoadedShipments = await Shipment.find({
      $or: [
        { receiptId: existing._id },
        {
          receipt: new RegExp(`^${existing.receipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
          warehouse: new RegExp(`^${(existing.warehouse || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
        },
      ],
    }).lean();

    const loadedShipments = rawLoadedShipments.filter((s: any) => {
      if (s.warehouse && existing.warehouse) {
        return s.warehouse.trim().toLowerCase() === existing.warehouse.trim().toLowerCase();
      }
      return true;
    });

    const isLoaded = loadedShipments.length > 0;

    if (isLoaded && unloadFirst) {
      // Process Rule: Unmark and unload this receipt from all mapped container plans
      for (const s of loadedShipments) {
        const qty = parseInt(String(s.quantity || 0), 10) || 0;
        if (s.container) {
          await Container.findOneAndUpdate(
            { container: s.container },
            {
              $inc: {
                shipmentCount: -1,
                totalQuantity: -qty,
              },
            }
          );
        }
        await Shipment.findByIdAndDelete(s._id);
      }
    } else if (isLoaded) {
      const containers = Array.from(new Set(loadedShipments.map((s: any) => s.container).filter(Boolean)));
      const containerDetails = containers.map((c) => {
        const matchingShipments = loadedShipments.filter((s: any) => s.container === c);
        const ctn = matchingShipments.reduce((sum: number, s: any) => sum + (parseInt(String(s.quantity || 0), 10) || 0), 0);
        return {
          container: c,
          quantity: ctn,
          carrierContainerNumber: matchingShipments[0]?.containerNumber || '',
          shippingLine: matchingShipments[0]?.shippingLine || '',
        };
      });
      const containerText = containers.length > 0 ? containers.join(', ') : 'container plan(s)';
      const cartonsLoaded = existing.loadedQuantity || loadedShipments.reduce((sum: number, s: any) => sum + (parseInt(s.quantity, 10) || 0), 0);

      return NextResponse.json(
        {
          error: `Cannot delete received goods record '${existing.receipt}': ${cartonsLoaded} carton(s) are currently loaded and mapped in ${containerText}. Under process rules, this cargo must be unmarked/unloaded from the container(s) before it can be deleted from the software.`,
          isLoaded: true,
          loadedQuantity: cartonsLoaded,
          containers,
          containerDetails,
        },
        { status: 400 }
      );
    }

    await WarehouseReceipt.findByIdAndDelete(existing._id);
    triggerLiveLoadingPlanRecalculation('warehouse_receipt_deleted');
    await bumpAppCacheVersion('warehouse', 'sales', 'containers', 'loading_plan', 'graphql');

    // Async delete from Typesense
    deleteSingleWarehouseReceipt(String(existing._id)).catch(() => {});

    await recordEditLog(req, {
      action: 'DELETE',
      entityType: 'WarehouseReceipt',
      entityId: String(existing.receipt),
      description: `Deleted warehouse receipt #${existing.receipt} from ${existing.warehouse} (${existing.quantity} CTN)`,
      details: { receipt: existing.receipt, warehouse: existing.warehouse, quantity: existing.quantity },
    });

    return NextResponse.json({
      success: true,
      message: isLoaded && unloadFirst
        ? `Successfully unmarked/unloaded receipt '${existing.receipt}' from container(s) and deleted entry from software.`
        : `Warehouse receipt '${existing.receipt}' deleted successfully.`,
      receipt: existing.receipt,
      unloadedFirst: Boolean(isLoaded && unloadFirst),
    });
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Failed to delete warehouse receipt' }, { status: 500 });
  }
}
