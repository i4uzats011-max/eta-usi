import { NextRequest, NextResponse } from 'next/server';
import {
  searchWarehouseReceiptsTypesense,
  searchContainersTypesense,
  searchUnifiedSuggestions,
  isTypesenseAvailable,
} from '@/lib/typesense';
import { isAnyAuthenticated } from '@/lib/auth';
import { connectToDatabase } from '@/lib/mongodb';
import Container from '@/models/Container';
import { computeContainerStatus } from '@/lib/containerStatus';
import {
  decodeSundayKiteContainer,
  isKs29PublicAirBatchCode,
  isRawInternalContainerQuery,
  maskContainerForPublic,
} from '@/lib/sundayKiteContainer';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const q = searchParams.get('q')?.trim() || '';
  const type = searchParams.get('type') || 'all'; // 'receipt' | 'container' | 'suggestions' | 'all'
  const limit = parseInt(searchParams.get('limit') || '15', 10);

  if (!q) {
    return NextResponse.json({
      success: true,
      query: '',
      results: [],
      suggestions: [],
      typesenseActive: await isTypesenseAvailable(),
    });
  }

  try {
    const isStaff = searchParams.get('internal') === '1' && isAnyAuthenticated(req);
    const typesenseActive = await isTypesenseAvailable();
    const skDecoded = decodeSundayKiteContainer(q);
    const isIsoContainer = /^[A-Z]{4}\d{4,7}$/i.test(q.replace(/\s+/g, ''));
    const isKs29AirSearch =
      isKs29PublicAirBatchCode(q) ||
      /^\d{2}(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\d{2}(?:-\d*)?$/i.test(q) ||
      /^(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[\s\-_]+\d{2}(?:[\s\-_]+\d*)?$/i.test(q);
    const isAllowedPublicQuery = skDecoded.valid || isIsoContainer || isKs29AirSearch;

    // STRICT PUBLIC RULE: External users cannot search raw internal USSI-301 / 102 container numbers
    if (!isStaff && isRawInternalContainerQuery(q) && !isAllowedPublicQuery) {
      return NextResponse.json({
        success: true,
        query: q,
        typesenseActive,
        count: 0,
        results: [],
        suggestions: [],
        containers: [],
        receipts: [],
        total: 0,
        message: 'Public search requires your 6-letter Public Container Code.',
      });
    }

    const effectiveQuery = !isStaff && skDecoded.valid && skDecoded.numberStr ? skDecoded.numberStr : q;
    const dbFallbackContainerSearch = async () => {
      await connectToDatabase();
      const orConds: any[] = [];
      if (skDecoded.valid && skDecoded.matchRegex) {
        orConds.push({ container: skDecoded.matchRegex });
      } else {
        const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (isIsoContainer) {
          orConds.push({ containerNumber: new RegExp(`^${escaped}`, 'i') });
        }
        if (isKs29AirSearch) {
          orConds.push({ container: new RegExp(`^${escaped.replace(/[\s\-_]+/g, '[\\s\\-_]*')}`, 'i') });
        }
        if (isStaff) {
          orConds.push(
            { container: new RegExp(escaped, 'i') },
            { containerNumber: new RegExp(escaped, 'i') }
          );
        }
      }
      if (orConds.length === 0) return [];
      const docs: any[] = await Container.find({ $or: orConds })
        .select('container containerNumber status isDelivered deliveryDate eta destinationDate rawEta portDate shippedTo')
        .sort({ updatedAt: -1 })
        .limit(limit)
        .lean();
      return docs.map((c: any) => ({
        id: String(c._id || c.container),
        container: c.container,
        status: computeContainerStatus(c).status,
      }));
    };
    const maskContainerHit = (c: any) =>
      isStaff
        ? { ...c, publicContainerCode: maskContainerForPublic(c?.container || c?.label || '') }
        : {
            ...c,
            ...(c?.container ? { container: maskContainerForPublic(c.container) } : {}),
            ...(c?.label ? { label: maskContainerForPublic(c.label) } : {}),
            ...(c?.id ? { id: maskContainerForPublic(c.container || c.id) } : {}),
          };

    if (type === 'suggestions') {
      if (!isStaff && !isAllowedPublicQuery) {
        return NextResponse.json({ success: true, query: q, typesenseActive, suggestions: [] });
      }
      const data = await searchUnifiedSuggestions(effectiveQuery, limit);
      const hits = (data.suggestions || []).length > 0 ? data.suggestions : await dbFallbackContainerSearch();
      return NextResponse.json({
        success: true,
        query: q,
        typesenseActive,
        suggestions: hits.map(maskContainerHit),
      });
    }

    if (type === 'receipt') {
      // NOTE: Receipt numbers are confidential documents! Autocomplete and public fuzzy listing are disabled.
      return NextResponse.json({
        success: true,
        query: q,
        typesenseActive,
        count: 0,
        results: [],
        message: 'Receipt numbers are confidential documents. Autocomplete is disabled.',
      });
    }

    if (type === 'container') {
      if (!isStaff && !isAllowedPublicQuery) {
        return NextResponse.json({ success: true, query: q, typesenseActive, count: 0, results: [] });
      }
      const tsHits = typesenseActive ? await searchContainersTypesense(effectiveQuery, limit) : [];
      const rawHits = tsHits.length > 0 ? tsHits : await dbFallbackContainerSearch();
      const containers = rawHits.map(maskContainerHit);
      return NextResponse.json({
        success: true,
        query: q,
        typesenseActive,
        count: containers.length,
        results: containers,
      });
    }

    // Default 'all': only return public containers (receipts are confidential documents)
    const tsAll =
      !isStaff && !isAllowedPublicQuery
        ? []
        : typesenseActive
        ? await searchContainersTypesense(effectiveQuery, limit)
        : [];
    const containers = (tsAll.length > 0 ? tsAll : (!isStaff && !isAllowedPublicQuery ? [] : await dbFallbackContainerSearch())).map(maskContainerHit);

    return NextResponse.json({
      success: true,
      query: q,
      typesenseActive,
      receipts: [],
      containers,
      total: containers.length,
    });
  } catch (err: any) {
    console.error('[Search API Error]:', err);
    return NextResponse.json(
      { success: false, error: err.message || 'Search execution failed' },
      { status: 500 }
    );
  }
}
