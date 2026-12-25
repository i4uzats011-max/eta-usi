import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import { isPostgresEnabled, pgQuery } from '@/lib/postgres';
import Shipment from '@/models/Shipment';
import Container from '@/models/Container';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import { translateToEnglish } from '@/lib/translate';
import { formatGlobalDate } from '@/lib/dateUtils';
import { calculateCommittedEta, getContainerForReceiptDate } from '@/lib/committedEtaHelper';
import { fetchSingleReceiptFromChina } from '@/lib/chinaSyncEngine';
import { isAnyAuthenticated } from '@/lib/auth';
import { isMarkaMatch, normalizeWhGroupCode } from '@/lib/liveTrackingResolver';
import { decodeSundayKiteContainer, isKs29PublicAirBatchCode, maskContainerForPublic } from '@/lib/sundayKiteContainer';
import { getWarehouseGroupRegexes } from '@/lib/warehouseStockReconciler';
import { computeContainerStatus } from '@/lib/containerStatus';

export const dynamic = 'force-dynamic';

function formatVolumeWithDecimals(vol: any): string {
  if (vol === null || vol === undefined || vol === '' || vol === 'N/A') return 'N/A';
  const clean = String(vol).replace(/cbm|m3/gi, '').trim();
  const n = parseFloat(clean);
  if (!isNaN(n)) {
    if (clean.includes('.')) {
      return clean;
    }
    return n.toFixed(2);
  }
  return clean;
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const receiptQuery = searchParams.get('receipt')?.trim();

  if (!receiptQuery) {
    return NextResponse.json({ error: 'Receipt parameter is required' }, { status: 400 });
  }

  const cartonsParam = searchParams.get('cartons')?.trim();

  try {
    const usePg = isPostgresEnabled();
    if (!usePg) {
      await connectToDatabase();
    }

    // Fetch WarehouseReceipt docs and Shipment count in parallel for sub-3s tracking response
    const receiptRegex = new RegExp(`^${receiptQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
    let [matchingWhItems, existingShipmentCount]: [any[], number] = usePg
      ? await Promise.all([
          pgQuery<{ raw_doc: any }>(
            `SELECT raw_doc FROM warehouse_receipts WHERE LOWER(receipt) = LOWER($1) ORDER BY created_at DESC`,
            [receiptQuery]
          ).then((r) => r.rows.map((x) => x.raw_doc)),
          pgQuery<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt FROM shipments WHERE LOWER(receipt) = LOWER($1)`,
            [receiptQuery]
          ).then((r) => r.rows[0]?.cnt ?? 0),
        ])
      : await Promise.all([
          WarehouseReceipt.find({ receipt: { $regex: receiptRegex } }).sort({ createdAt: -1 }).lean(),
          Shipment.countDocuments({ receipt: { $regex: receiptRegex } }),
        ]);

    // User Rule: If receipt not found in DB, search in China warehouse, update DB, then show results to public user!
    const looksLikeContainerCode =
      decodeSundayKiteContainer(receiptQuery).valid ||
      isKs29PublicAirBatchCode(receiptQuery) ||
      /^[A-Z]{4}\d{7}$/i.test(receiptQuery) ||
      /^(USI|USSI)[-_\s]?\d+/i.test(receiptQuery);
    if (matchingWhItems.length === 0 && existingShipmentCount === 0 && !looksLikeContainerCode) {
      try {
        const chinaResult = await fetchSingleReceiptFromChina(receiptQuery, 'ALL');
        if (chinaResult.success && chinaResult.receipt) {
          matchingWhItems = usePg
            ? await pgQuery<{ raw_doc: any }>(
                `SELECT raw_doc FROM warehouse_receipts WHERE LOWER(receipt) = LOWER($1) ORDER BY created_at DESC`,
                [receiptQuery]
              ).then((r) => r.rows.map((x) => x.raw_doc))
            : await WarehouseReceipt.find({
                receipt: { $regex: new RegExp(`^${receiptQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
              }).sort({ createdAt: -1 }).lean();
        }
      } catch (err) {
        console.warn(`[Public Track Search] Auto-fetch from China warehouse failed for ${receiptQuery}:`, err);
      }
    }

    const distinctWhNames = Array.from(new Set(matchingWhItems.map((w) => (w.warehouse || 'China Warehouse').trim())));

    let whItem: any = null;
    let selectedWarehouse: string = '';

    if (distinctWhNames.length > 1) {
      // Duplicate receipt across warehouses!
      // Must check cartons against China Warehouse Receipt (w.quantity)
      if (!cartonsParam) {
        return NextResponse.json({
          success: false,
          requiresCartonVerification: true,
          receipt: receiptQuery,
          warehouseCount: distinctWhNames.length,
          message: `Receipt #${receiptQuery} was found in multiple China warehouses. Please enter the number of cartons (CTN) printed on your warehouse receipt to verify your cargo.`,
        });
      }

      const parsedCartons = parseInt(cartonsParam, 10);
      if (isNaN(parsedCartons) || parsedCartons <= 0) {
        return NextResponse.json(
          { error: 'Please enter a valid positive carton count to verify your cargo.' },
          { status: 400 }
        );
      }

      // Match against China Warehouse Receipt quantity (pieces / carton count)
      whItem = matchingWhItems.find((w) => Number(w.quantity) === parsedCartons);

      if (!whItem) {
        return NextResponse.json(
          {
            error: `Carton count (${parsedCartons} CTN) does not match any China warehouse receipt for #${receiptQuery}. Please check your warehouse receipt slip.`,
            requiresCartonVerification: true,
            receipt: receiptQuery,
          },
          { status: 400 }
        );
      }

      selectedWarehouse = whItem.warehouse;
    } else {
      whItem = matchingWhItems[0] || null;
      if (whItem) selectedWarehouse = whItem.warehouse;
    }

    if (whItem) {
      whItem = {
        ...whItem,
        deliveryDate: whItem.deliveryDate ? (formatGlobalDate(whItem.deliveryDate) || whItem.deliveryDate) : '',
        isDelivered: Boolean(whItem.isDelivered || (whItem.status && whItem.status.toLowerCase().includes('deliver'))),
      };
    }

    // Query shipments using canonical Warehouse Group aliases (e.g. RS-21 === Guangzhou, AS-14 === Yiwu)
    const receiptExactRegex = new RegExp(`^${receiptQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
    const getWarehouseAliasRegexes = (whName?: string): RegExp[] => getWarehouseGroupRegexes(whName);

    let rawShipments: any[] = [];
    if (usePg) {
      const candidateSh = await pgQuery<{ raw_doc: any }>(
        `SELECT raw_doc FROM shipments WHERE LOWER(receipt) = LOWER($1) ORDER BY created_at DESC`,
        [receiptQuery]
      ).then((r) => r.rows.map((x) => x.raw_doc));

      if (whItem) {
        const whAliases = getWarehouseAliasRegexes(selectedWarehouse || whItem.warehouse);
        rawShipments = candidateSh.filter(
          (sh) =>
            (sh.receiptId && String(sh.receiptId) === String(whItem._id)) ||
            (whAliases.length === 0 || whAliases.some((rx) => rx.test(String(sh.warehouse || ''))))
        );
        if (rawShipments.length === 0 && whItem.mainMarka) {
          rawShipments = candidateSh.filter(
            (sh) =>
              isMarkaMatch(whItem.mainMarka, sh.mainMarka || sh.subMarka || sh.party) ||
              (whItem.quantity && Number(sh.quantity) === Number(whItem.quantity))
          );
        }
      } else {
        rawShipments = candidateSh;
      }
    } else if (whItem) {
      const whAliases = getWarehouseAliasRegexes(selectedWarehouse || whItem.warehouse);
      rawShipments = await Shipment.find({
        $or: [
          { receiptId: whItem._id },
          ...(whAliases.length > 0
            ? [{ receipt: { $regex: receiptExactRegex }, warehouse: { $in: whAliases } }]
            : [{ receipt: { $regex: receiptExactRegex } }]),
        ],
      })
        .sort({ uploadedAt: -1 })
        .lean();

      // Secondary composite match: same receipt + matching Marka if warehouse label differed completely
      if (rawShipments.length === 0 && whItem.mainMarka) {
        const candidateSh: any[] = await Shipment.find({ receipt: { $regex: receiptExactRegex } })
          .sort({ uploadedAt: -1 })
          .lean();
        rawShipments = candidateSh.filter(
          (sh) =>
            isMarkaMatch(whItem.mainMarka, sh.mainMarka || sh.subMarka || sh.party) ||
            (whItem.quantity && Number(sh.quantity) === Number(whItem.quantity))
        );
      }
    } else {
      rawShipments = await Shipment.find({ receipt: { $regex: receiptExactRegex } })
        .sort({ uploadedAt: -1 })
        .lean();
    }

    if ((!rawShipments || rawShipments.length === 0) && !whItem) {
      return NextResponse.json(
        { error: `No cargo record found for receipt number '${receiptQuery}'` },
        { status: 404 }
      );
    }

    if (!rawShipments || rawShipments.length === 0) {
      const whDate = whItem.date || whItem.createdAt;
      const fallbackEta = null;
      const fallbackFormattedEta = '-';

      const dummyShipment = {
        id: String(whItem._id),
        receipt: receiptQuery,
        party: whItem.party || 'General Party',
        container: '', // User rule: if container not in db, do not show container no
        status: whItem.isDelivered ? 'Delivered' : 'In Transit',
        portDate: null,
        dateOfDelivery: whItem.isDelivered ? (whItem.deliveryDate || fallbackFormattedEta) : fallbackFormattedEta,
        expectedDeliveryDate: fallbackFormattedEta,
        eta: fallbackFormattedEta,
        deliveryDate: whItem.deliveryDate || '',
        isDelivered: Boolean(whItem.isDelivered),
        daysToDeliver: null,
        etaUpdatedAt: null,
        english: translateToEnglish(whItem.english || whItem.commodity || whItem.chinese),
        commodity: translateToEnglish(whItem.commodity || whItem.english || whItem.chinese),
        quantity: String(whItem.quantity || '0'),
        cartons: String(whItem.quantity || '0'),
        packets: String(whItem.quantity || '0'),
        originalTotalQuantity: whItem.quantity,
        isSplit: false,
        splitIndex: 1,
        weight: whItem.weight || 'N/A',
        volume: formatVolumeWithDecimals(whItem.volume),
        date: undefined,
        warehouse: whItem.warehouse || 'China Warehouse',
        warehouseEntry: undefined,
        packaging: whItem.packaging || 'N/A',
        mainMarka: whItem.mainMarka || '',
        subMarka: whItem.subMarka || '',
        items: whItem.items || [],
      };

      const sanitizedWhItem = { ...whItem };
      delete sanitizedWhItem.date;
      delete sanitizedWhItem.receiptDate;
      delete sanitizedWhItem.warehouseEntry;

      return NextResponse.json({
        success: true,
        count: 1,
        receipt: receiptQuery,
        data: dummyShipment,
        shipments: [dummyShipment],
        warehouseReceipt: sanitizedWhItem,
        status: 'In Transit',
      });
    }

    // Collect all container aliases to resolve confirmed ETA from Container fleet
    const containerAliases = Array.from(new Set(rawShipments.map((s) => s.container).filter(Boolean)));
    const containerDocs: any[] = usePg
      ? containerAliases.length > 0
        ? await pgQuery<{ raw_doc: any }>(
            `SELECT raw_doc FROM containers WHERE REGEXP_REPLACE(UPPER(container), '[-_\\s]', '', 'g') = ANY($1::text[])`,
            [containerAliases.map((c) => String(c).toUpperCase().replace(/[-\s_]/g, ''))]
          ).then((r) => r.rows.map((x) => x.raw_doc))
        : []
      : await Container.find({
          $or: containerAliases.map((c) => ({
            container: new RegExp(`^${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[-\s]/g, '[-_\\s]?')}$`, 'i'),
          })),
        }).lean();

    const containerEtaMap = new Map<string, string>();
    containerDocs.forEach((c: any) => {
      const eta = (c.eta && c.eta !== 'N/A' && c.eta !== 'Pending' && c.eta !== '—') ? c.eta : c.destinationDate;
      if (eta && eta !== 'N/A' && eta !== 'Pending') {
        containerEtaMap.set(c.container.toLowerCase().trim(), eta);
      }
    });

    const isStaff = isAnyAuthenticated(req);

    // STRICT DATA MASKING & ENGLISH ONLY TRANSLATION: Omit containerNumber; Translate commodities to English ONLY
    const publicCargoDetails = await Promise.all(rawShipments.map(async (shipment) => {
      const cClean = (shipment.container || '').toLowerCase().trim();
      const directEta = containerEtaMap.get(cClean);
      const fallbackDoc = containerDocs.find((cd: any) =>
        cd.container.toLowerCase().replace(/[-\s]/g, '') === cClean.replace(/[-\s]/g, '')
      );
      const containerEta = directEta || (fallbackDoc?.eta && fallbackDoc.eta !== 'N/A' && fallbackDoc.eta !== 'Pending' ? fallbackDoc.eta : fallbackDoc?.destinationDate) || '';
      const rawCarrierEta = shipment.rawEta || fallbackDoc?.rawEta;

      const receiptDate = shipment.date || whItem?.date || shipment.createdAt || whItem?.createdAt;
      const fallbackContainer = await getContainerForReceiptDate(receiptDate);

      const resolvedEta = (shipment.eta && shipment.eta !== 'N/A' && shipment.eta !== 'Pending')
        ? shipment.eta
        : (containerEta || shipment.eta || null);

      const rawPortDate = rawCarrierEta || shipment.rawEta || fallbackDoc?.rawEta || '';
      const formattedPortDate =
        rawPortDate && rawPortDate !== 'N/A' && rawPortDate !== 'Pending' && rawPortDate !== '—'
          ? (formatGlobalDate(rawPortDate) || rawPortDate)
          : '';

      const rawActualEta =
        (fallbackDoc?.eta && fallbackDoc.eta !== 'N/A' && fallbackDoc.eta !== 'Pending' && fallbackDoc.eta !== '—')
          ? fallbackDoc.eta
          : (resolvedEta && resolvedEta !== 'N/A' && resolvedEta !== 'Pending' && resolvedEta !== '—')
          ? resolvedEta
          : (fallbackDoc?.destinationDate && fallbackDoc.destinationDate !== 'N/A' && fallbackDoc.destinationDate !== 'Pending' && fallbackDoc.destinationDate !== '—')
          ? fallbackDoc.destinationDate
          : (shipment.destinationDate && shipment.destinationDate !== 'N/A' && shipment.destinationDate !== 'Pending' && shipment.destinationDate !== '—')
          ? shipment.destinationDate
          : (rawPortDate && rawPortDate !== 'N/A' && rawPortDate !== 'Pending')
          ? rawPortDate
          : '';

      const publicDeliveryDate = rawActualEta && rawActualEta !== 'Pending' ? (formatGlobalDate(rawActualEta) || rawActualEta) : 'Pending';

      const rawEtaUpdated =
        fallbackDoc?.etaUpdatedAt ||
        shipment.etaUpdatedAt ||
        fallbackDoc?.lastApiSync ||
        shipment.lastApiSync ||
        (publicDeliveryDate !== 'Pending'
          ? fallbackDoc?.updatedAt || shipment.updatedAt || shipment.uploadedAt
          : null);
      const etaUpdatedAt = rawEtaUpdated ? new Date(rawEtaUpdated).toISOString() : null;

      const isItemDelivered = Boolean(
        shipment.isDelivered ||
        (shipment.status && shipment.status.toLowerCase().includes('deliver')) ||
        fallbackDoc?.isDelivered ||
        (fallbackDoc?.status && fallbackDoc?.status.toLowerCase() === 'delivered') ||
        (shipment.deliveryDate && shipment.deliveryDate.trim() !== '') ||
        (fallbackDoc?.deliveryDate && fallbackDoc?.deliveryDate.trim() !== '')
      );

      const rawDeliveryDate = shipment.deliveryDate || fallbackDoc?.deliveryDate || whItem?.deliveryDate || '';
      const formattedDeliveryDate = rawDeliveryDate ? (formatGlobalDate(rawDeliveryDate) || rawDeliveryDate) : '';

      const hasRealContainer = Boolean(
        shipment.container &&
        shipment.container !== 'Unassigned' &&
        shipment.container !== 'Pending Allocation' &&
        shipment.container !== '-' &&
        !shipment.container.toLowerCase().includes('pending')
      );
      const finalContainer = hasRealContainer ? shipment.container : '';
      const publicContainerCode = finalContainer ? maskContainerForPublic(finalContainer) : '';
      const isInternalReceiptCall = searchParams.get('internal') === '1' && isStaff;

      const computedItemStatus = computeContainerStatus({
        container: finalContainer,
        containerNumber: shipment.containerNumber || fallbackDoc?.containerNumber,
        isDelivered: isItemDelivered,
        deliveryDate: rawDeliveryDate,
        status: shipment.status || fallbackDoc?.status,
        destinationDate: shipment.destinationDate || fallbackDoc?.destinationDate,
        eta: rawActualEta,
        rawEta: rawPortDate,
        portDate: rawPortDate,
        shippedTo: shipment.shippedTo || fallbackDoc?.shippedTo,
        remarks: fallbackDoc?.remarks || shipment.containerRemarks,
      }).status;
      const carrierStageLabel =
        !isItemDelivered && fallbackDoc?.stageTrackingMeta?.carrierVerifiedSchedule?.statusLabel
          ? String(fallbackDoc.stageTrackingMeta.carrierVerifiedSchedule.statusLabel)
          : '';
      const publicSafeReceiptStatus = isItemDelivered
        ? 'Delivered'
        : carrierStageLabel || computedItemStatus || 'In Transit';

      return {
        id: shipment._id,
        receipt: shipment.receipt,
        party: shipment.party || whItem?.party || 'General Party',
        container: isInternalReceiptCall ? finalContainer : publicContainerCode,
        publicContainerCode,
        status: isInternalReceiptCall
          ? (isItemDelivered ? 'Delivered' : (shipment.status && shipment.status !== 'Planning' ? shipment.status : 'In Transit'))
          : publicSafeReceiptStatus,
        portDate: isInternalReceiptCall ? (formattedPortDate || null) : undefined,
        dateOfDelivery: isItemDelivered ? formattedDeliveryDate : publicDeliveryDate,
        expectedDeliveryDate: publicDeliveryDate,
        eta: publicDeliveryDate,
        deliveryDate: formattedDeliveryDate,
        isDelivered: isItemDelivered,
        daysToDeliver: shipment.daysToDeliver ?? fallbackDoc?.daysToDeliver ?? null,
        etaUpdatedAt: null,
        english: translateToEnglish(shipment.english || shipment.commodity || shipment.chinese),
        commodity: translateToEnglish(shipment.commodity || shipment.english || shipment.chinese),
        quantity: shipment.quantity || '0',
        cartons: shipment.quantity || '0',
        packets: shipment.quantity || '0',
        originalTotalQuantity: shipment.originalTotalQuantity || whItem?.quantity || shipment.quantity,
        isSplit: Boolean(shipment.isSplit),
        splitIndex: shipment.splitIndex || 1,
        weight: shipment.weight || 'N/A',
        volume: formatVolumeWithDecimals(shipment.volume),
        date: undefined,
        warehouse: shipment.warehouse || whItem?.warehouse || 'China Warehouse',
        warehouseEntry: undefined,
        packaging: shipment.packaging || 'N/A',
        mainMarka: shipment.mainMarka || '',
        subMarka: shipment.subMarka || '',
        items: whItem?.items || [],
      };
    }));

    const sanitizedWhItem = whItem ? { ...whItem } : null;
    if (sanitizedWhItem) {
      delete sanitizedWhItem.date;
      delete sanitizedWhItem.receiptDate;
      delete sanitizedWhItem.warehouseEntry;
      delete sanitizedWhItem.createdAt;
      delete sanitizedWhItem.uploadedAt;
      delete sanitizedWhItem.etaUpdatedAt;
      delete sanitizedWhItem.lastApiSync;
      if (Array.isArray(sanitizedWhItem.items)) {
        sanitizedWhItem.items = sanitizedWhItem.items.map((it: any) => {
          const cleanItem = { ...it };
          delete cleanItem.date;
          delete cleanItem.receiptDate;
          return cleanItem;
        });
      }
    }

    const payload = {
      success: true,
      count: publicCargoDetails.length,
      receipt: receiptQuery,
      // Provide both array `shipments` and primary `data` object for backwards compatibility
      data: publicCargoDetails[0],
      shipments: publicCargoDetails,
      warehouseReceipt: sanitizedWhItem,
    };

    return NextResponse.json(payload, {
      headers: { 'X-Cache': 'BYPASS', 'X-Cache-Priority': 'receipt-live' },
    });
  } catch (error: any) {
    return NextResponse.json(
      { error: error?.message || 'Failed to retrieve receipt details' },
      { status: 500 }
    );
  }
}
