import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import Container from '@/models/Container';
import Shipment from '@/models/Shipment';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import { isStaffOrAdminAuthenticated, isSuperAdminAuthenticated, getAuthenticatedUser } from '@/lib/auth';
import { recordEditLog } from '@/lib/auditLog';
import { addFilingBufferDays } from '@/lib/jsoncargo';
import { computeContainerStatus, getTodayIstYmd, hasActualContainerNumber } from '@/lib/containerStatus';
import { parseMetricNumber } from '@/lib/metricUtils';
import { invalidateContainerCache } from '@/lib/redis';
import { notifyWebPushOfGoodsLoaded } from '@/lib/webPushNotifier';
import { notifyTelegramOfGoodsLoaded } from '@/lib/telegramNotifier';
import { buildEtaAuditRemark, buildHumanEtaLockFields, buildStatusAuditRemark, checkDeliveredDateChangeLock, getIstYmdFromDate, hasActualEtaChange } from '@/lib/etaAuditAndLock';
import { getWarehouseGroupRegexes, recomputeWarehouseReceiptsFromShipments } from '@/lib/warehouseStockReconciler';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// GET: Fetch loading plans and their manifest items
export async function GET(req: NextRequest) {
  if (!isStaffOrAdminAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await connectToDatabase();

    const { searchParams } = new URL(req.url);
    const containerParam = searchParams.get('container')?.trim();
    const statusParam = searchParams.get('status')?.trim().toLowerCase();
    const searchParam = searchParams.get('search')?.trim();
    const pageParam = searchParams.get('page');
    const limitParam = searchParams.get('limit');

    const containerQuery: Record<string, any> = {};
    if (containerParam) {
      const escaped = containerParam.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const exactRegex = new RegExp(`^${escaped}$`, 'i');
      containerQuery.$or = [{ container: exactRegex }, { containerNumber: exactRegex }];
    }
    if (statusParam === 'active') {
      containerQuery.isDelivered = { $ne: true };
    } else if (statusParam === 'delivered') {
      containerQuery.isDelivered = true;
    }
    if (searchParam) {
      const escaped = searchParam.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(escaped, 'i');
      containerQuery.$and = [
        ...(containerQuery.$and || []),
        { $or: [{ container: regex }, { containerNumber: regex }, { warehouse: regex }, { shippingLine: regex }] },
      ];
    }

    const page = Math.max(1, parseInt(pageParam || '1', 10) || 1);
    const limit = Math.min(Math.max(1, parseInt(limitParam || '50', 10) || 50), 100);
    const skip = (page - 1) * limit;

    // Fetch paginated containers / loading plans (lean projection excluding heavy jsonCargoData/apiCallHistory)
    const [totalCount, containers] = await Promise.all([
      Container.countDocuments(containerQuery),
      Container.find(containerQuery)
        .select(
          'container containerNumber shippingLine warehouse planStatus isFinalized finalizedAt allottedActualAt loadingDate shippedTo deliveryDate daysToDeliver isDelivered eta rawEta destinationDate etaBufferDays portDate remarks status lastApiSync etaUpdatedAt updatedAt apiCallCount apiCalled totalQuantity totalWeight totalVolume'
        )
        .sort({ updatedAt: -1, container: 1 })
        .skip(skip)
        .limit(limit)
        .lean(),
    ]);

    // Fetch shipments ONLY for the current page's containers (lean projection excluding jsonCargoData)
    const containerAliases = containers.map((c) => c.container).filter(Boolean);
    const shipments =
      containerAliases.length === 0
        ? []
        : await Shipment.find({
            container: { $in: containerAliases },
          })
            .select(
              'receipt receiptId party container containerNumber shippingLine quantity originalTotalQuantity isSplit splitIndex weight volume commodity chinese english packaging mainMarka subMarka warehouse date loadingDate deliveryDate daysToDeliver isDelivered rawEta eta destinationDate etaBufferDays etaUpdatedAt status rate rateFixed totalCost cost remarks isLabblerGoods goodsItems'
            )
            .sort({ _id: -1 })
            .allowDiskUse(true)
            .lean();

    const shipmentMap = new Map<string, any[]>();
    for (const s of shipments) {
      const key = (s.container || '').toUpperCase().trim();
      if (!shipmentMap.has(key)) shipmentMap.set(key, []);
      shipmentMap.get(key)!.push(s);
    }

    const plans = containers.map((c: any) => {
      const key = (c.container || '').toUpperCase().trim();
      const items = shipmentMap.get(key) || [];

      let totalQty = 0;
      for (const item of items) {
        const q = parseInt(String(item.quantity || 0), 10);
        if (!isNaN(q)) totalQty += q;
      }

      const effectiveEta = (c.eta && c.eta !== 'N/A' && c.eta !== 'Pending') ? c.eta : (c.destinationDate || 'Pending');
      const hasValidEta = effectiveEta && effectiveEta !== 'Pending' && effectiveEta !== 'N/A';
      const rawEtaUpdated = c.etaUpdatedAt || c.lastApiSync || (hasValidEta ? c.updatedAt : null);
      const etaUpdatedAt = rawEtaUpdated ? new Date(rawEtaUpdated).toISOString() : null;

      return {
        _id: c._id,
        container: c.container, // Internal container alias / plan number
        containerNumber: c.containerNumber || '',
        shippingLine: c.shippingLine || 'MSC',
        warehouse: c.warehouse || 'China Warehouse',
        planStatus: c.planStatus || (c.containerNumber ? 'Finalized' : 'Planning'),
        isFinalized: Boolean(c.isFinalized || (c.containerNumber && c.containerNumber.trim().length > 0)),
        finalizedAt: c.finalizedAt,
        allottedActualAt: c.allottedActualAt,
        loadingDate: c.loadingDate || '',
        shippedTo: c.shippedTo || 'Nhava Sheva / Mundra, India',
        deliveryDate: c.deliveryDate || '',
        daysToDeliver: c.daysToDeliver !== undefined ? c.daysToDeliver : null,
        isDelivered: Boolean(c.isDelivered),
        eta: effectiveEta,
        rawEta: c.rawEta || '',
        destinationDate: c.destinationDate || c.eta || 'N/A',
        etaBufferDays: c.etaBufferDays !== undefined ? c.etaBufferDays : 7,
        status: computeContainerStatus(c).status,
        lastApiSync: c.lastApiSync || null,
        etaUpdatedAt,
        apiCallCount: c.apiCallCount || 0,
        apiCalled: Boolean(c.apiCalled),
        shipmentCount: items.length,
        totalQuantity: totalQty || c.totalQuantity || 0,
        totalWeight: c.totalWeight || '',
        totalVolume: c.totalVolume || '',
        items: items.map((i: any) => ({
          _id: i._id,
          receipt: i.receipt,
          receiptId: i.receiptId,
          party: i.party || '',
          container: i.container,
          containerNumber: i.containerNumber,
          shippingLine: i.shippingLine,
          quantity: i.quantity,
          originalTotalQuantity: i.originalTotalQuantity || i.quantity,
          isSplit: Boolean(i.isSplit),
          splitIndex: i.splitIndex || 1,
          weight: i.weight,
          volume: i.volume,
          commodity: i.commodity,
          chinese: i.chinese,
          english: i.english,
          packaging: i.packaging,
          mainMarka: i.mainMarka,
          subMarka: i.subMarka,
          warehouse: i.warehouse,
          date: i.date,
          loadingDate: i.loadingDate || c.loadingDate || '',
          deliveryDate: i.deliveryDate || c.deliveryDate || '',
          daysToDeliver: i.daysToDeliver !== undefined ? i.daysToDeliver : null,
          isDelivered: Boolean(i.isDelivered),
          rawEta: i.rawEta || c.rawEta || '',
          eta: i.eta,
          destinationDate: i.destinationDate || c.destinationDate || '',
          etaBufferDays: i.etaBufferDays !== undefined ? i.etaBufferDays : (c.etaBufferDays !== undefined ? c.etaBufferDays : 7),
          etaUpdatedAt: i.etaUpdatedAt ? new Date(i.etaUpdatedAt).toISOString() : etaUpdatedAt,
          status: i.status,
          rate: i.rate || '',
          rateFixed: Boolean(i.rateFixed),
          totalCost: i.totalCost || i.cost || '',
          cost: i.cost || i.totalCost || '',
          remarks: i.remarks || '',
          isLabblerGoods: Boolean(i.isLabblerGoods || (i.remarks && i.remarks.trim().length > 0)),
          goodsItems: Array.isArray(i.goodsItems) ? i.goodsItems : [],
        })),
      };
    });

    return NextResponse.json({
      success: true,
      count: plans.length,
      totalCount,
      pagination: {
        page,
        limit,
        totalCount,
        totalPages: Math.max(1, Math.ceil(totalCount / limit)),
        hasMore: skip + plans.length < totalCount,
      },
      plans,
    });
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Failed to fetch loading plans' }, { status: 500 });
  }
}

