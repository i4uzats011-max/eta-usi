import { NextRequest, NextResponse } from 'next/server';
import {
  searchWarehouseReceiptsTypesense,
  searchContainersTypesense,
  searchUnifiedSuggestions,
  isTypesenseAvailable,
} from '@/lib/typesense';
import { isAnyAuthenticated } from '@/lib/auth';
import {
  decodeSundayKiteContainer,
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

    // STRICT PUBLIC RULE: External users cannot search internal USSI-301 / 102 container numbers
    if (!isStaff && isRawInternalContainerQuery(q) && !skDecoded.valid) {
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
      if (!isStaff && !skDecoded.valid) {
        return NextResponse.json({ success: true, query: q, typesenseActive, suggestions: [] });
      }
      const data = await searchUnifiedSuggestions(effectiveQuery, limit);
      return NextResponse.json({
        success: true,
        query: q,
        typesenseActive,
        suggestions: (data.suggestions || []).map(maskContainerHit),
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
      if (!isStaff && !skDecoded.valid) {
        return NextResponse.json({ success: true, query: q, typesenseActive, count: 0, results: [] });
      }
      const containers = (await searchContainersTypesense(effectiveQuery, limit)).map(maskContainerHit);
      return NextResponse.json({
        success: true,
        query: q,
        typesenseActive,
        count: containers.length,
        results: containers,
      });
    }

    // Default 'all': only return public containers (receipts are confidential documents)
    const containers =
      !isStaff && !skDecoded.valid
        ? []
        : (await searchContainersTypesense(effectiveQuery, limit)).map(maskContainerHit);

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
