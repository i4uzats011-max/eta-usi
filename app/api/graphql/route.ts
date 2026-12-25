import { NextRequest, NextResponse } from 'next/server';
import { buildSchema, graphql } from 'graphql';
import { connectToDatabase } from '@/lib/mongodb';
import Shipment from '@/models/Shipment';
import Container from '@/models/Container';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import { isAdminAuthenticated, isAnyAuthenticated, getAuthenticatedUser } from '@/lib/auth';
import { buildEtaAuditRemark, buildHumanEtaLockFields, hasActualEtaChange } from '@/lib/etaAuditAndLock';
import { fetchApiKeyStats, addFilingBufferDays } from '@/lib/jsoncargo';
import { translateToEnglish } from '@/lib/translate';
import { formatGlobalDate } from '@/lib/dateUtils';
import { calculateCommittedEta, getContainerForReceiptDate } from '@/lib/committedEtaHelper';
import { computeContainerStatus } from '@/lib/containerStatus';
import { decodeSundayKiteContainer, isKs29PublicAirBatchCode, maskContainerForPublic } from '@/lib/sundayKiteContainer';
import { canonicalWarehouseGroup, getWarehouseGroupRegexes } from '@/lib/warehouseStockReconciler';
import { fetchSingleReceiptFromChina } from '@/lib/chinaSyncEngine';
import crypto from 'crypto';
import { getCache, setCache, deleteCache, evaluateContainerEtaTTL, cachedAppFetch, bumpAppCacheVersion } from '@/lib/redis';

export const dynamic = 'force-dynamic';

// Define GraphQL Schema using Schema Definition Language (SDL)
const schema = buildSchema(`
  type Shipment {
    id: ID!
    receipt: String!
    party: String
    container: String!
    containerNumber: String
    shippingLine: String
    portDate: String
    eta: String
    dateOfDelivery: String
    deliveryDate: String
    isDelivered: Boolean
    daysToDeliver: Int
    status: String
    lastApiSync: String
    etaUpdatedAt: String
    warehouseEntry: String
    commodity: String
    chinese: String
    quantity: String
    weight: String
    volume: String
    english: String
    stockstatus: String
    warehouse: String
    packaging: String
    subMarka: String
    mainMarka: String
    date: String
    isSplit: Boolean
    splitIndex: Int
    originalTotalQuantity: String
    uploadedAt: String
  }

  type WarehouseReceipt {
    id: ID!
    receipt: String!
    party: String
    warehouse: String!
    warehouseEntry: String
    date: String
    quantity: Int!
    loadedQuantity: Int!
    remainingQuantity: Int!
    weight: String
    volume: String
    commodity: String
    chinese: String
    english: String
    packaging: String
    mainMarka: String
    subMarka: String
    status: String!
    stockstatus: String
    deliveryDate: String
    isDelivered: Boolean
    uploadedAt: String
  }

  type LoadingItem {
    id: ID!
    receipt: String!
    container: String!
    containerNumber: String
    shippingLine: String
    quantity: String!
    originalTotalQuantity: String
    isSplit: Boolean
    splitIndex: Int
    weight: String
    volume: String
    commodity: String
    english: String
    chinese: String
    warehouse: String
    date: String
    eta: String
    status: String
    deliveryDate: String
    isDelivered: Boolean
  }

  type LoadingPlan {
    id: ID!
    container: String!
    containerNumber: String
    shippingLine: String
    warehouse: String
    planStatus: String!
    isFinalized: Boolean!
    finalizedAt: String
    allottedActualAt: String
    eta: String
    destinationDate: String
    status: String
    totalQuantity: Int
    shipmentCount: Int
    items: [LoadingItem!]
  }

  type ContainerArrival {
    success: Boolean!
    container: String!
    containerNumber: String
    portDate: String
    eta: String
    dateOfDelivery: String
    deliveryDate: String
    isDelivered: Boolean
    daysToDeliver: Int
    etaUpdatedAt: String
    status: String
    shippedFrom: String
    shippedTo: String
    currentLocation: String
    startDate: String
    destinationDate: String
    vesselName: String
    voyageNumber: String
    formattedArrivalMessage: String
    daysRemaining: Int
    shipments: [Shipment!]
  }

  type ReceiptSearchResult {
    success: Boolean!
    count: Int!
    receipt: String!
    isSplit: Boolean
    requiresCartonVerification: Boolean
    message: String
    warehouseReceipt: WarehouseReceipt
    shipments: [Shipment!]!
  }

  type ApiKeyStats {
    plan: String
    requests_total: Int
    requests_made: Int
    requests_available: Int
    error: String
  }

  type MutationResult {
    success: Boolean!
    message: String!
    count: Int
  }

  type Query {
    trackByReceipt(receipt: String!, cartons: Int): ReceiptSearchResult!
    trackByContainer(container: String!): ContainerArrival!
    shipments(search: String): [Shipment!]!
    warehouseReceipts(warehouse: String, status: String, search: String): [WarehouseReceipt!]!
    warehouseReceipt(receipt: String!): WarehouseReceipt
    loadingPlans(status: String): [LoadingPlan!]!
    loadingPlan(container: String!): LoadingPlan
    apiKeyStats: ApiKeyStats!
  }

  type Mutation {
    createLoadingPlan(container: String!, warehouse: String, notes: String): MutationResult!
    splitAndLoadReceipt(receipt: String!, container: String!, quantityToLoad: Int!, weightToLoad: String, volumeToLoad: String, warehouse: String, receiptId: ID): MutationResult!
    allotActualContainer(container: String!, containerNumber: String!, shippingLine: String!, autoSync: Boolean): MutationResult!
    finalizeLoadingPlan(container: String!, containerNumber: String, shippingLine: String): MutationResult!
    updateContainerMapping(container: String!, containerNumber: String!, shippingLine: String!): MutationResult!
    updateManualEta(container: String!, manualEta: String!, status: String, applyFilingBuffer: Boolean): MutationResult!
  }
`);