// POST: Execute Loading Plan Actions
export async function POST(req: NextRequest) {
  if (!isSuperAdminAuthenticated(req)) {
    return NextResponse.json(
      { error: 'Forbidden: Any change in data can only be made by Super Admin.' },
      { status: 403 }
    );
  }

  try {
    const body = await req.json();
    const { action } = body;

    await connectToDatabase();

    // ----------------------------------------------------
    // Action 1: Create Loading Plan (Internal Container)
    // ----------------------------------------------------
    if (action === 'create-plan') {
      const { container, warehouse, notes } = body;
      const cleanContainer = (container || '').trim().toUpperCase();

      if (!cleanContainer) {
        return NextResponse.json({ error: 'Internal Container / Plan identifier is required' }, { status: 400 });
      }

      const existing = await Container.findOne({
        container: new RegExp(`^${cleanContainer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
      });

      if (existing) {
        return NextResponse.json(
          { error: `A loading plan or container with alias '${cleanContainer}' already exists` },
          { status: 400 }
        );
      }

      const cleanWarehouse = (warehouse || 'China Warehouse').trim();

      const newPlan = await Container.create({
        container: cleanContainer,
        planNumber: cleanContainer,
        containerNumber: '',
        shippingLine: 'MSC',
        warehouse: cleanWarehouse,
        planStatus: 'Loaded',
        isFinalized: false,
        shippedFrom: `${cleanWarehouse}, China`,
        shippedTo: 'Nhava Sheva / Mundra, India',
        currentLocation: `Loaded at ${cleanWarehouse}`,
        status: 'Loaded',
        eta: 'Pending',
        destinationDate: 'N/A',
        totalQuantity: 0,
        shipmentCount: 0,
      });

      return NextResponse.json({
        success: true,
        message: `Loading plan '${cleanContainer}' initialized for ${cleanWarehouse}`,
        plan: newPlan,
      });
    }

    // ----------------------------------------------------
    // Action 2: Split and Allocate Cargo into Container
    // ----------------------------------------------------
    if (action === 'allocate-split') {
      const { receipt, container, quantityToLoad, weightToLoad, volumeToLoad, receiptId, warehouse, itemName, commodity, english } = body;
      const cleanReceipt = (receipt || '').trim();
      const cleanContainer = (container || '').trim();
      const qtyToLoad = parseInt(String(quantityToLoad), 10);

      if (!cleanReceipt || !cleanContainer) {
        return NextResponse.json({ error: 'Receipt and Container alias are required' }, { status: 400 });
      }

      if (isNaN(qtyToLoad) || qtyToLoad <= 0) {
        return NextResponse.json({ error: 'Quantity to load must be a positive number greater than 0' }, { status: 400 });
      }

      // 1. Fetch Target Loading Plan / Container
      const targetContainer = await Container.findOne({
        container: new RegExp(`^${cleanContainer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
      });

      if (!targetContainer) {
        return NextResponse.json({ error: `Loading plan / container '${cleanContainer}' not found` }, { status: 404 });
      }

      // 2. Fetch Warehouse Receipt Stock (ReceiptId-First, then Warehouse-Scoped)
      let whReceipt: any = null;
      if (receiptId) {
        whReceipt = await WarehouseReceipt.findById(receiptId);
      }
      if (!whReceipt) {
        const targetWarehouse = (warehouse || body.warehouse || '').trim();
        const whQuery: any = {
          receipt: new RegExp(`^${cleanReceipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
        };
        if (targetWarehouse && targetWarehouse !== 'ALL') {
          whQuery.warehouse = new RegExp(`^${targetWarehouse.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
        }
        whReceipt = await WarehouseReceipt.findOne(whQuery);
      }

      // If still not found and warehouse was not explicitly specified, check if receipt exists in multiple warehouses
      if (!whReceipt && !warehouse && !body.warehouse) {
        const candidates = await WarehouseReceipt.find({
          receipt: new RegExp(`^${cleanReceipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
        });
        if (candidates.length === 1) {
          whReceipt = candidates[0];
        } else if (candidates.length > 1) {
          const whNames = candidates.map((c) => c.warehouse).filter(Boolean).join(', ');
          return NextResponse.json(
            {
              error: `Receipt '${cleanReceipt}' exists in multiple warehouses (${whNames}). Please specify the origin warehouse to allocate stock accurately.`,
            },
            { status: 400 }
          );
        }
      }

      if (!whReceipt) {
        return NextResponse.json(
          {
            error: `Receipt '${cleanReceipt}'${warehouse ? ` for warehouse '${warehouse}'` : ''} has not been received in China warehouse stock yet. Goods must be received in warehouse inventory before they can be loaded into a container plan.`,
          },
          { status: 400 }
        );
      }

      // Multi-Warehouse Container Support:
      // Allow loading goods from multiple warehouses into a single container plan.
      // Each loaded shipment maintains its own origin warehouse.
      const containerWh = (targetContainer.warehouse || '').trim();
      const receiptWh = (whReceipt.warehouse || '').trim();
      if (!containerWh || containerWh === 'China Warehouse' || containerWh === 'ALL') {
        targetContainer.warehouse = receiptWh;
        await targetContainer.save();
      }

      if (!whReceipt.quantity || whReceipt.quantity <= 0) {
        return NextResponse.json(
          {
            error: `Cannot load cargo: No goods were received in China warehouse for receipt '${cleanReceipt}' (Received Quantity: 0). A container cannot be loaded without received goods.`,
          },
          { status: 400 }
        );
      }

      // Self-heal and dynamically calculate actual loaded quantity strictly from shipments of THIS warehouse receipt
      const whGroupRx = getWarehouseGroupRegexes(whReceipt.warehouse);
      const activeShipmentsForReceipt = await Shipment.find({
        $or: [
          { receiptId: whReceipt._id },
          {
            receipt: new RegExp(`^${cleanReceipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
            warehouse: whGroupRx.length > 0 ? { $in: whGroupRx } : new RegExp(`^${(whReceipt.warehouse || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
          },
        ],
      }).lean();
      const actualLoadedSoFar = activeShipmentsForReceipt.reduce(
        (sum: number, s: any) => sum + (parseInt(String(s.quantity || 0), 10) || 0),
        0
      );
      whReceipt.loadedQuantity = actualLoadedSoFar;
      whReceipt.remainingQuantity = Math.max(0, whReceipt.quantity - actualLoadedSoFar);

      const availableQty = whReceipt.remainingQuantity;

      if (availableQty <= 0) {
        return NextResponse.json(
          {
            error: `Receipt '${cleanReceipt}' in '${whReceipt.warehouse}' is already fully loaded (${whReceipt.loadedQuantity} of ${whReceipt.quantity} CTN loaded). No remaining stock in '${whReceipt.warehouse}' warehouse to load.`,
          },
          { status: 400 }
        );
      }

      if (qtyToLoad > availableQty) {
        return NextResponse.json(
          {
            error: `Strict Rule Violation: You cannot load more goods than received in ${whReceipt.warehouse} warehouse. Requested ${qtyToLoad} units, but only ${availableQty} units are remaining in stock for receipt '${cleanReceipt}' (Total received: ${whReceipt.quantity}, already loaded: ${whReceipt.loadedQuantity || 0}).`,
          },
          { status: 400 }
        );
      }

      const existingSplitsCount = activeShipmentsForReceipt.length;
      const isSplitOperation = qtyToLoad < whReceipt.quantity || existingSplitsCount > 0;

      // Container Status System: Pending if no actual containerNumber, else computed status
      const initialShipmentStatus = computeContainerStatus(targetContainer).status;

      // 3. Create Shipment allocation record with custom or original item name
      const customItemName = (itemName || english || commodity || '').trim();
      const loadedCommodity = customItemName || whReceipt.commodity || 'Goods';
      const loadedEnglish = customItemName || whReceipt.english || whReceipt.commodity || 'Goods';

      const newShipment = await Shipment.create({
        receipt: whReceipt.receipt,
        receiptId: whReceipt._id,
        container: targetContainer.container,
        containerNumber: targetContainer.containerNumber || '',
        shippingLine: targetContainer.shippingLine || 'MSC',
        quantity: String(qtyToLoad),
        originalTotalQuantity: String(whReceipt.quantity),
        isSplit: isSplitOperation,
        splitIndex: existingSplitsCount + 1,
        weight: weightToLoad !== undefined && String(weightToLoad).trim() !== '' ? String(weightToLoad).trim() : '',
        volume: volumeToLoad !== undefined && String(volumeToLoad).trim() !== '' ? String(volumeToLoad).trim() : '',
        commodity: loadedCommodity,
        chinese: whReceipt.chinese || '',
        english: loadedEnglish,
        packaging: whReceipt.packaging || '',
        mainMarka: whReceipt.mainMarka || '',
        subMarka: whReceipt.subMarka || '',
        warehouse: whReceipt.warehouse,
        warehouseEntry: whReceipt.warehouseEntry || '',
        date: whReceipt.date || '',
        party: whReceipt.party || '',
        rate: whReceipt.rate || '',
        rateFixed: Boolean(whReceipt.rateFixed),
        totalCost: whReceipt.totalCost || whReceipt.cost || '',
        cost: whReceipt.cost || whReceipt.totalCost || '',
        remarks: whReceipt.remarks || whReceipt.notes || '',
        isLabblerGoods: Boolean(whReceipt.isLabblerGoods || (whReceipt.remarks && whReceipt.remarks.trim().length > 0) || (whReceipt.notes && whReceipt.notes.trim().length > 0)),
        goodsItems: customItemName
          ? [
              {
                name: customItemName,
                ctn: qtyToLoad,
                cbm: volumeToLoad || '',
                weight: weightToLoad || '',
                rate: whReceipt.rate || '',
                cost: whReceipt.totalCost || '',
              },
            ]
          : Array.isArray(whReceipt.goodsItems) && whReceipt.goodsItems.length > 0
          ? whReceipt.goodsItems
          : [],
        eta: targetContainer.eta || targetContainer.destinationDate || 'Pending',
        status: initialShipmentStatus,
        uploadedAt: new Date(),
      });

      // Container status: Pending until actual containerNumber is entered, else computed status
      const prevAddItemStatus = targetContainer.status || '';
      const computedAddStatus = computeContainerStatus(targetContainer).status;
      targetContainer.status = computedAddStatus;
      if (!targetContainer.planStatus || targetContainer.planStatus === 'Planning' || targetContainer.planStatus === 'Pending') {
        targetContainer.planStatus = hasActualContainerNumber(targetContainer.containerNumber, targetContainer.container) ? 'In Transit' : 'Planning';
      }
      const addUser = getAuthenticatedUser(req);
      const addStatusRemark = buildStatusAuditRemark({
        prevStatus: prevAddItemStatus,
        newStatus: computedAddStatus,
        changedBy: addUser?.username || 'admin',
        changedByRole: addUser?.role || 'admin',
        through: 'Loading Plan (Add Receipt)',
        extraNote: `Receipt #${cleanReceipt}`,
      });
      if (addStatusRemark) {
        if (!Array.isArray(targetContainer.remarks)) targetContainer.remarks = [];
        targetContainer.remarks.push(addStatusRemark);
        await Shipment.updateMany(
          { container: targetContainer.container },
          { $push: { containerRemarks: addStatusRemark } }
        ).catch(() => {});
      }

      // 4. Update Warehouse Receipt loaded & remaining quantities, CBM, and weight for this specific warehouse receipt
      const hasDeliveredShipments = activeShipmentsForReceipt.some((s: any) => Boolean(s.isDelivered));
      whReceipt.loadedQuantity = actualLoadedSoFar + qtyToLoad;
      whReceipt.remainingQuantity = Math.max(0, whReceipt.quantity - whReceipt.loadedQuantity);

      const loadedCbm = parseMetricNumber(volumeToLoad);
      const loadedWeight = parseMetricNumber(weightToLoad);
      const origCbm = parseMetricNumber(whReceipt.volume);
      const origWeight = parseMetricNumber(whReceipt.weight);

      const newLoadedCbm = Number(((parseMetricNumber(whReceipt.loadedVolume) || 0) + loadedCbm).toFixed(3));
      const newRemainingCbm = Math.max(0, Number((origCbm - newLoadedCbm).toFixed(3)));
      const newLoadedWeight = Number(((parseMetricNumber(whReceipt.loadedWeight) || 0) + loadedWeight).toFixed(3));
      const newRemainingWeight = Math.max(0, Number((origWeight - newLoadedWeight).toFixed(3)));

      whReceipt.loadedVolume = newLoadedCbm;
      whReceipt.remainingVolume = newRemainingCbm;
      whReceipt.loadedWeight = newLoadedWeight;
      whReceipt.remainingWeight = newRemainingWeight;

      // Warehouse stock balance retains the ORIGINAL commodity/item name ("a")
      const origName = whReceipt.balanceItem?.name || whReceipt.english || whReceipt.commodity || 'General Goods';
      whReceipt.balanceItem = {
        name: origName,
        ctn: whReceipt.remainingQuantity,
        cbm: newRemainingCbm,
        weight: newRemainingWeight,
      };

      whReceipt.loadedItems = [
        ...(Array.isArray(whReceipt.loadedItems) ? whReceipt.loadedItems : []),
        {
          name: loadedEnglish,
          ctn: qtyToLoad,
          cbm: loadedCbm,
          weight: loadedWeight,
          container: targetContainer.container,
          shipmentId: newShipment._id,
        },
      ];

      if (hasDeliveredShipments) {
        whReceipt.isDelivered = false;
        whReceipt.status = 'Partially Delivered';
        whReceipt.stockstatus = 'Partially Delivered';
      } else if (whReceipt.remainingQuantity === 0) {
        whReceipt.status = 'Fully Loaded';
        whReceipt.stockstatus = 'Dispatched';
      } else {
        whReceipt.status = 'Partially Loaded';
        whReceipt.stockstatus = 'Partially Dispatched';
      }
      await whReceipt.save();

      // Ensure all shipments for this receipt are marked as isSplit: true
      await Shipment.updateMany(
        {
          $or: [
            { receiptId: whReceipt._id },
            {
              receipt: new RegExp(`^${cleanReceipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
              warehouse: new RegExp(`^${(whReceipt.warehouse || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
            },
          ],
        },
        {
          $set: {
            isSplit: true,
            originalTotalQuantity: String(whReceipt.quantity),
          },
        }
      );

      // 5. Update Container shipment count & total quantity
      targetContainer.shipmentCount = (targetContainer.shipmentCount || 0) + 1;
      targetContainer.totalQuantity = (targetContainer.totalQuantity || 0) + qtyToLoad;
      await targetContainer.save();

      // Dispatch Web Push & Telegram notification to party for loaded goods
      notifyWebPushOfGoodsLoaded({
        receiptNo: cleanReceipt,
        container: targetContainer.container,
        containerNumber: targetContainer.containerNumber,
        quantity: qtyToLoad,
        warehouse: whReceipt.warehouse,
        itemName: loadedEnglish || whReceipt.english || whReceipt.commodity,
        eta: targetContainer.eta || targetContainer.destinationDate,
      }).catch((err) => console.error('[LoadingPlan] Web push loaded error:', err));

      notifyTelegramOfGoodsLoaded({
        receiptNo: cleanReceipt,
        container: targetContainer.container,
        containerNumber: targetContainer.containerNumber,
        quantity: qtyToLoad,
        warehouse: whReceipt.warehouse,
        itemName: loadedEnglish || whReceipt.english || whReceipt.commodity,
        eta: targetContainer.eta || targetContainer.destinationDate,
      }).catch((err) => console.error('[LoadingPlan] Telegram loaded error:', err));

      // Continuous self-learning on manual allocation (fast update without blocking UI on TF epochs)
      try {
        const { learnFromUploadedOrUpdatedPlans } = await import('@/lib/loadingPlanMlEngine');
        await learnFromUploadedOrUpdatedPlans({
          containerAliases: [targetContainer.container],
          sourceAction: 'manual_allocate_split',
          skipTfRetrain: true,
        });
      } catch {}

      if (hasActualContainerNumber(targetContainer.containerNumber)) {
        void import('@/lib/containerTrackingAgent')
          .then(({ runContainerTrackingAgent }) =>
            runContainerTrackingAgent({
              forceRun: true,
              containerAliases: [targetContainer.container],
              source: 'loading_plan_allocate_split',
            })
          )
          .catch(() => {});
      }

      return NextResponse.json({
        success: true,
        message: `Loaded ${qtyToLoad} units of receipt '${whReceipt.receipt}' (${whReceipt.warehouse}) into ${targetContainer.container}. (${whReceipt.remainingQuantity} remaining in ${whReceipt.warehouse} warehouse)`,
        shipment: newShipment,
        receipt: whReceipt,
      });
    }

    // ----------------------------------------------------
    // Action 3: Deallocate Cargo from Loading Plan
    // ----------------------------------------------------
    if (action === 'deallocate') {
      const { shipmentId } = body;
      if (!shipmentId) {
        return NextResponse.json({ error: 'Shipment ID is required' }, { status: 400 });
      }

      const shipment = await Shipment.findById(shipmentId);
      if (!shipment) {
        return NextResponse.json({ error: 'Shipment allocation record not found' }, { status: 404 });
      }

      const qtyRestored = parseInt(String(shipment.quantity || 0), 10) || 0;
      const receiptNum = shipment.receipt;
      const containerAlias = shipment.container;

      // Delete the Shipment allocation record FIRST
      await Shipment.findByIdAndDelete(shipmentId);

      // Restore quantity in Warehouse Receipt strictly by receiptId or (receipt + warehouse)
      let whReceipt: any = null;
      if (shipment.receiptId) {
        whReceipt = await WarehouseReceipt.findById(shipment.receiptId);
      }
      if (!whReceipt && shipment.receipt) {
        const whFilter: any = {
          receipt: new RegExp(`^${receiptNum.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
        };
        if (shipment.warehouse) {
          const whGroupRx = getWarehouseGroupRegexes(shipment.warehouse);
          whFilter.warehouse = whGroupRx.length > 0 ? { $in: whGroupRx } : new RegExp(`^${shipment.warehouse.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
        }
        whReceipt = await WarehouseReceipt.findOne(whFilter);
      }

      if (whReceipt) {
        // Recalculate actual loaded quantity from remaining matching shipments for THIS warehouse receipt
        const whGroupRx = getWarehouseGroupRegexes(whReceipt.warehouse);
        const remainingShipments = await Shipment.find({
          $or: [
            { receiptId: whReceipt._id },
            {
              receipt: new RegExp(`^${whReceipt.receipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
              warehouse: whGroupRx.length > 0 ? { $in: whGroupRx } : new RegExp(`^${(whReceipt.warehouse || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
            },
          ],
        }).lean();
        const actualLoaded = remainingShipments.reduce(
          (sum: number, s: any) => sum + (parseInt(String(s.quantity || 0), 10) || 0),
          0
        );
        const actualLoadedCbm = remainingShipments.reduce(
          (sum: number, s: any) => sum + parseMetricNumber(s.volume),
          0
        );
        const actualLoadedWt = remainingShipments.reduce(
          (sum: number, s: any) => sum + parseMetricNumber(s.weight),
          0
        );

        whReceipt.loadedQuantity = actualLoaded;
        whReceipt.remainingQuantity = Math.max(0, (whReceipt.quantity || 0) - actualLoaded);

        const origCbm = parseMetricNumber(whReceipt.volume);
        const origWeight = parseMetricNumber(whReceipt.weight);

        whReceipt.loadedVolume = Number(actualLoadedCbm.toFixed(3));
        whReceipt.remainingVolume = Math.max(0, Number((origCbm - actualLoadedCbm).toFixed(3)));
        whReceipt.loadedWeight = Number(actualLoadedWt.toFixed(3));
        whReceipt.remainingWeight = Math.max(0, Number((origWeight - actualLoadedWt).toFixed(3)));

        const origName = whReceipt.commodity || whReceipt.english || 'General Goods';
        whReceipt.balanceItem = {
          name: origName,
          ctn: whReceipt.remainingQuantity,
          cbm: whReceipt.remainingVolume,
          weight: whReceipt.remainingWeight,
        };

        if (whReceipt.loadedQuantity <= 0) {
          whReceipt.status = 'Received in Warehouse';
          whReceipt.stockstatus = 'In Stock';
        } else if (whReceipt.loadedQuantity >= (whReceipt.quantity || 0)) {
          whReceipt.status = 'Fully Loaded';
          whReceipt.stockstatus = 'Dispatched';
        } else {
          whReceipt.status = 'Partially Loaded';
          whReceipt.stockstatus = 'Partially Dispatched';
        }
        await whReceipt.save();
      }

      // Update Container count
      await Container.findOneAndUpdate(
        { container: containerAlias },
        {
          $inc: {
            shipmentCount: -1,
            totalQuantity: -qtyRestored,
          },
        }
      );

      // Continuous self-learning calibration when an item is removed/adjusted from a plan
      try {
        const { learnFromUploadedOrUpdatedPlans } = await import('@/lib/loadingPlanMlEngine');
        await learnFromUploadedOrUpdatedPlans({
          containerAliases: [containerAlias],
          sourceAction: 'manual_deallocate',
          skipTfRetrain: true,
        });
      } catch {}

      return NextResponse.json({
        success: true,
        message: `Removed ${qtyRestored} units of '${receiptNum}' (${whReceipt?.warehouse || shipment.warehouse || 'WH'}) from ${containerAlias}. Restored to warehouse stock.`,
        receipt: whReceipt,
      });
    }

    // ----------------------------------------------------
    // Action 3b: Unload All Cargo Goods from Container back to Warehouse Stock
    // ----------------------------------------------------
    if (action === 'unload-container') {
      const { container } = body;
      const cleanAlias = (container || '').trim();
      if (!cleanAlias) {
        return NextResponse.json({ error: 'Container identifier is required' }, { status: 400 });
      }

      const shipments = await Shipment.find({
        container: new RegExp(`^${cleanAlias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
      });

      let totalRestored = 0;
      const affectedReceiptIds = new Set<string>();

      for (const s of shipments) {
        const qty = parseInt(String(s.quantity || 0), 10) || 0;
        totalRestored += qty;

        let whReceipt: any = null;
        if (s.receiptId) {
          whReceipt = await WarehouseReceipt.findById(s.receiptId);
        }
        if (!whReceipt && s.receipt) {
          const whFilter: any = {
            receipt: new RegExp(`^${(s.receipt || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
          };
          if (s.warehouse) {
            const whGroupRx = getWarehouseGroupRegexes(s.warehouse);
            whFilter.warehouse = whGroupRx.length > 0 ? { $in: whGroupRx } : new RegExp(`^${s.warehouse.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
          }
          whReceipt = await WarehouseReceipt.findOne(whFilter);
        }
        if (whReceipt) {
          affectedReceiptIds.add(String(whReceipt._id));
        }

        await Shipment.findByIdAndDelete(s._id);
      }

      // Recalculate each affected warehouse receipt strictly from its remaining shipments
      if (affectedReceiptIds.size > 0) {
        await recomputeWarehouseReceiptsFromShipments({
          receiptIds: Array.from(affectedReceiptIds),
        });
      }

      await Container.findOneAndUpdate(
        { container: new RegExp(`^${cleanAlias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
        {
          $set: {
            shipmentCount: 0,
            totalQuantity: 0,
          },
        }
      );

      // Continuous self-learning recalibration when container is unloaded back to stock
      try {
        const { learnFromUploadedOrUpdatedPlans } = await import('@/lib/loadingPlanMlEngine');
        await learnFromUploadedOrUpdatedPlans({
          containerAliases: [cleanAlias],
          sourceAction: 'manual_unload_container',
        });
      } catch {}

      return NextResponse.json({
        success: true,
        message: `Successfully unloaded all ${shipments.length} cargo item(s) (${totalRestored} CTN) from ${cleanAlias}. Restored to available warehouse stock.`,
        unloadedCount: shipments.length,
        restoredCartons: totalRestored,
      });
    }

    // ----------------------------------------------------
    // Action 4: Finalize Plan & Allot Actual Container
    // ----------------------------------------------------
    if (action === 'finalize-and-allot') {
      const { container, containerNumber, blNumber, shippingLine, loadingDate, shippedTo, autoSync, etaBufferDays } = body;
      const cleanAlias = (container || '').trim();
      const cleanNum = (containerNumber || '').trim();
      const cleanCarrier = (shippingLine || 'MSC').trim();
      let cleanLoadingDate = (loadingDate || '').trim();
      const cleanShippedTo = (shippedTo || '').trim();

      if (!cleanAlias) {
        return NextResponse.json({ error: 'Internal Container alias is required' }, { status: 400 });
      }

      const targetContainer = await Container.findOne({
        container: new RegExp(`^${cleanAlias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
      });

      if (!targetContainer) {
        return NextResponse.json({ error: `Loading plan '${cleanAlias}' not found` }, { status: 404 });
      }

      // Enforce Rule: A container cannot be finalized/loaded without received goods
      const loadedCargoCount = await Shipment.countDocuments({
        container: targetContainer.container,
      });

      if (loadedCargoCount === 0) {
        return NextResponse.json(
          {
            error: `Cannot load or finalize container '${cleanAlias}': No received goods have been loaded into this container. You cannot load any container without first receiving goods and allocating them into the container plan.`,
          },
          { status: 400 }
        );
      }

      const oldFinalizeEta = targetContainer.eta || targetContainer.destinationDate || '';
      const oldFinalizeStatus = targetContainer.status || '';
      let trackingEta = targetContainer.eta || 'Pending';
      let trackingRawEta = targetContainer.rawEta || '';
      const trackingStatus = computeContainerStatus({
        container: targetContainer.container,
        containerNumber: cleanNum,
        isDelivered: targetContainer.isDelivered,
        deliveryDate: targetContainer.deliveryDate,
        status: targetContainer.status,
        destinationDate: targetContainer.destinationDate,
        eta: trackingEta,
        rawEta: trackingRawEta,
        portDate: targetContainer.portDate,
        shippedTo: cleanShippedTo || targetContainer.shippedTo,
        remarks: targetContainer.remarks,
      }).status;
      let trackingDetails: any = null;

      const user = getAuthenticatedUser(req);
      const modifiedBy = user?.username || 'admin';
      const modifiedByRole = user?.role || 'admin';

      // Ensure cleanLoadingDate is a string
      cleanLoadingDate = cleanLoadingDate || '';

      const now = new Date();
      let cleanBufferDays = etaBufferDays !== undefined ? parseInt(String(etaBufferDays), 10) : (targetContainer.etaBufferDays !== undefined ? targetContainer.etaBufferDays : 7);
      if (isNaN(cleanBufferDays) || cleanBufferDays < 0) cleanBufferDays = 7;
      targetContainer.etaBufferDays = cleanBufferDays;

      targetContainer.containerNumber = cleanNum;
      if (blNumber !== undefined) {
        targetContainer.blNumber = String(blNumber || '').trim().toUpperCase();
      }
      targetContainer.shippingLine = cleanCarrier;
      targetContainer.loadingDate = cleanLoadingDate;
      targetContainer.startDate = cleanLoadingDate;
      if (cleanShippedTo) {
        targetContainer.shippedTo = cleanShippedTo;
      }
      targetContainer.planStatus = 'Finalized';
      targetContainer.isFinalized = true;
      targetContainer.finalizedAt = targetContainer.finalizedAt || now;
      targetContainer.allottedActualAt = now;
      targetContainer.status = trackingStatus;
      if (trackingEta && trackingEta !== 'Pending') {
        targetContainer.eta = trackingEta;
        targetContainer.destinationDate = trackingRawEta
          ? addFilingBufferDays(trackingRawEta, cleanBufferDays)
          : trackingEta;
        targetContainer.etaUpdatedAt = now;
      }
      if (trackingRawEta) {
        targetContainer.rawEta = trackingRawEta;
        targetContainer.etaUpdatedAt = now;
      }
      if (trackingDetails) {
        targetContainer.jsonCargoData = trackingDetails;
        targetContainer.lastApiSync = now;
        targetContainer.etaUpdatedAt = now;
      }
      const finalizeEtaAuditRemark =
        trackingEta && trackingEta !== 'Pending' && hasActualEtaChange(oldFinalizeEta, trackingEta)
          ? buildEtaAuditRemark({
              prevEta: oldFinalizeEta || 'Pending',
              newEta: trackingEta,
              changedBy: modifiedBy,
              changedByRole: modifiedByRole,
              through: 'Loading Plan Finalize & Allot',
              at: now,
            })
          : null;
      const finalizeRemarksToPush: any[] = [];
      if (finalizeEtaAuditRemark) finalizeRemarksToPush.push(finalizeEtaAuditRemark);
      const finalizeStatusAuditRemark = buildStatusAuditRemark({
        prevStatus: oldFinalizeStatus,
        newStatus: trackingStatus,
        changedBy: modifiedBy,
        changedByRole: modifiedByRole,
        through: 'Loading Plan Finalize & Allot',
        at: now,
      });
      if (finalizeStatusAuditRemark) finalizeRemarksToPush.push(finalizeStatusAuditRemark);

      if (finalizeRemarksToPush.length > 0) {
        if (!Array.isArray(targetContainer.remarks)) targetContainer.remarks = [];
        targetContainer.remarks.push(...finalizeRemarksToPush);
      }
      await targetContainer.save();

      // Update all shipment items under this container
      const updateShipmentPayload: Record<string, any> = {
        containerNumber: cleanNum,
        shippingLine: cleanCarrier,
        status: trackingStatus,
        loadingDate: cleanLoadingDate,
        startDate: cleanLoadingDate,
        etaBufferDays: cleanBufferDays,
      };
      if (blNumber !== undefined) {
        updateShipmentPayload.blNumber = String(blNumber || '').trim().toUpperCase();
      }
      if (cleanShippedTo) {
        updateShipmentPayload.shippedTo = cleanShippedTo;
      }
      if (trackingEta && trackingEta !== 'Pending') {
        updateShipmentPayload.eta = trackingEta;
        updateShipmentPayload.destinationDate = targetContainer.destinationDate || trackingEta;
        updateShipmentPayload.etaUpdatedAt = now;
      }
      if (trackingRawEta) {
        updateShipmentPayload.rawEta = trackingRawEta;
        updateShipmentPayload.etaUpdatedAt = now;
      }
      if (trackingDetails) {
        updateShipmentPayload.jsonCargoData = trackingDetails;
        updateShipmentPayload.lastApiSync = now;
        updateShipmentPayload.etaUpdatedAt = now;
      }

      const updateResult = await Shipment.updateMany(
        { container: targetContainer.container },
        finalizeRemarksToPush.length > 0
          ? { $set: updateShipmentPayload, $push: { containerRemarks: { $each: finalizeRemarksToPush } } }
          : { $set: updateShipmentPayload }
      );

      // Awaited safe closed-loop ML feedback + immediate targeted Tracking Agent ETA update on allotment
      try {
        const { learnFromUploadedOrUpdatedPlans } = await import('@/lib/loadingPlanMlEngine');
        await learnFromUploadedOrUpdatedPlans({
          containerAliases: [targetContainer.container],
          sourceAction: 'finalize_and_allot',
        });
      } catch {}

      const trackingAgentPromise = import('@/lib/containerTrackingAgent')
        .then(({ runContainerTrackingAgent }) =>
          runContainerTrackingAgent({
            forceRun: true,
            containerAliases: [targetContainer.container],
            source: 'loading_plan_finalize_and_allot',
          })
        )
        .catch(() => null);
      await Promise.race([
        trackingAgentPromise,
        new Promise((resolve) => setTimeout(resolve, 2500)),
      ]);

      return NextResponse.json({
        success: true,
        message: `Plan '${cleanAlias}' finalized. Allotted actual container '${cleanNum}' (${cleanCarrier}) loaded on ${cleanLoadingDate} across ${updateResult.modifiedCount} cargo items.`,
        plan: targetContainer,
      });
    }

    // ----------------------------------------------------
    // Action 5a: Revert Delivery (Make Container Undelivered)
    // ----------------------------------------------------
    if (action === 'unmark-delivered' || (action === 'mark-delivered' && body.isDelivered === false)) {
      const { container } = body;
      const cleanAlias = (container || '').trim();

      if (!cleanAlias) {
        return NextResponse.json({ error: 'Container identifier is required' }, { status: 400 });
      }

      const targetContainer = await Container.findOne({
        $or: [
          { container: new RegExp(`^${cleanAlias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
          { containerNumber: new RegExp(`^${cleanAlias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
        ],
      });

      if (!targetContainer) {
        return NextResponse.json({ error: `Container '${cleanAlias}' not found` }, { status: 404 });
      }

      const wasDelivered = Boolean(
        targetContainer.isDelivered ||
          /deliver/i.test(String(targetContainer.status || '')) ||
          (targetContainer.deliveryDate && String(targetContainer.deliveryDate).trim())
      );
      const undoWord = String(body?.confirmUndeliverText || '').trim();
      if (wasDelivered && !/^undeliver(?:ed)?$/i.test(undoWord)) {
        return NextResponse.json(
          {
            error: `Confirmation word required: type "UNDELIVERED" in the prompt to revert delivered container '${targetContainer.container}' back to Undelivered.`,
            requiresUndeliverWord: true,
          },
          { status: 400 }
        );
      }

      const restoredStatus = computeContainerStatus({
        ...targetContainer.toObject(),
        isDelivered: false,
        deliveryDate: '',
        status: '',
      }).status;
      const restoredPlanStatus = hasActualContainerNumber(targetContainer.containerNumber, targetContainer.container) ? 'Finalized' : 'Planning';

      const undoAuthUser = getAuthenticatedUser(req);
      const prevUnmarkStatus = targetContainer.status || (wasDelivered ? 'Delivered' : '');
      const unmarkStatusRemark = buildStatusAuditRemark({
        prevStatus: prevUnmarkStatus,
        newStatus: restoredStatus,
        changedBy: undoAuthUser?.username || 'admin',
        changedByRole: undoAuthUser?.role || 'admin',
        through: 'Loading Plan (Unmark Delivered)',
        extraNote: targetContainer.deliveryDate ? `Previous Delivery Date: ${targetContainer.deliveryDate}` : '',
      });

      // Revert container document
      targetContainer.deliveryDate = '';
      targetContainer.daysToDeliver = null;
      targetContainer.isDelivered = false;
      targetContainer.status = restoredStatus;
      targetContainer.planStatus = restoredPlanStatus;
      if (unmarkStatusRemark) {
        if (!Array.isArray(targetContainer.remarks)) targetContainer.remarks = [];
        targetContainer.remarks.push(unmarkStatusRemark);
      }
      await targetContainer.save();

      // Revert all shipments under this container
      const containerShipments = await Shipment.find({ container: targetContainer.container });
      const shipIds = containerShipments.map((s) => s._id);
      if (shipIds.length > 0) {
        const unmarkShipOp: any = {
          $set: {
            deliveryDate: '',
            daysToDeliver: null,
            isDelivered: false,
            status: restoredStatus,
          },
        };
        if (unmarkStatusRemark) unmarkShipOp.$push = { containerRemarks: unmarkStatusRemark };
        await Shipment.updateMany(
          { _id: { $in: shipIds } },
          unmarkShipOp
        );
      }

      // Revert WarehouseReceipt records for receipts under this container (Warehouse-Scoped)
      const affectedReceiptMap = new Map<string, { receipt: string; warehouse: string; receiptId?: any }>();
      for (const s of containerShipments) {
        if (!s.receipt) continue;
        const whKey = `${(s.warehouse || '').trim().toLowerCase()}___${s.receipt.trim().toUpperCase()}`;
        if (!affectedReceiptMap.has(whKey)) {
          affectedReceiptMap.set(whKey, {
            receipt: s.receipt,
            warehouse: s.warehouse || targetContainer.warehouse || '',
            receiptId: s.receiptId,
          });
        }
      }

      for (const item of Array.from(affectedReceiptMap.values())) {
        let wh: any = null;
        if (item.receiptId) {
          wh = await WarehouseReceipt.findById(item.receiptId);
        }
        if (!wh && item.receipt) {
          const filter: any = {
            receipt: new RegExp(`^${item.receipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
          };
          if (item.warehouse) {
            filter.warehouse = new RegExp(`^${item.warehouse.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
          }
          wh = await WarehouseReceipt.findOne(filter);
        }
        if (wh) {
          // Recalculate actual loaded quantity strictly from shipments of this warehouse receipt
          const activeShipments = await Shipment.find({
            $or: [
              { receiptId: wh._id },
              {
                receipt: new RegExp(`^${wh.receipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
                warehouse: new RegExp(`^${(wh.warehouse || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
              },
            ],
          }).lean();
          const actualLoaded = activeShipments.reduce(
            (sum: number, it: any) => sum + (parseInt(String(it.quantity || 0), 10) || 0),
            0
          );
          const deliveredShipments = activeShipments.filter((it: any) => Boolean(it.isDelivered));
          const anyStillDelivered = deliveredShipments.length > 0;

          wh.loadedQuantity = actualLoaded;
          wh.remainingQuantity = Math.max(0, wh.quantity - actualLoaded);
          wh.isDelivered = false;
          wh.deliveryDate = anyStillDelivered ? (deliveredShipments[0]?.deliveryDate || '') : '';

          if (anyStillDelivered) {
            wh.status = 'Partially Delivered';
            wh.stockstatus = 'Partially Delivered';
          } else if (wh.loadedQuantity >= wh.quantity) {
            wh.status = 'Fully Loaded';
            wh.stockstatus = 'Dispatched';
          } else if (wh.loadedQuantity > 0) {
            wh.status = 'Partially Loaded';
            wh.stockstatus = 'Partially Dispatched';
          } else {
            wh.status = 'Received in Warehouse';
            wh.stockstatus = 'In Stock';
          }
          await wh.save();
        }
      }

      return NextResponse.json({
        success: true,
        message: `Container '${targetContainer.container}' marked as Undelivered. Reverted back to Active / In Transit.`,
        plan: targetContainer,
      });
    }

    // ----------------------------------------------------
    // Action 5: Mark Container / Shipments as Delivered
    // ----------------------------------------------------
    if (action === 'mark-delivered') {
      const { container, deliveryDate, excludedReceipts } = body;
      const cleanAlias = (container || '').trim();
      const cleanDeliveryDate = (deliveryDate || '').trim();

      if (!cleanAlias) {
        return NextResponse.json({ error: 'Container identifier is required' }, { status: 400 });
      }

      // Strict Rule: Delivery Date is mandatory when marking cargo delivered
      if (!cleanDeliveryDate) {
        return NextResponse.json(
          { error: 'Delivery Date is mandatory when marking container / cargo as delivered.' },
          { status: 400 }
        );
      }

      const targetContainer = await Container.findOne({
        $or: [
          { container: new RegExp(`^${cleanAlias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
          { containerNumber: new RegExp(`^${cleanAlias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
        ],
      });

      if (!targetContainer) {
        return NextResponse.json({ error: `Container '${cleanAlias}' not found` }, { status: 404 });
      }

      const wasDelivered = Boolean(
        targetContainer.isDelivered ||
          /deliver/i.test(String(targetContainer.status || '')) ||
          (targetContainer.deliveryDate && String(targetContainer.deliveryDate).trim())
      );
      const prevLpDeliveryDate = String(targetContainer.deliveryDate || '').trim();
      const lpDateLock = checkDeliveredDateChangeLock({
        isAlreadyDelivered: wasDelivered,
        existingDeliveryDate: prevLpDeliveryDate,
        requestedDeliveryDate: cleanDeliveryDate,
        confirmStep1: body?.confirmDeliveryDateChange1 === true,
        confirmStep2Date: body?.confirmDeliveryDateChange2,
      });
      if (!lpDateLock.allowed) {
        return NextResponse.json(
          {
            error: lpDateLock.reason,
            requiresDoubleDeliveryDateConfirm: true,
            existingDeliveryDate: lpDateLock.existingDate,
            requestedDeliveryDate: lpDateLock.requestedDate,
          },
          { status: 400 }
        );
      }

      const todayIst = getTodayIstYmd();
      const etaYmd = String(targetContainer.eta || '').trim().slice(0, 10);
      const destYmd = String(targetContainer.destinationDate || '').trim().slice(0, 10);
      const effectiveEtaYmd = etaYmd > destYmd ? etaYmd : (etaYmd || destYmd);
      if (effectiveEtaYmd && /^\d{4}-\d{2}-\d{2}$/.test(effectiveEtaYmd) && effectiveEtaYmd > todayIst && !body?.confirmBeforeEta) {
        return NextResponse.json(
          {
            error: `Container '${targetContainer.container}' ETA (${effectiveEtaYmd}) is still in the future (Today IST: ${todayIst}). Status remains In Transit until Arrival.`,
            blockedByFutureEtaGuard: true,
            eta: effectiveEtaYmd,
          },
          { status: 400 }
        );
      }

      // Fetch all cargo shipments loaded in this container
      const containerShipments = await Shipment.find({ container: targetContainer.container });
      if (containerShipments.length === 0) {
        return NextResponse.json({ error: `No cargo shipments found in container '${targetContainer.container}' to deliver.` }, { status: 400 });
      }

      // Handle Excluded Receipts (Partial Delivery Exclusion)
      const excludedReceiptsSet = new Set<string>(
        Array.isArray(excludedReceipts)
          ? excludedReceipts.map((r: any) => String(r).trim().toLowerCase()).filter(Boolean)
          : []
      );

      const toDeliverShipments = containerShipments.filter(
        (s) => !excludedReceiptsSet.has(String(s.receipt || '').trim().toLowerCase())
      );
      const toExcludeShipments = containerShipments.filter(
        (s) => excludedReceiptsSet.has(String(s.receipt || '').trim().toLowerCase())
      );

      if (toDeliverShipments.length === 0) {
        return NextResponse.json(
          { error: 'All cargo receipts were excluded. At least one receipt must be selected for delivery.' },
          { status: 400 }
        );
      }

      // Calculate days to deliver
      let daysToDeliver: number | null = null;
      const originDateStr = targetContainer.loadingDate || targetContainer.startDate || targetContainer.createdAt;
      if (originDateStr && cleanDeliveryDate) {
        try {
          const dOrigin = new Date(originDateStr).getTime();
          const dDelivery = new Date(cleanDeliveryDate).getTime();
          if (!isNaN(dOrigin) && !isNaN(dDelivery) && dDelivery >= dOrigin) {
            daysToDeliver = Math.round((dDelivery - dOrigin) / (1000 * 60 * 60 * 24));
          }
        } catch {
          // ignore calculation error
        }
      }

      const isAllDelivered = toExcludeShipments.length === 0;
      const delivUser = getAuthenticatedUser(req);
      const delivNow = new Date();
      const nextLpStatus = isAllDelivered ? 'Delivered' : 'Partially Delivered';
      const lpRemarksToPush: any[] = [];
      const lpStatusRemark = buildStatusAuditRemark({
        prevStatus: targetContainer.status || '',
        newStatus: nextLpStatus,
        changedBy: delivUser?.username || 'admin',
        changedByRole: delivUser?.role || 'admin',
        through: 'Loading Plan (Mark Delivered)',
        at: delivNow,
        extraNote: `Delivery Date: ${cleanDeliveryDate}`,
      });
      if (lpStatusRemark) lpRemarksToPush.push(lpStatusRemark);
      if (wasDelivered && prevLpDeliveryDate && prevLpDeliveryDate !== cleanDeliveryDate) {
        lpRemarksToPush.push({
          date: getIstYmdFromDate(delivNow),
          remarks: `[Delivery Date Changed (2x Confirmed)] Was: ${prevLpDeliveryDate} ➔ New: ${cleanDeliveryDate} | User: ${delivUser?.username || 'admin'}`,
          createdAt: delivNow,
          createdBy: `${delivUser?.username || 'admin'} via Loading Plan`,
        });
      }

      // Update Container
      targetContainer.deliveryDate = cleanDeliveryDate;
      targetContainer.daysToDeliver = daysToDeliver;
      targetContainer.isDelivered = isAllDelivered;
      targetContainer.status = nextLpStatus;
      targetContainer.planStatus = isAllDelivered ? 'Delivered' : 'Partially Delivered';
      if (lpRemarksToPush.length > 0) {
        if (!Array.isArray(targetContainer.remarks)) targetContainer.remarks = [];
        targetContainer.remarks.push(...lpRemarksToPush);
      }
      await targetContainer.save();

      // Update Delivered Shipments
      const deliverIds = toDeliverShipments.map((s) => s._id);
      const shipDeliverOp: any = {
        $set: {
          deliveryDate: cleanDeliveryDate,
          daysToDeliver,
          isDelivered: true,
          status: 'Delivered',
        },
      };
      if (lpRemarksToPush.length > 0) shipDeliverOp.$push = { containerRemarks: { $each: lpRemarksToPush } };
      await Shipment.updateMany(
        { _id: { $in: deliverIds } },
        shipDeliverOp
      );

      // If any shipments were excluded, ensure they remain in transit / pending
      if (toExcludeShipments.length > 0) {
        const excludeIds = toExcludeShipments.map((s) => s._id);
        await Shipment.updateMany(
          { _id: { $in: excludeIds } },
          {
            $set: {
              deliveryDate: '',
              isDelivered: false,
              status: 'In Transit (Undelivered / Excluded)',
            },
          }
        );
      }

      // Update WarehouseReceipt records for delivered receipts (Warehouse-Scoped)
      const deliveredReceiptMap = new Map<string, { receipt: string; warehouse: string; receiptId?: any }>();
      for (const s of toDeliverShipments) {
        if (!s.receipt) continue;
        const whKey = `${(s.warehouse || '').trim().toLowerCase()}___${s.receipt.trim().toUpperCase()}`;
        if (!deliveredReceiptMap.has(whKey)) {
          deliveredReceiptMap.set(whKey, {
            receipt: s.receipt,
            warehouse: s.warehouse || targetContainer.warehouse || '',
            receiptId: s.receiptId,
          });
        }
      }

      for (const item of Array.from(deliveredReceiptMap.values())) {
        const whFilter: any = item.receiptId
          ? { _id: item.receiptId }
          : {
              receipt: new RegExp(`^${item.receipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
              warehouse: new RegExp(`^${item.warehouse.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
            };

        const whDoc: any = await WarehouseReceipt.findOne(whFilter);

        // Fetch all shipments for this receipt to evaluate full vs partial delivery
        const allShipmentsForReceipt = await Shipment.find({
          $or: [
            ...(item.receiptId ? [{ receiptId: item.receiptId }] : []),
            {
              receipt: new RegExp(`^${item.receipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
              warehouse: new RegExp(`^${item.warehouse.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
            },
          ],
        }).lean();

        const deliveredShipments = allShipmentsForReceipt.filter((s: any) => Boolean(s.isDelivered));
        const undeliveredShipments = allShipmentsForReceipt.filter((s: any) => !s.isDelivered);
        const deliveredCartons = deliveredShipments.reduce((sum: number, s: any) => sum + (parseInt(String(s.quantity || 0), 10) || 0), 0);

        const totalReceiptQty = whDoc ? Number(whDoc.quantity || 0) : deliveredCartons;
        const remainingWarehouseStock = whDoc ? Math.max(0, totalReceiptQty - (whDoc.loadedQuantity || 0)) : 0;

        // Fully Delivered ONLY if: no undelivered shipments, no remaining warehouse stock, and deliveredCartons >= totalReceiptQty
        const isFullyDelivered = undeliveredShipments.length === 0 && remainingWarehouseStock === 0 && deliveredCartons >= totalReceiptQty && totalReceiptQty > 0;

        if (isFullyDelivered) {
          await WarehouseReceipt.findOneAndUpdate(whFilter, {
            $set: {
              deliveryDate: cleanDeliveryDate,
              isDelivered: true,
              status: 'Delivered',
              stockstatus: 'Delivered',
            },
          });
        } else {
          await WarehouseReceipt.findOneAndUpdate(whFilter, {
            $set: {
              deliveryDate: cleanDeliveryDate,
              isDelivered: false,
              status: 'Partially Delivered',
              stockstatus: 'Partially Delivered',
            },
          });
        }
      }

      // Evict container from cache memory upon being marked delivered
      await invalidateContainerCache(targetContainer.container);
      if (targetContainer.containerNumber) {
        await invalidateContainerCache(targetContainer.containerNumber);
      }

      return NextResponse.json({
        success: true,
        message: isAllDelivered
          ? `Container '${targetContainer.container}' completely marked as DELIVERED on ${cleanDeliveryDate}${daysToDeliver !== null ? ` (${daysToDeliver} days turnaround)` : ''}.`
          : `Container '${targetContainer.container}' marked as PARTIALLY DELIVERED on ${cleanDeliveryDate}. (${toDeliverShipments.length} items delivered, ${toExcludeShipments.length} receipt items excluded and kept in transit).`,
        plan: targetContainer,
        deliveredCount: toDeliverShipments.length,
        excludedCount: toExcludeShipments.length,
      });
    }

    // ----------------------------------------------------
    // Action 6: De-map Actual Carrier Container from Plan
    // ----------------------------------------------------
    if (action === 'demap-actual') {
      const { container } = body;
      const cleanAlias = (container || '').trim();

      if (!cleanAlias) {
        return NextResponse.json({ error: 'Container identifier is required to de-map actual container' }, { status: 400 });
      }

      const targetContainer = await Container.findOne({
        container: new RegExp(`^${cleanAlias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
      });

      if (!targetContainer) {
        return NextResponse.json({ error: `Container plan '${cleanAlias}' not found` }, { status: 404 });
      }

      const previousActual = targetContainer.containerNumber;

      targetContainer.containerNumber = '';
      targetContainer.allottedActualAt = null;
      targetContainer.planStatus = 'Planning';
      targetContainer.isFinalized = false;
      targetContainer.status = 'Pending';
      await targetContainer.save();

      // Update all shipment records under this internal container
      await Shipment.updateMany(
        { container: targetContainer.container },
        {
          $set: {
            containerNumber: '',
            status: 'Pending',
          },
        }
      );

      return NextResponse.json({
        success: true,
        message: `Successfully de-mapped actual carrier container '${previousActual || 'Unassigned'}' from internal container '${cleanAlias}'. The container is now unallotted.`,
        plan: targetContainer,
      });
    }

    // ----------------------------------------------------
    // Action 6b: Alter Container Identifier / Actual No / Carrier Across Entire Database
    // ----------------------------------------------------
    if (action === 'alter-container') {
      const {
        oldContainer,
        newContainer,
        containerNumber,
        shippingLine,
        warehouse,
        loadingDate,
        shippedTo,
        autoSync,
        etaBufferDays,
        destinationDate,
      } = body;

      const cleanOldAlias = (oldContainer || '').trim();
      if (!cleanOldAlias) {
        return NextResponse.json({ error: 'Original container alias is required' }, { status: 400 });
      }

      const targetContainer = await Container.findOne({
        container: new RegExp(`^${cleanOldAlias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
      });

      if (!targetContainer) {
        return NextResponse.json({ error: `Container '${cleanOldAlias}' not found` }, { status: 404 });
      }

      let cleanBufferDays = etaBufferDays !== undefined ? parseInt(String(etaBufferDays), 10) : (targetContainer.etaBufferDays !== undefined ? targetContainer.etaBufferDays : 7);
      if (isNaN(cleanBufferDays) || cleanBufferDays < 0) cleanBufferDays = 7;
      targetContainer.etaBufferDays = cleanBufferDays;

      const cleanNewAlias = (newContainer || '').trim().toUpperCase();
      const isRenamingAlias = cleanNewAlias && cleanNewAlias !== targetContainer.container.toUpperCase();

      if (isRenamingAlias) {
        const conflict = await Container.findOne({
          container: new RegExp(`^${cleanNewAlias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
        });
        if (conflict) {
          return NextResponse.json(
            { error: `Container alias '${cleanNewAlias}' already exists. Please choose a different unique identifier.` },
            { status: 400 }
          );
        }
      }

      const finalAlias = isRenamingAlias ? cleanNewAlias : targetContainer.container;
      const cleanCarrierNum = containerNumber !== undefined ? String(containerNumber).trim() : targetContainer.containerNumber;
      const cleanShippingLine = shippingLine !== undefined ? String(shippingLine).trim() : targetContainer.shippingLine;
      const cleanWarehouse = warehouse !== undefined ? String(warehouse).trim() : targetContainer.warehouse;
      let cleanLoadingDate = loadingDate !== undefined ? String(loadingDate).trim() : targetContainer.loadingDate;
      const cleanShippedTo = shippedTo !== undefined ? String(shippedTo).trim() : targetContainer.shippedTo;

      const user = getAuthenticatedUser(req);
      const modifiedBy = user?.username || 'admin';
      const modifiedByRole = user?.role || 'admin';
      const alterNow = new Date();
      const oldAlterEta = targetContainer.eta || targetContainer.destinationDate || '';

      // If carrier container assigned, but API could not find it and user did not enter manually
      if (cleanCarrierNum && !cleanLoadingDate) {
        return NextResponse.json(
          { error: 'Carrier API could not find loading date for this container. Please enter the Loading Date manually.' },
          { status: 400 }
        );
      }

      let hasExplicitAlterEta = false;
      // If custom destination / public ETA date explicitly provided or offset recalculation needed
      if (destinationDate !== undefined && String(destinationDate).trim()) {
        const nextDest = String(destinationDate).trim();
        targetContainer.destinationDate = nextDest;
        if (!targetContainer.eta || targetContainer.eta === 'Pending' || targetContainer.eta === oldAlterEta) {
          targetContainer.eta = nextDest;
        }
        targetContainer.etaUpdatedAt = alterNow;
        hasExplicitAlterEta = true;
        const lockFields = buildHumanEtaLockFields({
          username: modifiedBy,
          role: modifiedByRole,
          source: 'Loading Plan Alter Container',
          now: alterNow,
        });
        Object.assign(targetContainer, lockFields);
      } else if (targetContainer.rawEta) {
        targetContainer.destinationDate = addFilingBufferDays(targetContainer.rawEta, cleanBufferDays);
        if (!targetContainer.etaUpdatedAt) targetContainer.etaUpdatedAt = alterNow;
      }

      // Update Container document
      targetContainer.container = finalAlias;
      targetContainer.planNumber = finalAlias;
      targetContainer.containerNumber = cleanCarrierNum;
      targetContainer.shippingLine = cleanShippingLine || 'MSC';
      if (cleanWarehouse) {
        targetContainer.warehouse = cleanWarehouse;
        targetContainer.shippedFrom = `${cleanWarehouse}, China`;
      }
      if (cleanLoadingDate) {
        targetContainer.loadingDate = cleanLoadingDate;
        targetContainer.startDate = cleanLoadingDate;
      }
      if (cleanShippedTo) targetContainer.shippedTo = cleanShippedTo;

      if (cleanCarrierNum) {
        targetContainer.isFinalized = true;
        targetContainer.planStatus = targetContainer.status === 'Delivered' ? 'Delivered' : 'Finalized';
      }

      const alterEtaAuditRemark = hasActualEtaChange(oldAlterEta, targetContainer.eta || targetContainer.destinationDate)
        ? buildEtaAuditRemark({
            prevEta: oldAlterEta || 'Pending',
            newEta: targetContainer.eta || targetContainer.destinationDate,
            changedBy: modifiedBy,
            changedByRole: modifiedByRole,
            through: 'Loading Plan Alter Container',
            at: alterNow,
          })
        : null;
      if (alterEtaAuditRemark) {
        if (!Array.isArray(targetContainer.remarks)) targetContainer.remarks = [];
        targetContainer.remarks.push(alterEtaAuditRemark);
      }

      await targetContainer.save();

      // Update ALL shipments in Shipment collection across the entire database
      const shipmentUpdatePayload: Record<string, any> = {
        container: finalAlias,
        containerNumber: cleanCarrierNum,
        shippingLine: cleanShippingLine || 'MSC',
      };
      if (hasExplicitAlterEta) {
        Object.assign(
          shipmentUpdatePayload,
          buildHumanEtaLockFields({
            username: modifiedBy,
            role: modifiedByRole,
            source: 'Loading Plan Alter Container',
            now: alterNow,
          })
        );
      }
      if (cleanWarehouse) shipmentUpdatePayload.warehouse = cleanWarehouse;
      if (cleanLoadingDate) {
        shipmentUpdatePayload.loadingDate = cleanLoadingDate;
        shipmentUpdatePayload.startDate = cleanLoadingDate;
      }
      if (cleanShippedTo) shipmentUpdatePayload.shippedTo = cleanShippedTo;
      if (targetContainer.eta && targetContainer.eta !== 'Pending') {
        shipmentUpdatePayload.eta = targetContainer.eta;
      }
      if (targetContainer.destinationDate) {
        shipmentUpdatePayload.destinationDate = targetContainer.destinationDate;
      }
      if (targetContainer.etaUpdatedAt) {
        shipmentUpdatePayload.etaUpdatedAt = targetContainer.etaUpdatedAt;
      }
      if (targetContainer.etaBufferDays !== undefined) {
        shipmentUpdatePayload.etaBufferDays = targetContainer.etaBufferDays;
      }
      if (targetContainer.rawEta) shipmentUpdatePayload.rawEta = targetContainer.rawEta;
      if (targetContainer.status && targetContainer.status !== 'Planning') {
        shipmentUpdatePayload.status = targetContainer.status;
      }
      if (targetContainer.apiCalled) shipmentUpdatePayload.apiCalled = true;

      const shipmentsUpdated = await Shipment.updateMany(
        { container: new RegExp(`^${cleanOldAlias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
        alterEtaAuditRemark
          ? { $set: shipmentUpdatePayload, $push: { containerRemarks: alterEtaAuditRemark } }
          : { $set: shipmentUpdatePayload }
      );

      if (!hasExplicitAlterEta && hasActualContainerNumber(cleanCarrierNum) && targetContainer.status !== 'Delivered') {
        void import('@/lib/containerTrackingAgent')
          .then(({ runContainerTrackingAgent }) =>
            runContainerTrackingAgent({
              forceRun: true,
              containerAliases: [finalAlias],
              source: 'loading_plan_alter_container',
            })
          )
          .catch(() => {});
      }

      // Update SyncError collection if any records exist
      try {
        const SyncError = (await import('@/models/SyncError')).default;
        await SyncError.updateMany(
          { container: new RegExp(`^${cleanOldAlias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
          { $set: { container: finalAlias } }
        );
      } catch {}

      return NextResponse.json({
        success: true,
        message: `Container successfully updated to '${finalAlias}' (Actual: ${cleanCarrierNum || 'Unassigned'}) across Container record and ${shipmentsUpdated.modifiedCount} shipment(s).`,
        plan: targetContainer,
        modifiedShipments: shipmentsUpdated.modifiedCount,
      });
    }

    // ----------------------------------------------------
    // ----------------------------------------------------
    // Action 7: Delete Loading Plan / Container (With Process Integrity Rules)
    // ----------------------------------------------------
    if (action === 'delete-plan') {
      const { container, unloadFirst } = body;
      const cleanAlias = (container || '').trim();

      if (!cleanAlias) {
        return NextResponse.json({ error: 'Container identifier is required for deletion' }, { status: 400 });
      }

      const targetContainer = await Container.findOne({
        container: new RegExp(`^${cleanAlias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
      });

      if (!targetContainer) {
        return NextResponse.json({ error: `Container plan '${cleanAlias}' not found` }, { status: 404 });
      }

      const shipments = await Shipment.find({
        container: targetContainer.container,
      });
      const shipmentsCount = shipments.length;

      let totalRestored = 0;
      if (shipmentsCount > 0 && unloadFirst) {
        const affectedReceiptIds = new Set<string>();

        for (const s of shipments) {
          const qty = parseInt(String(s.quantity || 0), 10) || 0;
          totalRestored += qty;
          let whReceipt: any = null;
          if (s.receiptId) {
            whReceipt = await WarehouseReceipt.findById(s.receiptId);
          }
          if (!whReceipt && s.receipt) {
            const whFilter: any = {
              receipt: new RegExp(`^${(s.receipt || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
            };
            if (s.warehouse) {
              whFilter.warehouse = new RegExp(`^${s.warehouse.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
            }
            whReceipt = await WarehouseReceipt.findOne(whFilter);
          }
          if (whReceipt) {
            affectedReceiptIds.add(String(whReceipt._id));
          }
          await Shipment.findByIdAndDelete(s._id);
        }

        // Recalculate each affected warehouse receipt strictly from its remaining shipments
        for (const rId of Array.from(affectedReceiptIds)) {
          const whReceipt = await WarehouseReceipt.findById(rId);
          if (whReceipt) {
            const remainingShipments = await Shipment.find({
              $or: [
                { receiptId: whReceipt._id },
                {
                  receipt: new RegExp(`^${whReceipt.receipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
                  warehouse: new RegExp(`^${(whReceipt.warehouse || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
                },
              ],
            }).lean();
            const actualLoaded = remainingShipments.reduce(
              (sum: number, s: any) => sum + (parseInt(String(s.quantity || 0), 10) || 0),
              0
            );
            whReceipt.loadedQuantity = actualLoaded;
            whReceipt.remainingQuantity = Math.max(0, (whReceipt.quantity || 0) - actualLoaded);
            if (whReceipt.loadedQuantity <= 0) {
              whReceipt.status = 'Received in Warehouse';
              whReceipt.stockstatus = 'In Stock';
            } else if (whReceipt.loadedQuantity >= (whReceipt.quantity || 0)) {
              whReceipt.status = 'Fully Loaded';
              whReceipt.stockstatus = 'Dispatched';
            } else {
              whReceipt.status = 'Partially Loaded';
              whReceipt.stockstatus = 'Partially Dispatched';
            }
            await whReceipt.save();
          }
        }
      } else if (shipmentsCount > 0) {
        const totalQty = shipments.reduce((sum, s) => sum + (parseInt(String(s.quantity || 0), 10) || 0), 0);
        return NextResponse.json(
          {
            error: `Cannot delete container '${cleanAlias}': It still contains ${shipmentsCount} loaded cargo item(s) (${totalQty} CTN). Under process rules, you must unload the container first before deleting it.`,
            hasShipments: true,
            shipmentsCount,
            totalQuantity: totalQty,
          },
          { status: 400 }
        );
      }

      // Delete container cleanly
      await Container.findByIdAndDelete(targetContainer._id);

      // Clean up SyncError collection if any records exist
      try {
        const SyncError = (await import('@/models/SyncError')).default;
        await SyncError.deleteMany({
          container: new RegExp(`^${cleanAlias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
        });
      } catch {}

      return NextResponse.json({
        success: true,
        message: shipmentsCount > 0 && unloadFirst
          ? `Unloaded ${shipmentsCount} cargo item(s) (${totalRestored} CTN restored to China warehouse stock) and deleted container '${cleanAlias}'.`
          : `Container '${cleanAlias}' has been successfully deleted.`,
        deletedContainer: cleanAlias,
        unloadedCount: shipmentsCount,
        restoredCartons: totalRestored,
      });
    }

    // ----------------------------------------------------
    // Action: Save / Edit Rate of Goods, Items Breakdown, and Remarks
    // ----------------------------------------------------
    if (action === 'save-rate-of-goods' || action === 'update-rate-of-goods') {
      const {
        shipmentId,
        receiptId,
        receipt,
        container,
        warehouse,
        goodsItems,
        rate,
        rateFixed,
        totalCost,
        cost,
        remarks,
        isLabblerGoods,
      } = body;

      const cleanReceipt = (receipt || '').trim();
      const cleanContainer = (container || '').trim();

      if (!shipmentId && !receiptId && !cleanReceipt) {
        return NextResponse.json(
          { error: 'Shipment ID, Receipt ID, or Receipt number is required' },
          { status: 400 }
        );
      }

      // 1. Find Shipment if loaded in container
      let shipment: any = null;
      if (shipmentId) {
        shipment = await Shipment.findById(shipmentId);
      }
      if (!shipment && cleanReceipt) {
        const query: any = {
          receipt: new RegExp(`^${cleanReceipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
        };
        if (cleanContainer) {
          query.container = new RegExp(`^${cleanContainer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
        }
        shipment = await Shipment.findOne(query);
      }

      // 2. Find Warehouse Receipt
      let whReceipt: any = null;
      if (receiptId) {
        whReceipt = await WarehouseReceipt.findById(receiptId);
      }
      if (!whReceipt && shipment?.receiptId) {
        whReceipt = await WarehouseReceipt.findById(shipment.receiptId);
      }
      if (!whReceipt && cleanReceipt) {
        const whQuery: any = {
          receipt: new RegExp(`^${cleanReceipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
        };
        if (warehouse && warehouse !== 'ALL') {
          whQuery.warehouse = new RegExp(`^${warehouse.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
        }
        whReceipt = await WarehouseReceipt.findOne(whQuery);
      }

      if (!shipment && !whReceipt) {
        return NextResponse.json(
          { error: `Receipt cargo #${cleanReceipt || shipmentId} not found in database` },
          { status: 404 }
        );
      }

      // Format goodsItems cleanly
      const formattedItems = Array.isArray(goodsItems)
        ? goodsItems.map((item: any) => {
            const itemName = (item.name || item.itemName || '').trim();
            const rateVal = item.rate !== undefined && item.rate !== '' ? item.rate : '';
            const rateUnit = item.rateUnit || 'CTN';
            const ctn = Number(item.ctn) || Number(item.quantity) || 0;
            const cbm = item.cbm !== undefined ? String(item.cbm).trim() : '';
            const weight = item.weight !== undefined ? String(item.weight).trim() : '';
            const costVal = item.cost !== undefined && item.cost !== '' ? item.cost : '';
            const itemRemarks = (item.remarks || '').trim();

            return {
              name: itemName,
              rate: rateVal,
              rateUnit,
              ctn,
              cbm,
              weight,
              cost: costVal,
              remarks: itemRemarks,
            };
          })
        : [];

      const finalRemarks = (remarks || '').trim();
      const hasRemarks = finalRemarks.length > 0 || formattedItems.some((it: any) => it.remarks && it.remarks.length > 0);
      const isLabbler = Boolean(isLabblerGoods || hasRemarks);
      const finalRate = rate !== undefined && String(rate).trim() !== '' ? String(rate).trim() : (shipment?.rate || whReceipt?.rate || '');
      const finalCost = totalCost !== undefined && totalCost !== '' ? totalCost : (cost !== undefined && cost !== '' ? cost : (shipment?.totalCost || ''));
      const isRateFixed = Boolean(rateFixed);

      const primaryCommodity = formattedItems.length > 0 && formattedItems[0].name
        ? formattedItems.map((it: any) => it.name).filter(Boolean).join(', ')
        : '';

      // Update Shipment if present
      if (shipment) {
        shipment.goodsItems = formattedItems;
        shipment.rate = finalRate;
        shipment.rateFixed = isRateFixed;
        shipment.totalCost = finalCost;
        shipment.cost = finalCost;
        shipment.remarks = finalRemarks;
        shipment.isLabblerGoods = isLabbler;
        if (primaryCommodity && (!shipment.commodity || shipment.commodity === 'Cargo' || formattedItems.length === 1)) {
          shipment.commodity = primaryCommodity;
          shipment.english = primaryCommodity;
        }
        await shipment.save();
      }

      // Update WarehouseReceipt if present
      if (whReceipt) {
        whReceipt.goodsItems = formattedItems;
        whReceipt.rate = finalRate;
        whReceipt.rateFixed = isRateFixed;
        whReceipt.totalCost = finalCost;
        whReceipt.cost = finalCost;
        whReceipt.remarks = finalRemarks;
        whReceipt.notes = finalRemarks || whReceipt.notes;
        whReceipt.isLabblerGoods = isLabbler;

        if (formattedItems.length > 0) {
          whReceipt.items = formattedItems.map((it: any) => ({
            itemName: it.name,
            quantity: it.ctn,
            weight: it.weight,
            volume: it.cbm,
            rate: it.rate,
            rateUnit: it.rateUnit,
            cost: it.cost,
            remarks: it.remarks,
            packaging: whReceipt.packaging || 'Carton',
          }));
        }

        if (primaryCommodity && (!whReceipt.commodity || whReceipt.commodity === 'Cargo' || (!shipment && formattedItems.length === 1))) {
          whReceipt.commodity = primaryCommodity;
          whReceipt.english = primaryCommodity;
        }
        await whReceipt.save();
      }

      // If updating from warehouse stock and shipments already exist for this receipt, sync to all existing shipments as well
      if (whReceipt && !shipment) {
        await Shipment.updateMany(
          {
            $or: [
              { receiptId: whReceipt._id },
              { receipt: new RegExp(`^${whReceipt.receipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
            ],
          },
          {
            $set: {
              goodsItems: formattedItems,
              rate: finalRate,
              rateFixed: isRateFixed,
              totalCost: finalCost,
              cost: finalCost,
              remarks: finalRemarks,
              isLabblerGoods: isLabbler,
            },
          }
        );
      }

      const returnShipment = shipment || {
        _id: whReceipt?._id,
        receipt: whReceipt?.receipt,
        container: cleanContainer || 'Warehouse Stock',
        rate: finalRate,
        rateFixed: isRateFixed,
        totalCost: finalCost,
        cost: finalCost,
        remarks: finalRemarks,
        isLabblerGoods: isLabbler,
        goodsItems: formattedItems,
      };

      return NextResponse.json({
        success: true,
        message: `Rate of goods, items breakdown, and remarks saved successfully for Receipt #${returnShipment.receipt}${returnShipment.container ? ` (${returnShipment.container})` : ''}`,
        shipment: returnShipment,
        receipt: whReceipt,
      });
    }

    return NextResponse.json({ error: `Invalid action '${action}'` }, { status: 400 });
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Loading plan operation failed' }, { status: 500 });
  }
}

// DELETE: HTTP DELETE endpoint supporting query params ?container=...&unloadFirst=true
export async function DELETE(req: NextRequest) {
  if (!isSuperAdminAuthenticated(req)) {
    return NextResponse.json(
      { error: 'Forbidden: Any change in data can only be made by Super Admin.' },
      { status: 403 }
    );
  }

  try {
    const { searchParams } = new URL(req.url);
    let container = searchParams.get('container')?.trim();
    let unloadFirst = searchParams.get('unloadFirst') === 'true';

    if (!container) {
      try {
        const body = await req.json();
        container = body.container?.trim();
        if (body.unloadFirst !== undefined) unloadFirst = Boolean(body.unloadFirst);
      } catch {}
    }

    if (!container) {
      return NextResponse.json({ error: 'Container alias is required for deletion' }, { status: 400 });
    }

    await connectToDatabase();

    const targetContainer = await Container.findOne({
      container: new RegExp(`^${container.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
    });

    if (!targetContainer) {
      return NextResponse.json({ error: `Container plan '${container}' not found` }, { status: 404 });
    }

    const shipments = await Shipment.find({
      container: targetContainer.container,
    });
    const shipmentsCount = shipments.length;

    let totalRestored = 0;
    if (shipmentsCount > 0 && unloadFirst) {
      const affectedReceiptIds = new Set<string>();

      for (const s of shipments) {
        const qty = parseInt(String(s.quantity || 0), 10) || 0;
        totalRestored += qty;
        let whReceipt: any = null;
        if (s.receiptId) {
          whReceipt = await WarehouseReceipt.findById(s.receiptId);
        }
        if (!whReceipt && s.receipt) {
          const whFilter: any = {
            receipt: new RegExp(`^${(s.receipt || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
          };
          if (s.warehouse) {
            whFilter.warehouse = new RegExp(`^${s.warehouse.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
          }
          whReceipt = await WarehouseReceipt.findOne(whFilter);
        }
        if (whReceipt) {
          affectedReceiptIds.add(String(whReceipt._id));
        }
        await Shipment.findByIdAndDelete(s._id);
      }

      // Recalculate each affected warehouse receipt strictly from its remaining shipments
      for (const rId of Array.from(affectedReceiptIds)) {
        const whReceipt = await WarehouseReceipt.findById(rId);
        if (whReceipt) {
          const remainingShipments = await Shipment.find({
            $or: [
              { receiptId: whReceipt._id },
              {
                receipt: new RegExp(`^${whReceipt.receipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
                warehouse: new RegExp(`^${(whReceipt.warehouse || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
              },
            ],
          }).lean();
          const actualLoaded = remainingShipments.reduce(
            (sum: number, s: any) => sum + (parseInt(String(s.quantity || 0), 10) || 0),
            0
          );
          whReceipt.loadedQuantity = actualLoaded;
          whReceipt.remainingQuantity = Math.max(0, (whReceipt.quantity || 0) - actualLoaded);
          if (whReceipt.loadedQuantity <= 0) {
            whReceipt.status = 'Received in Warehouse';
            whReceipt.stockstatus = 'In Stock';
          } else if (whReceipt.loadedQuantity >= (whReceipt.quantity || 0)) {
            whReceipt.status = 'Fully Loaded';
            whReceipt.stockstatus = 'Dispatched';
          } else {
            whReceipt.status = 'Partially Loaded';
            whReceipt.stockstatus = 'Partially Dispatched';
          }
          await whReceipt.save();
        }
      }
    } else if (shipmentsCount > 0) {
      const totalQty = shipments.reduce((sum, s) => sum + (parseInt(String(s.quantity || 0), 10) || 0), 0);
      return NextResponse.json(
        {
          error: `Cannot delete container '${container}': It still contains ${shipmentsCount} loaded cargo item(s) (${totalQty} CTN). Under process rules, you must unload the container first before deleting it.`,
          hasShipments: true,
          shipmentsCount,
          totalQuantity: totalQty,
        },
        { status: 400 }
      );
    }

    // Delete container cleanly
    await Container.findByIdAndDelete(targetContainer._id);

    // Clean up SyncError collection if any records exist
    try {
      const SyncError = (await import('@/models/SyncError')).default;
      await SyncError.deleteMany({
        container: new RegExp(`^${container.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
      });
    } catch {}

    return NextResponse.json({
      success: true,
      message: shipmentsCount > 0 && unloadFirst
        ? `Unloaded ${shipmentsCount} cargo item(s) (${totalRestored} CTN restored to China warehouse stock) and deleted container '${container}'.`
        : `Container '${container}' has been successfully deleted.`,
      deletedContainer: container,
      unloadedCount: shipmentsCount,
      restoredCartons: totalRestored,
    });
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Failed to delete container' }, { status: 500 });
  }
}
