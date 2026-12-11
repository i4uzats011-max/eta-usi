import { NextRequest, NextResponse } from 'next/server';
import { getCloudinaryConfig, saveClearanceProductImage } from '@/lib/cloudinaryStorage';

export async function GET() {
  const cfg = getCloudinaryConfig();
  return NextResponse.json({
    cloudinaryConfigured: Boolean(cfg),
    cloudName: cfg?.cloudName || (process.env.CLOUDINARY_URL?.split('@')[1] ?? ''),
  });
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const images: string[] = Array.isArray(body?.images)
      ? body.images
      : body?.dataUrl
        ? [String(body.dataUrl)]
        : [];

    if (images.length === 0) {
      return NextResponse.json({ error: 'No image data provided' }, { status: 400 });
    }

    const results = await Promise.all(
      images.slice(0, 12).map((img) =>
        saveClearanceProductImage(img, {
          containerNo: body?.containerNo,
          marka: body?.marka,
          itemName: body?.itemName,
          rowIdx: typeof body?.rowIdx === 'number' ? body.rowIdx : undefined,
        }),
      ),
    );

    return NextResponse.json({
      ok: true,
      cloudinaryConfigured: Boolean(getCloudinaryConfig()),
      results,
      urls: results.map((r) => r.url),
    });
  } catch (err: any) {
    return NextResponse.json(
      { ok: false, error: err?.message || 'Image save failed' },
      { status: 500 },
    );
  }
}
