import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import { isAccountantAuthenticated, getAuthenticatedUser } from '@/lib/auth';
import AccountingStockItem, { StockBillingUnit } from '@/models/AccountingStockItem';

export const dynamic = 'force-dynamic';

function parseUnit(raw: unknown): StockBillingUnit {
  const s = String(raw || 'CBM').trim().toUpperCase();
  if (s === 'KG' || s === 'WEIGHT' || s === 'KGS') return 'KG';
  if (s === 'CTN' || s === 'CARTON' || s === 'CARTONS') return 'CTN';
  return 'CBM';
}

function safeNum(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/**
 * GET /api/accounting/stock-items — List Stock Items with CBM, KG, and CTN rates/units.
 */
export async function GET(req: NextRequest) {
  try {
    if (!isAccountantAuthenticated(req)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    await connectToDatabase();

    const { searchParams } = new URL(req.url);
    const q = String(searchParams.get('q') || '').trim().toLowerCase();

    let items: any[] = await AccountingStockItem.find({ isActive: true }).sort({ itemName: 1 }).lean();
    if (q) {
      items = items.filter(
        (it) =>
          String(it.itemName || '').toLowerCase().includes(q) ||
          String(it.hsnCode || '').toLowerCase().includes(q) ||
          String(it.category || '').toLowerCase().includes(q)
      );
    }

    return NextResponse.json({ items });
  } catch (err: any) {
    console.error('GET /api/accounting/stock-items error:', err);
    return NextResponse.json({ error: err.message || 'Failed to load stock items' }, { status: 500 });
  }
}

/**
 * POST /api/accounting/stock-items — Create a Stock Item supporting CBM, KG, and Carton billing units.
 */
export async function POST(req: NextRequest) {
  try {
    if (!isAccountantAuthenticated(req)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const user = getAuthenticatedUser(req);
    await connectToDatabase();

    const body = await req.json();
    const itemName = String(body.itemName || '').trim();
    if (!itemName) {
      return NextResponse.json({ error: 'Stock Item Name is required.' }, { status: 400 });
    }

    const itemNameLower = itemName.toLowerCase();
    const existing = await AccountingStockItem.findOne({ itemNameLower }).lean();
    if (existing) {
      return NextResponse.json({ error: `Stock item "${itemName}" already exists.` }, { status: 409 });
    }

    const created = await AccountingStockItem.create({
      itemName,
      itemNameLower,
      hsnCode: String(body.hsnCode || '').trim(),
      category: String(body.category || 'Cargo Freight').trim(),
      defaultUnit: parseUnit(body.defaultUnit),
      defaultRateCbm: safeNum(body.defaultRateCbm),
      defaultRateKg: safeNum(body.defaultRateKg),
      defaultRateCtn: safeNum(body.defaultRateCtn),
      openingCbm: safeNum(body.openingCbm),
      openingWeightKg: safeNum(body.openingWeightKg),
      openingCartons: safeNum(body.openingCartons),
      isActive: true,
      createdBy: user?.username || 'accountant',
    });

    return NextResponse.json({ item: created }, { status: 201 });
  } catch (err: any) {
    console.error('POST /api/accounting/stock-items error:', err);
    return NextResponse.json({ error: err.message || 'Failed to create stock item' }, { status: 500 });
  }
}

/**
 * PUT /api/accounting/stock-items — Update an existing Stock Item's rates or default unit.
 */
export async function PUT(req: NextRequest) {
  try {
    if (!isAccountantAuthenticated(req)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    await connectToDatabase();

    const body = await req.json();
    const id = String(body.id || '').trim();
    if (!id) {
      return NextResponse.json({ error: 'Stock item id is required.' }, { status: 400 });
    }

    const item: any = await AccountingStockItem.findById(id);
    if (!item) {
      return NextResponse.json({ error: 'Stock item not found.' }, { status: 404 });
    }

    if (body.itemName !== undefined) {
      const nextName = String(body.itemName || '').trim();
      if (!nextName) return NextResponse.json({ error: 'Stock Item Name cannot be empty.' }, { status: 400 });
      item.itemName = nextName;
      item.itemNameLower = nextName.toLowerCase();
    }
    if (body.hsnCode !== undefined) item.hsnCode = String(body.hsnCode || '').trim();
    if (body.category !== undefined) item.category = String(body.category || '').trim();
    if (body.defaultUnit !== undefined) item.defaultUnit = parseUnit(body.defaultUnit);
    if (body.defaultRateCbm !== undefined) item.defaultRateCbm = safeNum(body.defaultRateCbm);
    if (body.defaultRateKg !== undefined) item.defaultRateKg = safeNum(body.defaultRateKg);
    if (body.defaultRateCtn !== undefined) item.defaultRateCtn = safeNum(body.defaultRateCtn);
    if (body.openingCbm !== undefined) item.openingCbm = safeNum(body.openingCbm);
    if (body.openingWeightKg !== undefined) item.openingWeightKg = safeNum(body.openingWeightKg);
    if (body.openingCartons !== undefined) item.openingCartons = safeNum(body.openingCartons);

    await item.save();
    return NextResponse.json({ item });
  } catch (err: any) {
    console.error('PUT /api/accounting/stock-items error:', err);
    return NextResponse.json({ error: err.message || 'Failed to update stock item' }, { status: 500 });
  }
}

/**
 * DELETE /api/accounting/stock-items?id=... — Remove a Stock Item.
 */
export async function DELETE(req: NextRequest) {
  try {
    if (!isAccountantAuthenticated(req)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    await connectToDatabase();

    const { searchParams } = new URL(req.url);
    const id = String(searchParams.get('id') || '').trim();
    if (!id) {
      return NextResponse.json({ error: 'Stock item id is required.' }, { status: 400 });
    }

    await AccountingStockItem.deleteOne({ _id: id });
    return NextResponse.json({ ok: true });
  } catch (err: any) {
    console.error('DELETE /api/accounting/stock-items error:', err);
    return NextResponse.json({ error: err.message || 'Failed to delete stock item' }, { status: 500 });
  }
}
