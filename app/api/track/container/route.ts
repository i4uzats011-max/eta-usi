import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import { isPostgresEnabled, pgQuery } from '@/lib/postgres';
import Shipment from '@/models/Shipment';
import Container from '@/models/Container';
import { formatGlobalDate } from '@/lib/dateUtils';
import { getCache, setCache, deleteCache, evaluateContainerEtaTTL } from '@/lib/redis';
import { isAnyAuthenticated } from '@/lib/auth';
import { computeContainerStatus } from '@/lib/containerStatus';
import {
  decodeSundayKiteContainer,
  isKs29PublicAirBatchCode,
  maskContainerForPublic,
} from '@/lib/sundayKiteContainer';

export const dynamic = 'force-dynamic';

function buildContainerRegexes(input: string) {
  const clean = input.trim();
  const cleanEscaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const normalized = new RegExp(`^${cleanEscaped.replace(/[-\s]/g, '[-_\\s]?')}$`, 'i');

  const alphaNumericMatch = clean.match(/^([a-zA-Z]+)[-_\s]*0*(\d+)$/i);
  let zeroPaddedRegex: RegExp | null = null;
  if (alphaNumericMatch) {
    const prefix = alphaNumericMatch[1];
    const num = alphaNumericMatch[2];
    zeroPaddedRegex = new RegExp(`^${prefix}[-_\\s]*0*${num}$`, 'i');
  }
  return { normalized, zeroPaddedRegex, clean, cleanEscaped };
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const containerQuery = searchParams.get('container')?.trim();

  if (!containerQuery) {
    return NextResponse.json({ error: 'Container parameter is required' }, { status: 400 });
  }

  // Public tracking page ALWAYS enforces 6-letter SUNDAYKITE code OR carrier ISO container number (e.g. CMAU9267456, masked in output)
  // unless internal=1 is explicitly passed by an authenticated internal dashboard call.
  const isInternalCall = searchParams.get('internal') === '1' && isAnyAuthenticated(req);
  const skDecoded = decodeSundayKiteContainer(containerQuery);
  const cleanIsoCandidate = containerQuery.replace(/\s+/g, '').toUpperCase();
  const isIsoCarrierNumber = /^[A-Z]{4}\d{7}$/.test(cleanIsoCandidate);
  const isKs29AirLot = isKs29PublicAirBatchCode(containerQuery);

  // STRICT PUBLIC RULE: External / public users cannot query raw internal USSI-301 / 102 sequences.
  // They can search via 6-letter SUNDAYKITE code (e.g. MONKS), KS-29 Air code (e.g. DEC 26 01), or 11-char Carrier ISO number.
  if (!isInternalCall && !skDecoded.valid && !isIsoCarrierNumber && !isKs29AirLot) {
    return NextResponse.json(
      {
        error:
          'Public container search accepts your 6-letter Public Container Code (e.g. MONKS) or 11-character Carrier Container No. (e.g. CMAU9267456). Internal codes like USSI-301 require internal login.',
      },
      { status: 400 }
    );
  }

  const cacheKey = `${isInternalCall ? 'staff' : 'public'}:track:container:sk:v5:${containerQuery.toLowerCase().replace(/[^a-z0-9]/g, '')}`;

  try {
    const cachedData = await getCache<any>(cacheKey);
    if (cachedData) {
      return NextResponse.json(cachedData, {
        headers: { 'X-Cache': 'HIT', 'X-Cache-Priority': 'public-search' }
      });
    }

    const usePg = isPostgresEnabled();
    if (!usePg) {
      await connectToDatabase();
    }

    const orConditions: any[] = [];
    if (skDecoded.valid && skDecoded.matchRegex) {
      orConditions.push({ container: { $regex: skDecoded.matchRegex } });
    } else {
      const { normalized, zeroPaddedRegex, clean, cleanEscaped } = buildContainerRegexes(containerQuery);
      orConditions.push({ container: clean }, { container: { $regex: normalized } });
      if (zeroPaddedRegex) {
        orConditions.push({ container: { $regex: zeroPaddedRegex } });
      }
      orConditions.push({ containerNumber: { $regex: new RegExp(`^${cleanEscaped}$`, 'i') } });
      orConditions.push({ blNumber: { $regex: new RegExp(`^${cleanEscaped}$`, 'i') } });
    }

    // 1. Check Container fleet model first (Admin configured containers)
    let foundContainer: any = null;
    let containerAlias = '';
    let etaStr = '';
    let foundShipment: any = null;

    if (usePg) {
      if (skDecoded.valid && skDecoded.matchRegex) {
        const { rows } = await pgQuery<{ raw_doc: any }>(
          `SELECT raw_doc FROM containers WHERE container ~* $1 LIMIT 1`,
          [skDecoded.matchRegex.source]
        );
        foundContainer = rows[0]?.raw_doc || null;
      } else {
        const cleanNorm = containerQuery.trim().toUpperCase().replace(/[-\s_]/g, '');
        const alphaMatch = containerQuery.trim().match(/^([a-zA-Z]+)[-_\s]*0*(\d+)$/i);
        const zeroPat = alphaMatch ? `^${alphaMatch[1]}[-_\\s]*0*${alphaMatch[2]}$` : null;
        const { rows } = await pgQuery<{ raw_doc: any }>(
          `SELECT raw_doc FROM containers
           WHERE REGEXP_REPLACE(UPPER(container), '[-_\\s]', '', 'g') = $1
              OR UPPER(container_number) = UPPER($2)
              ${zeroPat ? 'OR container ~* $3' : ''}
           LIMIT 1`,
          zeroPat ? [cleanNorm, containerQuery.trim(), zeroPat] : [cleanNorm, containerQuery.trim()]
        );
        foundContainer = rows[0]?.raw_doc || null;
      }

      if (foundContainer) {
        containerAlias = foundContainer.container;
        etaStr = foundContainer.eta || foundContainer.destinationDate || 'Pending';
      } else {
        if (skDecoded.valid && skDecoded.matchRegex) {
          const { rows } = await pgQuery<{ raw_doc: any }>(
            `SELECT raw_doc FROM shipments WHERE container ~* $1 ORDER BY created_at DESC LIMIT 1`,
            [skDecoded.matchRegex.source]
          );
          foundShipment = rows[0]?.raw_doc || null;
        } else {
          const cleanNorm = containerQuery.trim().toUpperCase().replace(/[-\s_]/g, '');
          const { rows } = await pgQuery<{ raw_doc: any }>(
            `SELECT raw_doc FROM shipments
             WHERE REGEXP_REPLACE(UPPER(container), '[-_\\s]', '', 'g') = $1
                OR UPPER(container_number) = UPPER($2)
                OR UPPER(bl_number) = UPPER($2)
             ORDER BY created_at DESC LIMIT 1`,
            [cleanNorm, containerQuery.trim()]
          );
          foundShipment = rows[0]?.raw_doc || null;
        }
        if (foundShipment) {
          containerAlias = foundShipment.container;
          etaStr = foundShipment.eta || 'Pending';
        }
      }
    } else {
      foundContainer = await Container.findOne({ $or: orConditions }).lean();

      if (foundContainer) {
        containerAlias = foundContainer.container;
        etaStr = foundContainer.eta || foundContainer.destinationDate || 'Pending';
      } else {
        // 2. Fallback to Shipment records
        foundShipment = await Shipment.findOne({ $or: orConditions }).sort({ uploadedAt: -1 }).lean();
        if (foundShipment) {
          containerAlias = foundShipment.container;
          etaStr = foundShipment.eta || 'Pending';
        }
      }
    }

    if (!containerAlias) {
      return NextResponse.json(
        { error: `No container found matching '${containerQuery}'. Please check the container number and try again.` },
        { status: 404 }
      );
    }

    const target = foundContainer || foundShipment;
    const rawPortDate = target.rawEta || '';
    const portDate =
      rawPortDate && rawPortDate !== 'N/A' && rawPortDate !== 'Pending' && rawPortDate !== '—'
        ? (formatGlobalDate(rawPortDate) || rawPortDate)
        : '';

    // Always show the confirmed Customer Delivery ETA (`eta`) consistently everywhere, falling back to `destinationDate` or `portDate` only if `eta` is unavailable.
    const rawActualEta =
      target.eta && target.eta !== 'N/A' && target.eta !== 'Pending' && target.eta !== '—'
        ? target.eta
        : target.destinationDate && target.destinationDate !== 'N/A' && target.destinationDate !== 'Pending' && target.destinationDate !== '—'
        ? target.destinationDate
        : rawPortDate && rawPortDate !== 'N/A' && rawPortDate !== 'Pending' && rawPortDate !== '—'
        ? rawPortDate
        : 'Pending';

    const publicEta = rawActualEta !== 'Pending' ? (formatGlobalDate(rawActualEta) || rawActualEta) : 'Pending';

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
    } else if (!rawDeliveryDate && foundShipment) {
      const contDoc: any = await Container.findOne({ container: foundShipment.container }).lean();
      if (contDoc?.deliveryDate || contDoc?.isDelivered) {
        isDelivered = true;
        rawDeliveryDate = contDoc.deliveryDate || '';
      }
    }

    const formattedDeliveryDate = rawDeliveryDate ? (formatGlobalDate(rawDeliveryDate) || rawDeliveryDate) : '';

    const rawEtaUpdated =
      target.etaUpdatedAt ||
      target.lastApiSync ||
      (publicEta !== 'Pending' ? target.updatedAt || target.uploadedAt : null);
    const etaUpdatedAt = rawEtaUpdated ? new Date(rawEtaUpdated).toISOString() : null;

    const publicCode = maskContainerForPublic(target.container);

    const computedStatus = computeContainerStatus({
      container: target.container,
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
    const carrierStatusLabel = carrierVerifiedMeta?.statusLabel ? String(carrierVerifiedMeta.statusLabel) : '';
    const safeLocation = String(
      carrierVerifiedMeta?.location || target.liveLocation || (computedStatus === 'Loaded in Container' ? 'China Warehouse' : '')
    ).trim();
    const displayStatus = isDelivered
      ? 'Delivered'
      : carrierStatusLabel || computedStatus || 'In Transit';

    const payload = {
      success: true,
      container: isInternalCall ? target.container : publicCode,
      publicContainerCode: publicCode,
      containerNumber: isInternalCall ? (target.containerNumber || '') : undefined,
      blNumber: isInternalCall ? (target.blNumber || '') : undefined,
      shippingLine: isInternalCall ? (target.shippingLine || '') : undefined,
      vesselName: target.vesselName || carrierVerifiedMeta?.vesselName || undefined,
      shippedFrom: target.shippedFrom || carrierVerifiedMeta?.fromPort || undefined,
      shippedTo: target.shippedTo || carrierVerifiedMeta?.toRoute || undefined,
      currentLocation: safeLocation || undefined,
      carrierStatusLabel: carrierStatusLabel || undefined,
      portDate: isInternalCall ? (portDate || null) : undefined,
      eta: publicEta,
      deliveryDate: formattedDeliveryDate,
      dateOfDelivery: isDelivered ? formattedDeliveryDate : publicEta,
      isDelivered,
      status: displayStatus,
      daysToDeliver: target.daysToDeliver ?? null,
      etaUpdatedAt: null,
      remarks: isInternalCall ? (target.remarks || target.containerRemarks || []) : undefined,
    };

    // Container ETA Caching Rule:
    // 1. If any container is marked delivered, remove from cache memory
    // 2. If (ETA + 5 days) < today, strictly do NOT save in cache memory
    // 3. If (ETA + 5 days) >= today, save in cache memory with TTL = (ETA + 7 days)
    const etaForTTL = rawActualEta !== 'Pending' ? rawActualEta : (target.eta || target.destinationDate || target.rawEta);
    const evalResult = evaluateContainerEtaTTL(etaForTTL);

    const cleanQueryKey = cacheKey;
    const aliasKey = target.container ? `public:track:container:v2:${String(target.container).toLowerCase().replace(/[^a-z0-9]/g, '')}` : null;
    const carrierKey = target.containerNumber ? `public:track:container:v2:${String(target.containerNumber).toLowerCase().replace(/[^a-z0-9]/g, '')}` : null;

    if (isDelivered || !evalResult.shouldCache) {
      await deleteCache(cleanQueryKey);
      if (aliasKey) await deleteCache(aliasKey);
      if (carrierKey) await deleteCache(carrierKey);
    } else {
      await setCache(cleanQueryKey, payload, evalResult.ttlSeconds);
      if (aliasKey && aliasKey !== cleanQueryKey) await setCache(aliasKey, payload, evalResult.ttlSeconds);
      if (carrierKey && carrierKey !== cleanQueryKey) await setCache(carrierKey, payload, evalResult.ttlSeconds);
    }

    return NextResponse.json(payload, {
      headers: { 'X-Cache': 'MISS', 'X-Cache-Priority': 'public-container-search' },
    });
  } catch (error: any) {
    return NextResponse.json(
      { error: error?.message || 'Failed to retrieve container tracking' },
      { status: 500 }
    );
  }
}