// GraphQL Root Resolvers
function createRootResolver(req: NextRequest) {
  return {
    // 1. Receipt Search Query (Direct DB Read + Canonical Warehouse Aliases + Live China Fetch)
    trackByReceipt: async ({ receipt, cartons }: { receipt: string; cartons?: number }) => {
      const cleanQuery = receipt.trim();
      if (!cleanQuery) {
        throw new Error('Receipt parameter is required');
      }

      await connectToDatabase();
      const isInternalCall = isAnyAuthenticated(req) && new URL(req.url).searchParams.get('internal') === '1';

      // Check if duplicate receipt exists in multiple China warehouses
      const receiptExactRegex = new RegExp(`^${cleanQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
      let matchingWhItems: any[] = await WarehouseReceipt.find({
        receipt: receiptExactRegex,
      }).sort({ createdAt: -1 }).lean();

      const looksLikeContainerQuery =
        decodeSundayKiteContainer(cleanQuery).valid ||
        isKs29PublicAirBatchCode(cleanQuery) ||
        /^[A-Z]{4}\d{7}$/i.test(cleanQuery) ||
        /^(USI|USSI)[-_\s]?\d+/i.test(cleanQuery);

      if (matchingWhItems.length === 0 && !looksLikeContainerQuery) {
        const preShipCount = await Shipment.countDocuments({ receipt: receiptExactRegex });
        if (preShipCount === 0) {
          const chinaResult = await fetchSingleReceiptFromChina(cleanQuery, 'ALL').catch(() => null);
          if (chinaResult?.success) {
            matchingWhItems = await WarehouseReceipt.find({ receipt: receiptExactRegex }).sort({ createdAt: -1 }).lean();
          }
        }
      }

      const distinctWhGroups = Array.from(
        new Set(matchingWhItems.map((w) => canonicalWarehouseGroup(w.warehouse) || (w.warehouse || 'China Warehouse').trim()))
      );

      let whItem: any = null;
      let selectedWarehouse: string = '';

      if (distinctWhGroups.length > 1) {
        if (!cartons || cartons <= 0) {
          return {
            success: false,
            count: 0,
            receipt: cleanQuery,
            isSplit: false,
            requiresCartonVerification: true,
            message: `Receipt #${cleanQuery} was found in multiple China warehouses. Please enter the number of cartons (CTN) printed on your warehouse receipt to verify your cargo.`,
            warehouseReceipt: null,
            shipments: [],
          };
        }

        whItem = matchingWhItems.find((w) => Number(w.quantity) === Number(cartons));
        if (!whItem) {
          throw new Error(`Carton count (${cartons} CTN) does not match China warehouse receipt records for receipt #${cleanQuery}. Please check your receipt slip.`);
        }
        selectedWarehouse = whItem.warehouse;
      } else {
        whItem = matchingWhItems[0] || null;
        if (whItem) selectedWarehouse = whItem.warehouse;
      }

      // Query shipments using receiptId or canonical warehouse group aliases (RS-21 === GZ === Guangzhou, AS-14 === YW === Yiwu)
      let rawShipments: any[] = [];
      if (whItem) {
        const whAliases = getWarehouseGroupRegexes(selectedWarehouse || whItem.warehouse);
        rawShipments = await Shipment.find({
          $or: [
            { receiptId: whItem._id },
            ...(whAliases.length > 0
              ? [{ receipt: receiptExactRegex, warehouse: { $in: whAliases } }]
              : [{ receipt: receiptExactRegex }]),
          ],
        })
          .sort({ uploadedAt: -1 })
          .lean();
        if (rawShipments.length === 0) {
          rawShipments = await Shipment.find({ receipt: receiptExactRegex }).sort({ uploadedAt: -1 }).lean();
        }
      } else {
        rawShipments = await Shipment.find({ receipt: receiptExactRegex }).sort({ uploadedAt: -1 }).lean();
      }

      if ((!rawShipments || rawShipments.length === 0) && !whItem) {
        throw new Error(`No cargo record found for receipt number '${cleanQuery}'`);
      }

      const formattedWhReceipt = whItem
        ? {
            id: String(whItem._id),
            receipt: whItem.receipt,
            party: whItem.party || 'General Party',
            warehouse: whItem.warehouse,
            warehouseEntry: whItem.warehouseEntry || 'N/A',
            date: whItem.date || 'N/A',
            quantity: whItem.quantity || 0,
            loadedQuantity: whItem.loadedQuantity || 0,
            remainingQuantity:
              whItem.remainingQuantity !== undefined
                ? whItem.remainingQuantity
                : whItem.quantity - (whItem.loadedQuantity || 0),
            weight: whItem.weight || 'N/A',
            volume: whItem.volume || 'N/A',
            commodity: translateToEnglish(whItem.commodity || whItem.chinese || whItem.english),
            chinese: translateToEnglish(whItem.chinese || whItem.commodity || whItem.english),
            english: translateToEnglish(whItem.english || whItem.commodity || whItem.chinese),
            packaging: whItem.packaging || 'N/A',
            mainMarka: whItem.mainMarka || '',
            subMarka: whItem.subMarka || '',
            status: whItem.status || 'Received',
            stockstatus: whItem.stockstatus || 'In Stock',
            deliveryDate: whItem.deliveryDate ? (formatGlobalDate(whItem.deliveryDate) || whItem.deliveryDate) : '',
            isDelivered: Boolean(whItem.isDelivered || (whItem.status && whItem.status.toLowerCase().includes('deliver'))),
            uploadedAt: whItem.uploadedAt ? new Date(whItem.uploadedAt).toISOString() : null,
          }
        : null;

      // If goods are received in China warehouse but not yet allocated into any container
      if (!rawShipments || rawShipments.length === 0) {
        if (whItem && formattedWhReceipt) {
          const whDate = whItem.date || whItem.createdAt;
          const fallbackEta = null;
          const fallbackFormattedEta = '-';

          const dummyShipment = {
            id: String(whItem._id),
            receipt: cleanQuery,
            party: whItem.party || 'General Party',
            container: '', // User rule: if container not in db, do not show container no
            containerNumber: '',
            shippingLine: 'Default',
            status: formattedWhReceipt.isDelivered ? 'Delivered' : 'In Transit',
            portDate: null,
            dateOfDelivery: formattedWhReceipt.isDelivered ? (formattedWhReceipt.deliveryDate || fallbackFormattedEta) : fallbackFormattedEta,
            expectedDeliveryDate: fallbackFormattedEta,
            eta: fallbackFormattedEta,
            deliveryDate: formattedWhReceipt.deliveryDate || '',
            isDelivered: formattedWhReceipt.isDelivered,
            daysToDeliver: null,
            etaUpdatedAt: null,
            english: translateToEnglish(whItem.english || whItem.commodity || whItem.chinese),
            commodity: translateToEnglish(whItem.commodity || whItem.english || whItem.chinese),
            chinese: whItem.chinese || '',
            quantity: String(whItem.quantity || '0'),
            cartons: String(whItem.quantity || '0'),
            packets: String(whItem.quantity || '0'),
            originalTotalQuantity: whItem.quantity,
            isSplit: false,
            splitIndex: 1,
            weight: whItem.weight || 'N/A',
            volume: whItem.volume || 'N/A',
            date: undefined,
            warehouse: whItem.warehouse || 'China Warehouse',
            warehouseEntry: undefined,
            packaging: whItem.packaging || 'N/A',
            mainMarka: whItem.mainMarka || '',
            subMarka: whItem.subMarka || '',
            items: whItem.items || [],
          };

          return {
            success: true,
            count: 1,
            receipt: cleanQuery,
            isSplit: false,
            requiresCartonVerification: false,
            message: '',
            warehouseReceipt: formattedWhReceipt,
            shipments: [dummyShipment],
          };
        }

        return {
          success: true,
          count: 0,
          receipt: cleanQuery,
          isSplit: false,
          requiresCartonVerification: false,
          message: '',
          warehouseReceipt: formattedWhReceipt,
          shipments: [],
        };
      }

      // Collect all container aliases to resolve confirmed ETA from Container fleet
      const containerAliases = Array.from(new Set(rawShipments.map((s) => s.container).filter(Boolean)));
      const containerDocs: any[] = await Container.find({
        $or: containerAliases.map((c) => ({
          container: new RegExp(`^${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[-\s]/g, '[-_\\s]?')}$`, 'i'),
        })),
      }).lean();

      const containerEtaMap = new Map<string, string>();
      containerDocs.forEach((c: any) => {
        const eta = c.eta && c.eta !== 'N/A' && c.eta !== 'Pending' && c.eta !== '—' ? c.eta : c.destinationDate;
        if (eta && eta !== 'N/A' && eta !== 'Pending') {
          containerEtaMap.set(c.container.toLowerCase().trim(), eta);
        }
      });

      // Strict Data Masking: Omit containerNumber; Translate Chinese Commodity to English ONLY
      const publicCargo = rawShipments.map((s) => {
        const cClean = (s.container || '').toLowerCase().trim();
        const directEta = containerEtaMap.get(cClean);
        const fallbackDoc = containerDocs.find(
          (cd: any) => cd.container.toLowerCase().replace(/[-\s]/g, '') === cClean.replace(/[-\s]/g, '')
        );
        const containerEta = directEta || (fallbackDoc?.eta && fallbackDoc.eta !== 'N/A' && fallbackDoc.eta !== 'Pending' ? fallbackDoc.eta : fallbackDoc?.destinationDate) || '';

        const resolvedEta =
          s.eta && s.eta !== 'N/A' && s.eta !== 'Pending'
            ? s.eta
            : containerEta || s.eta || 'Pending';

        // Async backfill if shipment was missing ETA
        if ((!s.eta || s.eta === 'N/A' || s.eta === 'Pending') && resolvedEta && resolvedEta !== 'Pending') {
          // No DB update - committed ETA only
        }

        // Format CBM preserving decimals
        let formattedVolume = s.volume || 'N/A';
        if (formattedVolume !== 'N/A') {
          const cleanVol = String(formattedVolume).replace(/cbm|m3/gi, '').trim();
          const n = parseFloat(cleanVol);
          if (!isNaN(n)) {
            formattedVolume = cleanVol.includes('.') ? cleanVol : n.toFixed(2);
          }
        }

        // Two arrival dates: Port Date (vessel arrival at port) and ETA Date (destination ETA).
        // DO NOT add three days or any buffer: show the actual ETA date directly.
        const rawCarrierEta = s.rawEta || fallbackDoc?.rawEta;
        const rawPortDate = rawCarrierEta || s.rawEta || fallbackDoc?.rawEta || '';
        const formattedPortDate =
          rawPortDate && rawPortDate !== 'N/A' && rawPortDate !== 'Pending' && rawPortDate !== '—'
            ? (formatGlobalDate(rawPortDate) || rawPortDate)
            : null;

        const rawActualEta =
          (fallbackDoc?.eta && fallbackDoc.eta !== 'N/A' && fallbackDoc.eta !== 'Pending')
            ? fallbackDoc.eta
            : (resolvedEta && resolvedEta !== 'N/A' && resolvedEta !== 'Pending')
            ? resolvedEta
            : (fallbackDoc?.destinationDate && fallbackDoc.destinationDate !== 'N/A' && fallbackDoc.destinationDate !== 'Pending')
            ? fallbackDoc.destinationDate
            : (s.destinationDate && s.destinationDate !== 'N/A' && s.destinationDate !== 'Pending')
            ? s.destinationDate
            : (rawPortDate && rawPortDate !== 'N/A' && rawPortDate !== 'Pending')
            ? rawPortDate
            : 'Pending';

        const publicDeliveryDate = rawActualEta !== 'Pending' ? (formatGlobalDate(rawActualEta) || rawActualEta) : 'Pending';

        const isItemDelivered = Boolean(
          s.isDelivered ||
          (s.status && s.status.toLowerCase().includes('deliver')) ||
          fallbackDoc?.isDelivered ||
          (fallbackDoc?.status && fallbackDoc?.status.toLowerCase() === 'delivered') ||
          (s.deliveryDate && s.deliveryDate.trim() !== '') ||
          (fallbackDoc?.deliveryDate && fallbackDoc?.deliveryDate.trim() !== '')
        );

        const rawDeliveryDate = s.deliveryDate || fallbackDoc?.deliveryDate || whItem?.deliveryDate || '';
        const formattedDeliveryDate = rawDeliveryDate ? (formatGlobalDate(rawDeliveryDate) || rawDeliveryDate) : '';
        const publicDateOfDelivery = isItemDelivered ? (formattedDeliveryDate || publicDeliveryDate) : publicDeliveryDate;

        const rawEtaUpdated =
          fallbackDoc?.etaUpdatedAt ||
          s.etaUpdatedAt ||
          fallbackDoc?.lastApiSync ||
          s.lastApiSync ||
          (publicDeliveryDate !== 'Pending'
            ? fallbackDoc?.updatedAt || s.updatedAt || s.uploadedAt
            : null);

        const rawCarrierStatus = !isItemDelivered && fallbackDoc?.stageTrackingMeta?.carrierVerifiedSchedule?.statusLabel
          ? String(fallbackDoc.stageTrackingMeta.carrierVerifiedSchedule.statusLabel)
          : '';
        const computedItemStatus = computeContainerStatus({
          container: s.container,
          containerNumber: s.containerNumber || fallbackDoc?.containerNumber,
          isDelivered: isItemDelivered,
          deliveryDate: rawDeliveryDate,
          status: s.status || fallbackDoc?.status,
          destinationDate: s.destinationDate || fallbackDoc?.destinationDate,
          eta: rawActualEta,
          rawEta: rawPortDate,
          portDate: rawPortDate,
          shippedTo: s.shippedTo || fallbackDoc?.shippedTo,
          remarks: fallbackDoc?.remarks || s.containerRemarks,
        }).status;
        const publicContainer = isInternalCall ? s.container : maskContainerForPublic(s.container);

        return {
          id: String(s._id),
          receipt: s.receipt,
          party: s.party || whItem?.party || 'General Party',
          container: publicContainer,
          containerNumber: null, // Strictly masked
          shippingLine: null,
          portDate: formattedPortDate,
          eta: publicDeliveryDate,
          dateOfDelivery: publicDateOfDelivery,
          deliveryDate: formattedDeliveryDate,
          isDelivered: isItemDelivered,
          daysToDeliver: s.daysToDeliver ?? fallbackDoc?.daysToDeliver ?? null,
          status: isItemDelivered ? 'Delivered' : (rawCarrierStatus || computedItemStatus || 'In Transit'),
          lastApiSync: null,
          etaUpdatedAt: null,
          warehouseEntry: null,
          commodity: translateToEnglish(s.commodity || s.chinese || s.english),
          chinese: translateToEnglish(s.chinese || s.commodity || s.english), // Enforce English translation ONLY
          english: translateToEnglish(s.english || s.commodity || s.chinese),
          quantity: s.quantity || '0',
          weight: s.weight || 'N/A',
          volume: formattedVolume,
          stockstatus: s.stockstatus || 'N/A',
          warehouse: s.warehouse || 'N/A',
          packaging: s.packaging || 'N/A',
          subMarka: s.subMarka || '',
          mainMarka: s.mainMarka || '',
          date: null,
          isSplit: Boolean(s.isSplit || rawShipments.length > 1),
          splitIndex: s.splitIndex || 1,
          originalTotalQuantity: s.originalTotalQuantity || s.quantity || '0',
          uploadedAt: s.uploadedAt ? new Date(s.uploadedAt).toISOString() : null,
        };
      });

      return {
        success: true,
        count: publicCargo.length,
        receipt: cleanQuery,
        isSplit: publicCargo.length > 1 || rawShipments.some((s) => s.isSplit),
        warehouseReceipt: formattedWhReceipt,
        shipments: publicCargo,
      };
    },

    // 2. Container Search Query (Supports 6-letter SUNDAYKITE code + Carrier ISO container + B/L + real status)
    trackByContainer: async ({ container }: { container: string }) => {
      const cleanQuery = container.trim();
      if (!cleanQuery) {
        throw new Error('Container parameter is required');
      }

      const isInternalCall = isAnyAuthenticated(req) && new URL(req.url).searchParams.get('internal') === '1';
      const skDecoded = decodeSundayKiteContainer(cleanQuery);
      const isIsoCarrierNumber = /^[A-Z]{4}\d{7}$/i.test(cleanQuery.replace(/\s+/g, ''));
      const isKs29AirLot = isKs29PublicAirBatchCode(cleanQuery);
      if (!isInternalCall && !skDecoded.valid && !isIsoCarrierNumber && !isKs29AirLot) {
        throw new Error('Public container search accepts your 6-letter Public Container Code, KS-29 Air code, or 11-character Carrier Container No.');
      }

      await connectToDatabase();

      const orConditions: any[] = [];
      if (skDecoded.valid && skDecoded.matchRegex) {
        orConditions.push({ container: { $regex: skDecoded.matchRegex } });
      } else {
        const cleanEscaped = cleanQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const normalizedRegex = new RegExp(`^${cleanEscaped.replace(/[-\s]/g, '[-_\\s]?')}$`, 'i');
        const alphaNumericMatch = cleanQuery.match(/^([a-zA-Z]+)[-_\s]*0*(\d+)$/i);
        orConditions.push({ container: cleanQuery }, { container: normalizedRegex });
        if (alphaNumericMatch) {
          orConditions.push({ container: new RegExp(`^${alphaNumericMatch[1]}[-_\\s]*0*${alphaNumericMatch[2]}$`, 'i') });
        }
        orConditions.push({ containerNumber: new RegExp(`^${cleanEscaped}$`, 'i') });
        orConditions.push({ blNumber: new RegExp(`^${cleanEscaped}$`, 'i') });
      }

      // 1. Check Container fleet model first
      const foundContainer: any = await Container.findOne({ $or: orConditions }).lean();

      let containerAlias = '';
      let target: any = null;

      if (foundContainer) {
        containerAlias = foundContainer.container;
        target = foundContainer;
      } else {
        // 2. Fallback to Shipment records
        const rawContainerShipments: any[] = await Shipment.find({ $or: orConditions }).sort({ uploadedAt: -1 }).lean();
        if (rawContainerShipments && rawContainerShipments.length > 0) {
          containerAlias = rawContainerShipments[0].container;
          target = rawContainerShipments[0];
        }
      }

      if (!containerAlias || !target) {
        throw new Error(`No container found matching '${cleanQuery}'. Please check the container number and try again.`);
      }

      // Two arrival dates: Port Date (vessel arrival at port) and ETA Date (destination ETA).
      const actualCarrierEta = target.rawEta;
      const rawPortDate = actualCarrierEta || '';
      const formattedPortDate =
        rawPortDate && rawPortDate !== 'N/A' && rawPortDate !== 'Pending' && rawPortDate !== '—'
          ? (formatGlobalDate(rawPortDate) || rawPortDate)
          : null;

      const rawActualEta =
        target.eta && target.eta !== 'N/A' && target.eta !== 'Pending'
          ? target.eta
          : target.destinationDate && target.destinationDate !== 'N/A' && target.destinationDate !== 'Pending'
          ? target.destinationDate
          : rawPortDate && rawPortDate !== 'N/A' && rawPortDate !== 'Pending'
          ? rawPortDate
          : 'Pending';

      const calculatedDeliveryDate = rawActualEta !== 'Pending' ? (formatGlobalDate(rawActualEta) || rawActualEta) : 'Pending';

      let isDelivered = Boolean(
        target.isDelivered ||
        (target.status && target.status.toLowerCase().includes('deliver')) ||
        (target.deliveryDate && target.deliveryDate.trim() !== '')
      );
      let rawDeliveryDate = target.deliveryDate || '';

      if (!rawDeliveryDate && foundContainer) {
        const deliveredShipment = await Shipment.findOne({
          container: foundContainer.container,
          $or: [{ isDelivered: true }, { deliveryDate: { $exists: true, $nin: ['', null, 'N/A'] } }]
        }).lean();
        if (deliveredShipment) {
          isDelivered = true;
          rawDeliveryDate = (deliveredShipment as any).deliveryDate || '';
        }
      } else if (!rawDeliveryDate && target) {
        const contDoc: any = await Container.findOne({ container: target.container }).lean();
        if (contDoc?.deliveryDate || contDoc?.isDelivered) {
          isDelivered = true;
          rawDeliveryDate = contDoc.deliveryDate || '';
        }
      }

      const formattedDeliveryDate = rawDeliveryDate ? (formatGlobalDate(rawDeliveryDate) || rawDeliveryDate) : '';
      const computedStatus = computeContainerStatus({
        container: containerAlias,
        containerNumber: target.containerNumber,
        isDelivered,
        deliveryDate: rawDeliveryDate,
        status: target.status,
        destinationDate: target.destinationDate,
        eta: rawActualEta,
        rawEta: target.rawEta || target.portDate,
        portDate: target.portDate || target.rawEta,
        shippedTo: target.shippedTo,
        remarks: target.remarks || target.containerRemarks,
      }).status;
      const carrierVerifiedMeta = !isDelivered ? target.stageTrackingMeta?.carrierVerifiedSchedule : null;
      const displayStatus = isDelivered
        ? 'Delivered'
        : carrierVerifiedMeta?.statusLabel || computedStatus || 'In Transit';
      const publicCode = maskContainerForPublic(containerAlias);

      return {
        success: true,
        container: isInternalCall ? containerAlias : publicCode,
        containerNumber: isInternalCall ? (target.containerNumber || '') : '',
        portDate: isInternalCall ? formattedPortDate : null,
        eta: calculatedDeliveryDate,
        dateOfDelivery: isDelivered ? (formattedDeliveryDate || calculatedDeliveryDate) : calculatedDeliveryDate,
        deliveryDate: formattedDeliveryDate,
        isDelivered,
        daysToDeliver: target.daysToDeliver ?? null,
        etaUpdatedAt: null,
        status: displayStatus,
        shippedFrom: target.shippedFrom || carrierVerifiedMeta?.fromPort || null,
        shippedTo: target.shippedTo || carrierVerifiedMeta?.toRoute || null,
        currentLocation: carrierVerifiedMeta?.location || target.liveLocation || null,
        startDate: null,
        destinationDate: calculatedDeliveryDate,
        vesselName: target.vesselName || carrierVerifiedMeta?.vesselName || null,
        voyageNumber: null,
        formattedArrivalMessage: '',
        daysRemaining: null,
        shipments: [],
      };
    },

    // 3. Admin Search-First Shipments Query
    shipments: async ({ search }: { search?: string }) => {
      if (!isAdminAuthenticated(req)) {
        throw new Error('Unauthorized');
      }

      const cleanSearch = search?.trim();
      if (!cleanSearch) {
        return [];
      }

      await connectToDatabase();
      const regex = new RegExp(cleanSearch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');

      const results = await Shipment.find({
        $or: [
          { receipt: regex },
          { container: regex },
          { containerNumber: regex },
          { warehouseEntry: regex },
        ],
      }).sort({ uploadedAt: -1 }).limit(200).lean();

      return results.map((s: any) => ({
        id: String(s._id),
        receipt: s.receipt,
        container: s.container,
        containerNumber: s.containerNumber,
        shippingLine: s.shippingLine,
        eta: s.eta,
        status: s.status,
        lastApiSync: s.lastApiSync ? new Date(s.lastApiSync).toISOString() : null,
        etaUpdatedAt: (s.etaUpdatedAt || s.lastApiSync) ? new Date(s.etaUpdatedAt || s.lastApiSync).toISOString() : null,
        warehouseEntry: s.warehouseEntry,
        commodity: s.commodity,
        quantity: s.quantity,
        weight: s.weight,
        volume: s.volume,
        english: s.english,
        stockstatus: s.stockstatus,
        warehouse: s.warehouse,
        packaging: s.packaging,
        subMarka: s.subMarka,
        mainMarka: s.mainMarka,
        date: s.date,
        uploadedAt: s.uploadedAt ? new Date(s.uploadedAt).toISOString() : null,
      }));
    },

    // 4. API Key Usage Stats Query
    apiKeyStats: async () => {
      if (!isAdminAuthenticated(req)) {
        throw new Error('Unauthorized');
      }
      return await fetchApiKeyStats();
    },

    // 4a. Warehouse Inward Receipts Query
    warehouseReceipts: async ({
      warehouse,
      status,
      search,
    }: {
      warehouse?: string;
      status?: string;
      search?: string;
    }) => {
      await connectToDatabase();
      const query: any = {};
      if (warehouse && warehouse !== 'ALL') {
        query.warehouse = new RegExp(`^${warehouse.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
      }
      if (status && status !== 'all') {
        query.status = status;
      }
      if (search) {
        const regex = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
        query.$or = [{ receipt: regex }, { commodity: regex }, { warehouse: regex }, { mainMarka: regex }];
      }
      const list: any[] = await WarehouseReceipt.find(query).sort({ uploadedAt: -1 }).limit(500).lean();
      return list.map((w: any) => ({
        id: String(w._id),
        receipt: w.receipt,
        warehouse: w.warehouse,
        warehouseEntry: w.warehouseEntry || 'N/A',
        date: w.date || 'N/A',
        quantity: w.quantity || 0,
        loadedQuantity: w.loadedQuantity || 0,
        remainingQuantity:
          w.remainingQuantity !== undefined ? w.remainingQuantity : (w.quantity || 0) - (w.loadedQuantity || 0),
        weight: w.weight || 'N/A',
        volume: w.volume || 'N/A',
        commodity: w.commodity || 'N/A',
        chinese: w.chinese || w.commodity || '',
        english: w.english || w.commodity || '',
        packaging: w.packaging || 'N/A',
        mainMarka: w.mainMarka || '',
        subMarka: w.subMarka || '',
        status: w.status || 'Received',
        stockstatus: w.stockstatus || 'In Stock',
        uploadedAt: w.uploadedAt ? new Date(w.uploadedAt).toISOString() : null,
      }));
    },

    // 4b. Single Warehouse Receipt Query
    warehouseReceipt: async ({ receipt }: { receipt: string }) => {
      await connectToDatabase();
      const w: any = await WarehouseReceipt.findOne({
        receipt: new RegExp(`^${receipt.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
      }).lean();
      if (!w) return null;
      return {
        id: String(w._id),
        receipt: w.receipt,
        warehouse: w.warehouse,
        warehouseEntry: w.warehouseEntry || 'N/A',
        date: w.date || 'N/A',
        quantity: w.quantity || 0,
        loadedQuantity: w.loadedQuantity || 0,
        remainingQuantity:
          w.remainingQuantity !== undefined ? w.remainingQuantity : (w.quantity || 0) - (w.loadedQuantity || 0),
        weight: w.weight || 'N/A',
        volume: w.volume || 'N/A',
        commodity: w.commodity || 'N/A',
        chinese: w.chinese || w.commodity || '',
        english: w.english || w.commodity || '',
        packaging: w.packaging || 'N/A',
        mainMarka: w.mainMarka || '',
        subMarka: w.subMarka || '',
        status: w.status || 'Received',
        stockstatus: w.stockstatus || 'In Stock',
        uploadedAt: w.uploadedAt ? new Date(w.uploadedAt).toISOString() : null,
      };
    },

    // 4c. Loading Plans Query
    loadingPlans: async ({ status }: { status?: string }) => {
      await connectToDatabase();
      const query: any = {};
      if (status) query.planStatus = status;

      const containers: any[] = await Container.find(query).sort({ updatedAt: -1 }).lean();
      const cAliases = containers.map((c) => c.container);
      const shipments: any[] = await Shipment.find({ container: { $in: cAliases } })
        .sort({ createdAt: -1 })
        .lean();

      const map = new Map<string, any[]>();
      shipments.forEach((s) => {
        const key = (s.container || '').toUpperCase().trim();
        if (!map.has(key)) map.set(key, []);
        map.get(key)!.push(s);
      });

      return containers.map((c) => {
        const key = (c.container || '').toUpperCase().trim();
        const items = map.get(key) || [];
        let totalQ = 0;
        items.forEach((i) => {
          const q = parseInt(String(i.quantity || 0), 10);
          if (!isNaN(q)) totalQ += q;
        });

        return {
          id: String(c._id),
          container: c.container,
          containerNumber: c.containerNumber || '',
          shippingLine: c.shippingLine || 'MSC',
          warehouse: c.warehouse || 'China Warehouse',
          planStatus: c.planStatus || (c.containerNumber ? 'Finalized' : 'Planning'),
          isFinalized: Boolean(c.isFinalized || (c.containerNumber && c.containerNumber.trim().length > 0)),
          finalizedAt: c.finalizedAt ? new Date(c.finalizedAt).toISOString() : null,
          allottedActualAt: c.allottedActualAt ? new Date(c.allottedActualAt).toISOString() : null,
          eta: (c.eta && c.eta !== 'N/A' && c.eta !== 'Pending') ? c.eta : (c.destinationDate || 'Pending'),
          destinationDate: c.destinationDate || c.eta || 'N/A',
          status: c.status || 'Pending',
          totalQuantity: totalQ || c.totalQuantity || 0,
          shipmentCount: items.length,
          items: items.map((i: any) => ({
            id: String(i._id),
            receipt: i.receipt,
            container: i.container,
            containerNumber: i.containerNumber,
            shippingLine: i.shippingLine,
            quantity: String(i.quantity || 0),
            originalTotalQuantity: i.originalTotalQuantity ? String(i.originalTotalQuantity) : String(i.quantity || 0),
            isSplit: Boolean(i.isSplit),
            splitIndex: i.splitIndex || 1,
            weight: i.weight,
            volume: i.volume,
            commodity: i.commodity,
            english: i.english,
            chinese: i.chinese,
            warehouse: i.warehouse,
            date: i.date,
            eta: i.eta,
            status: i.status,
          })),
        };
      });
    },

    // 4d. Single Loading Plan Query
    loadingPlan: async ({ container }: { container: string }) => {
      await connectToDatabase();
      const cleanAlias = container.trim();
      const c: any = await Container.findOne({
        container: new RegExp(`^${cleanAlias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
      }).lean();
      if (!c) return null;

      const items: any[] = await Shipment.find({
        container: new RegExp(`^${cleanAlias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
      })
        .sort({ createdAt: -1 })
        .lean();

      let totalQ = 0;
      items.forEach((i) => {
        const q = parseInt(String(i.quantity || 0), 10);
        if (!isNaN(q)) totalQ += q;
      });

      return {
        id: String(c._id),
        container: c.container,
        containerNumber: c.containerNumber || '',
        shippingLine: c.shippingLine || 'MSC',
        warehouse: c.warehouse || 'China Warehouse',
        planStatus: c.planStatus || (c.containerNumber ? 'Finalized' : 'Planning'),
        isFinalized: Boolean(c.isFinalized || (c.containerNumber && c.containerNumber.trim().length > 0)),
        finalizedAt: c.finalizedAt ? new Date(c.finalizedAt).toISOString() : null,
        allottedActualAt: c.allottedActualAt ? new Date(c.allottedActualAt).toISOString() : null,
        eta: (c.eta && c.eta !== 'N/A' && c.eta !== 'Pending') ? c.eta : (c.destinationDate || 'Pending'),
        destinationDate: c.destinationDate || c.eta || 'N/A',
        status: c.status || 'Pending',
        totalQuantity: totalQ || c.totalQuantity || 0,
        shipmentCount: items.length,
        items: items.map((i: any) => ({
          id: String(i._id),
          receipt: i.receipt,
          container: i.container,
          containerNumber: i.containerNumber,
          shippingLine: i.shippingLine,
          quantity: String(i.quantity || 0),
          originalTotalQuantity: i.originalTotalQuantity ? String(i.originalTotalQuantity) : String(i.quantity || 0),
          isSplit: Boolean(i.isSplit),
          splitIndex: i.splitIndex || 1,
          weight: i.weight,
          volume: i.volume,
          commodity: i.commodity,
          english: i.english,
          chinese: i.chinese,
          warehouse: i.warehouse,
          date: i.date,
          eta: i.eta,
          status: i.status,
        })),
      };
    },

    // 5. Admin 3-Column Container Mapping & Auto Sync Mutation
    updateContainerMapping: async ({
      container,
      containerNumber,
      shippingLine,
    }: {
      container: string;
      containerNumber: string;
      shippingLine: string;
    }) => {
      if (!isAdminAuthenticated(req)) {
        throw new Error('Unauthorized');
      }

      return {
        success: false,
        message: 'API tracking has been permanently stopped for all containers.',
        count: 0,
      };
    },

    // 6. Admin Manual ETA Date Setter Mutation
    updateManualEta: async ({
      container,
      manualEta,
      status,
      applyFilingBuffer,
    }: {
      container: string;
      manualEta: string;
      status?: string;
      applyFilingBuffer?: boolean;
    }) => {
      if (!isAdminAuthenticated(req)) {
        throw new Error('Unauthorized');
      }

      const cleanQuery = container.trim();
      const cleanEta = manualEta.trim();

      if (!cleanQuery || !cleanEta) {
        throw new Error('Container and manual ETA date are required');
      }

      await connectToDatabase();
      const escapedInput = cleanQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const fuzzyPattern = escapedInput.replace(/[-_\s]+/g, '[-_\\s]*');
      const regex = new RegExp(`^${fuzzyPattern}$`, 'i');

      let finalEta = cleanEta;
      if (applyFilingBuffer) {
        finalEta = addFilingBufferDays(cleanEta, 7);
      }

      const finalStatus = (status || 'Manually Set').trim();
      const now = new Date();
      const authUser = getAuthenticatedUser(req);
      const modifiedBy = authUser?.username || 'admin';
      const modifiedByRole = authUser?.role || 'admin';

      const existingContainer: any = await Container.findOne({ $or: [{ container: regex }, { containerNumber: regex }] }).lean();
      const oldEta = existingContainer?.eta || existingContainer?.destinationDate || '';
      const humanLockFields = buildHumanEtaLockFields({
        username: modifiedBy,
        role: modifiedByRole,
        source: 'GraphQL API (updateManualEta)',
        now,
      });
      const etaAuditRemark = hasActualEtaChange(oldEta, finalEta)
        ? buildEtaAuditRemark({
            prevEta: oldEta || 'Pending',
            newEta: finalEta,
            changedBy: modifiedBy,
            changedByRole: modifiedByRole,
            through: 'GraphQL API (updateManualEta)',
            at: now,
          })
        : null;

      const sharedSet: Record<string, any> = {
        eta: finalEta,
        destinationDate: finalEta,
        status: finalStatus,
        lastApiSync: now,
        etaUpdatedAt: now,
        lastModifiedBy: modifiedBy,
        lastModifiedByRole: modifiedByRole,
        ...(etaAuditRemark ? { previousEta: oldEta || 'Pending' } : {}),
        ...humanLockFields,
      };

      const updateResult = await Shipment.updateMany(
        { $or: [{ container: regex }, { containerNumber: regex }] },
        etaAuditRemark
          ? { $set: sharedSet, $push: { containerRemarks: etaAuditRemark } }
          : { $set: sharedSet }
      );

      // Also persist to Container collection
      await Container.findOneAndUpdate(
        { $or: [{ container: regex }, { containerNumber: regex }] },
        etaAuditRemark
          ? { $set: sharedSet, $push: { remarks: etaAuditRemark } }
          : { $set: sharedSet }
      );

      return {
        success: true,
        message: `Set manual ETA to '${finalEta}' for ${updateResult.modifiedCount} receipt(s) under container '${cleanQuery}'`,
        count: updateResult.modifiedCount,
      };
    },

    // 7. Create Loading Plan (Internal Container) Mutation
    createLoadingPlan: async ({
      container,
      warehouse,
      notes,
    }: {
      container: string;
      warehouse?: string;
      notes?: string;
    }) => {
      if (!isAdminAuthenticated(req)) {
        throw new Error('Unauthorized');
      }

      const cleanAlias = container.trim().toUpperCase();
      if (!cleanAlias) {
        throw new Error('Container alias is required');
      }

      await connectToDatabase();
      const existing = await Container.findOne({
        container: new RegExp(`^${cleanAlias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
      });

      if (existing) {
        throw new Error(`Loading plan / container '${cleanAlias}' already exists`);
      }

      const cleanWh = (warehouse || 'China Warehouse').trim();
      await Container.create({
        container: cleanAlias,
        planNumber: cleanAlias,
        containerNumber: '',
        shippingLine: 'MSC',
        warehouse: cleanWh,
        planStatus: 'Planning',
        isFinalized: false,
        shippedFrom: `${cleanWh}, China`,
        shippedTo: 'Nhava Sheva / Mundra, India',
        status: 'Planning',
        eta: 'Pending',
        destinationDate: 'N/A',
        totalQuantity: 0,
        shipmentCount: 0,
      });

      return {
        success: true,
        message: `Loading plan '${cleanAlias}' created successfully for ${cleanWh}`,
        count: 1,
      };
    },

    // 8. Split & Load Cargo Mutation
    splitAndLoadReceipt: async ({
      receipt,
      container,
      quantityToLoad,
      weightToLoad,
      volumeToLoad,
      warehouse,
      receiptId,
    }: {
      receipt: string;
      container: string;
      quantityToLoad: number;
      weightToLoad?: string;
      volumeToLoad?: string;
      warehouse?: string;
      receiptId?: string;
    }) => {
      if (!isAdminAuthenticated(req)) {
        throw new Error('Unauthorized');
      }

      const cleanReceipt = receipt.trim();
      const cleanContainer = container.trim();
      const qty = parseInt(String(quantityToLoad), 10);

      if (!cleanReceipt || !cleanContainer) {
        throw new Error('Receipt and Container alias are required');
      }
      if (isNaN(qty) || qty <= 0) {
        throw new Error('Quantity to load must be greater than 0');
      }

      await connectToDatabase();

      const targetContainer = await Container.findOne({
        container: new RegExp(`^${cleanContainer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
      });
      if (!targetContainer) {
        throw new Error(`Container '${cleanContainer}' not found`);
      }

      let whReceipt: any = null;
      if (receiptId) {
        whReceipt = await WarehouseReceipt.findById(receiptId);
      }
      if (!whReceipt) {
        const whQuery: any = {
          receipt: new RegExp(`^${cleanReceipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
        };
        const targetWh = warehouse || targetContainer.warehouse;
        if (targetWh && targetWh !== 'ALL' && targetWh !== 'China Warehouse') {
          whQuery.warehouse = new RegExp(`^${targetWh.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
        }
        whReceipt = await WarehouseReceipt.findOne(whQuery);
      }

      if (!whReceipt) {
        throw new Error(
          `Receipt '${cleanReceipt}' has not been received in China warehouse stock yet. Goods must be received first.`
        );
      }

      if (
        whReceipt.warehouse &&
        targetContainer.warehouse &&
        targetContainer.warehouse !== 'ALL' &&
        targetContainer.warehouse !== 'China Warehouse' &&
        whReceipt.warehouse.trim().toLowerCase() !== targetContainer.warehouse.trim().toLowerCase()
      ) {
        throw new Error(
          `Warehouse Mismatch: Goods were received at warehouse '${whReceipt.warehouse}' but container plan '${targetContainer.container}' is assigned to '${targetContainer.warehouse}'. Goods must be loaded from the same warehouse.`
        );
      }

      const available =
        whReceipt.remainingQuantity !== undefined
          ? whReceipt.remainingQuantity
          : whReceipt.quantity - (whReceipt.loadedQuantity || 0);

      if (qty > available) {
        throw new Error(
          `Cannot load ${qty} units. Only ${available} units remaining in warehouse for receipt '${cleanReceipt}' (Total received: ${whReceipt.quantity}, already loaded: ${whReceipt.loadedQuantity || 0})`
        );
      }

      const existingSplits = await Shipment.countDocuments({
        $or: [
          { receiptId: whReceipt._id },
          {
            receipt: new RegExp(`^${cleanReceipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
            warehouse: new RegExp(`^${(whReceipt.warehouse || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
          },
        ],
      });

      const initialStatus = targetContainer.isDelivered
        ? 'Delivered'
        : (targetContainer.status && targetContainer.status !== 'Planning' && targetContainer.status !== 'Pending'
            ? targetContainer.status
            : 'Loaded');

      await Shipment.create({
        receipt: whReceipt.receipt,
        receiptId: whReceipt._id,
        container: targetContainer.container,
        containerNumber: targetContainer.containerNumber || '',
        shippingLine: targetContainer.shippingLine || 'MSC',
        quantity: String(qty),
        originalTotalQuantity: String(whReceipt.quantity),
        isSplit: qty < whReceipt.quantity || existingSplits > 0,
        splitIndex: existingSplits + 1,
        weight: weightToLoad || whReceipt.weight || '',
        volume: volumeToLoad || whReceipt.volume || '',
        commodity: whReceipt.commodity || '',
        chinese: whReceipt.chinese || '',
        english: whReceipt.english || '',
        packaging: whReceipt.packaging || '',
        mainMarka: whReceipt.mainMarka || '',
        subMarka: whReceipt.subMarka || '',
        warehouse: whReceipt.warehouse || targetContainer.warehouse || 'China Warehouse',
        warehouseEntry: whReceipt.warehouseEntry || '',
        date: whReceipt.date || '',
        eta: targetContainer.eta || targetContainer.destinationDate || 'Pending',
        etaUpdatedAt: targetContainer.etaUpdatedAt || targetContainer.lastApiSync || null,
        status: initialStatus,
        uploadedAt: new Date(),
      });

      whReceipt.loadedQuantity = (whReceipt.loadedQuantity || 0) + qty;
      whReceipt.remainingQuantity = Math.max(0, whReceipt.quantity - whReceipt.loadedQuantity);
      if (whReceipt.remainingQuantity === 0) {
        whReceipt.status = 'Fully Loaded';
        whReceipt.stockstatus = 'Dispatched';
      } else {
        whReceipt.status = 'Partially Loaded';
        whReceipt.stockstatus = 'Partially Dispatched';
      }
      await whReceipt.save();

      targetContainer.shipmentCount = (targetContainer.shipmentCount || 0) + 1;
      targetContainer.totalQuantity = (targetContainer.totalQuantity || 0) + qty;
      await targetContainer.save();

      return {
        success: true,
        message: `Successfully loaded ${qty} units of '${whReceipt.receipt}' into ${targetContainer.container}`,
        count: qty,
      };
    },

    // 9. Allot Actual Carrier Container Mutation
    allotActualContainer: async ({
      container,
      containerNumber,
      shippingLine,
      autoSync,
    }: {
      container: string;
      containerNumber: string;
      shippingLine: string;
      autoSync?: boolean;
    }) => {
      if (!isAdminAuthenticated(req)) {
        throw new Error('Unauthorized');
      }

      const cleanAlias = container.trim();
      const cleanNum = containerNumber.trim();
      const cleanCarrier = (shippingLine || 'MSC').trim();

      if (!cleanAlias || !cleanNum) {
        throw new Error('Container alias and actual container number are required');
      }

      await connectToDatabase();

      const target = await Container.findOne({
        container: new RegExp(`^${cleanAlias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
      });
      if (!target) {
        throw new Error(`Container '${cleanAlias}' not found`);
      }

      let trackingEta = target.eta || 'Pending';
      let trackingStatus = 'In Transit';
      let trackingDetails: any = null;

      // API tracking is permanently stopped - No external API queries

      const now = new Date();
      target.containerNumber = cleanNum;
      target.shippingLine = cleanCarrier;
      target.planStatus = 'Finalized';
      target.isFinalized = true;
      target.allottedActualAt = now;
      target.status = trackingStatus;
      if (trackingEta && trackingEta !== 'Pending') {
        target.eta = trackingEta;
        target.destinationDate = trackingEta;
        target.etaUpdatedAt = now;
      }
      if (trackingDetails) {
        target.jsonCargoData = trackingDetails;
        target.lastApiSync = now;
        target.etaUpdatedAt = now;
      }
      await target.save();

      const res = await Shipment.updateMany(
        { container: target.container },
        {
          $set: {
            containerNumber: cleanNum,
            shippingLine: cleanCarrier,
            status: trackingStatus,
            ...(trackingEta && trackingEta !== 'Pending' ? { eta: trackingEta, destinationDate: trackingEta, etaUpdatedAt: now } : {}),
            ...(trackingDetails ? { jsonCargoData: trackingDetails, lastApiSync: now, etaUpdatedAt: now } : {}),
          },
        }
      );

      void import('@/lib/containerTrackingAgent')
        .then(({ runContainerTrackingAgent }) =>
          runContainerTrackingAgent({
            forceRun: true,
            containerAliases: [target.container],
            source: 'graphql_finalize_loading_plan',
          })
        )
        .catch(() => {});

      return {
        success: true,
        message: `Container '${cleanAlias}' finalized. Allotted actual container '${cleanNum}' (${cleanCarrier}) across ${res.modifiedCount} item(s)`,
        count: res.modifiedCount,
      };
    },

    // 10. Finalize Loading Plan Mutation
    finalizeLoadingPlan: async ({
      container,
      containerNumber,
      shippingLine,
    }: {
      container: string;
      containerNumber?: string;
      shippingLine?: string;
    }) => {
      if (!isAdminAuthenticated(req)) {
        throw new Error('Unauthorized');
      }

      const cleanAlias = container.trim();
      if (!cleanAlias) throw new Error('Container alias is required');

      await connectToDatabase();
      const target = await Container.findOne({
        container: new RegExp(`^${cleanAlias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
      });
      if (!target) throw new Error(`Container '${cleanAlias}' not found`);

      target.isFinalized = true;
      target.finalizedAt = new Date();
      target.planStatus = 'Finalized';
      if (containerNumber) target.containerNumber = containerNumber.trim();
      if (shippingLine) target.shippingLine = shippingLine.trim();
      await target.save();

      if (containerNumber) {
        await Shipment.updateMany(
          { container: target.container },
          {
            $set: {
              containerNumber: containerNumber.trim(),
              shippingLine: (shippingLine || target.shippingLine || 'MSC').trim(),
            },
          }
        );
      }

      return {
        success: true,
        message: `Loading plan '${cleanAlias}' marked as Finalized`,
        count: target.shipmentCount || 0,
      };
    },
  };
}

// POST Handler: Execute GraphQL Queries & Mutations
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { query, variables } = body;

    if (!query) {
      return NextResponse.json({ errors: [{ message: 'GraphQL query parameter is required' }] }, { status: 400 });
    }

    const isMutation = query.trim().startsWith('mutation');
    const isPublicContainerSearch = !isMutation && query.includes('trackByContainer') && Boolean(variables?.container);

    // High-Priority Public Container Search Cache Key (15 Days TTL)
    // Receipt search is strictly bypassed per user requirement:
    // "ony save in case of search by co memory public search by 'container': only"
    let publicCacheKey: string | null = null;
    const isInternalReq = isAnyAuthenticated(req) && new URL(req.url).searchParams.get('internal') === '1';
    if (isPublicContainerSearch && variables?.container) {
      publicCacheKey = `${isInternalReq ? 'staff' : 'public'}:track:container:sk:v5:${String(variables.container).toLowerCase().replace(/[^a-z0-9]/g, '')}`;
    }

    if (publicCacheKey) {
      const cachedData = await getCache<any>(publicCacheKey);
      if (cachedData) {
        return NextResponse.json(
          { data: cachedData, cached: true },
          { headers: { 'X-Cache': 'HIT', 'X-Cache-Priority': 'public-container-search' } }
        );
      }
    }

    const cacheKeyHash = crypto.createHash('sha1').update(JSON.stringify({ query: query.trim(), variables })).digest('hex');

    const rootValue = createRootResolver(req);
    const result = isMutation
      ? await graphql({
          schema,
          source: query,
          rootValue,
          variableValues: variables,
        })
      : await cachedAppFetch(
          'graphql',
          cacheKeyHash,
          60,
          async () =>
            await graphql({
              schema,
              source: query,
              rootValue,
              variableValues: variables,
            }),
          { bypassCache: Boolean(publicCacheKey) }
        );

    if (isMutation) {
      await bumpAppCacheVersion('graphql', 'warehouse', 'containers', 'loading_plan', 'sales');
    } else if (!result.errors) {
      if (publicCacheKey && (result.data as any)?.trackByContainer) {
        const containerData: any = (result.data as any).trackByContainer;
        const etaForTTL = containerData?.eta || containerData?.destinationDate || containerData?.portDate;
        const evalResult = evaluateContainerEtaTTL(etaForTTL);

        const cleanQueryKey = publicCacheKey;
        const aliasKey = containerData.container ? `public:track:container:v2:${String(containerData.container).toLowerCase().replace(/[^a-z0-9]/g, '')}` : null;
        const carrierKey = containerData.containerNumber ? `public:track:container:v2:${String(containerData.containerNumber).toLowerCase().replace(/[^a-z0-9]/g, '')}` : null;

        if (containerData?.isDelivered || !evalResult.shouldCache) {
          // If container is marked delivered OR (ETA + 5 days) < today, do not save in cache & remove if present
          await deleteCache(cleanQueryKey);
          if (aliasKey) await deleteCache(aliasKey);
          if (carrierKey) await deleteCache(carrierKey);
        } else {
          // Save container with TTL = (ETA + 7 days)
          await setCache(cleanQueryKey, result.data, evalResult.ttlSeconds);
          if (aliasKey && aliasKey !== cleanQueryKey) await setCache(aliasKey, result.data, evalResult.ttlSeconds);
          if (carrierKey && carrierKey !== cleanQueryKey) await setCache(carrierKey, result.data, evalResult.ttlSeconds);
        }
      }
    }

    return NextResponse.json(result);
  } catch (error: any) {
    return NextResponse.json(
      { errors: [{ message: error?.message || 'GraphQL Execution Error' }] },
      { status: 500 }
    );
  }
}

// GET Handler: GraphiQL / Query Interface support
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const query = searchParams.get('query');

  if (!query) {
    return NextResponse.json({
      message: 'GraphQL API Server. Send a POST request with { query, variables } to execute queries.',
    });
  }

  try {
    const rootValue = createRootResolver(req);
    const result = await graphql({
      schema,
      source: query,
      rootValue,
    });
    return NextResponse.json(result);
  } catch (error: any) {
    return NextResponse.json({ errors: [{ message: error?.message }] }, { status: 500 });
  }
}
