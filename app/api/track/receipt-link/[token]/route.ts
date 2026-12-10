import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import ReceiptTracking from '@/models/ReceiptTracking';
import { resolveLiveReceiptsForTrackingDoc } from '@/lib/liveTrackingResolver';
import { maskContainerForPublic } from '@/lib/sundayKiteContainer';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET(
  req: NextRequest,
  { params }: { params: { token: string } }
) {
  try {
    const rawToken = params?.token?.trim() || '';
    const isTestToken =
      !rawToken ||
      rawToken.toLowerCase() === 'test' ||
      rawToken.toLowerCase() === 'demo' ||
      rawToken.toLowerCase() === 'sample' ||
      rawToken === 'undefined' ||
      rawToken === 'null';

    await connectToDatabase();

    let trackingDoc: any = null;
    if (!isTestToken) {
      trackingDoc = await ReceiptTracking.findOne({ token: rawToken }).lean();
    }

    // Seamless fallback for test token or unspecified token: load latest active tracking link from DB
    if (!trackingDoc && isTestToken) {
      trackingDoc = await ReceiptTracking.findOne().sort({ updatedAt: -1, createdAt: -1 }).lean();
      if (!trackingDoc) {
        // If DB has no tracking links at all, return a graceful live test response without throwing errors
        return NextResponse.json(
          {
            success: true,
            token: 'test',
            name: '🧪 Test Cargo (Demo Tracking)',
            count: 0,
            receipts: [],
            isTestMode: true,
            message: 'Test mode active - no tracking documents in database.'
          },
          {
            headers: {
              'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
              'Pragma': 'no-cache',
              'Expires': '0'
            }
          }
        );
      }
    }

    if (!trackingDoc) {
      return NextResponse.json(
        { success: false, message: 'Tracking link not found or expired.' },
        {
          status: 404,
          headers: {
            'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
            'Pragma': 'no-cache',
            'Expires': '0'
          }
        }
      );
    }

    if (!trackingDoc.receipts || trackingDoc.receipts.length === 0) {
      return NextResponse.json(
        {
          success: true,
          token: trackingDoc.token,
          name: trackingDoc.name || undefined,
          count: 0,
          receipts: [],
          isTestMode: isTestToken
        },
        {
          headers: {
            'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
            'Pragma': 'no-cache',
            'Expires': '0'
          }
        }
      );
    }

    // Resolve 100% LIVE DB data across Shipment, Container, and WarehouseReceipt
    const rawPublicReceipts = await resolveLiveReceiptsForTrackingDoc(trackingDoc, {
      includeAdminFields: false
    });

    // Mask all container numbers with 6-letter SUNDAYKITE salted code for external public tracking links
    const publicReceipts = (rawPublicReceipts || []).map((r: any) => {
      const masked = maskContainerForPublic(r.containerNo || r.container);
      return {
        ...r,
        ...(r.container ? { container: masked } : {}),
        ...(r.containerNo ? { containerNo: masked } : {}),
        ...(Array.isArray(r.loadedItems)
          ? {
              loadedItems: r.loadedItems.map((li: any) => ({
                ...li,
                ...(li.container ? { container: maskContainerForPublic(li.container) } : {}),
              })),
            }
          : {}),
      };
    });

    return NextResponse.json(
      {
        success: true,
        token: trackingDoc.token,
        name: trackingDoc.name || undefined,
        count: publicReceipts.length,
        receipts: publicReceipts,
        isTestMode: isTestToken
      },
      {
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
          'Pragma': 'no-cache',
          'Expires': '0',
          'Surrogate-Control': 'no-store'
        }
      }
    );
  } catch (error: any) {
    console.error('Error fetching public tracking link:', error);
    return NextResponse.json(
      { success: false, message: 'Server error retrieving tracking details' },
      {
        status: 500,
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
          'Pragma': 'no-cache',
          'Expires': '0'
        }
      }
    );
  }
}
