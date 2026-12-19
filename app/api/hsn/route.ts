import { NextRequest, NextResponse } from 'next/server';
import mongoose from 'mongoose';
import { connectToDatabase } from '@/lib/mongodb';
import { isPostgresEnabled } from '@/lib/postgres';
import { getPgCollection } from '@/lib/pgModelAdapter';
import ItemHsn from '@/models/ItemHsn';
import { findHsnSuggestions, inferHsnByItemName } from '@/lib/hsnCatalog';
import { lookupCustomsRenameSuggestion } from '@/lib/costTagLookup';
import { isAnyAuthenticated } from '@/lib/auth';
import { recordEditLog } from '@/lib/auditLog';

export const dynamic = 'force-dynamic';

interface CachedBoeHsnRow {
  item_name: string;
  item_lower: string;
  tokens: string[];
  hsn_code: string;
  igst_rate: number;
}

let cachedBoeHsnCorpus: { loadedAt: number; rows: CachedBoeHsnRow[] } | null = null;

function tokenizeItem(s: string): string[] {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

async function loadTrainedBoeHsnCorpus(): Promise<CachedBoeHsnRow[]> {
  if (cachedBoeHsnCorpus && Date.now() - cachedBoeHsnCorpus.loadedAt < 600_000) {
    return cachedBoeHsnCorpus.rows;
  }
  const col = isPostgresEnabled()
    ? getPgCollection('customs_ml_vectors')
    : mongoose.connection?.db?.collection('customs_ml_vectors');
  if (!col) return [];
  const rawDocs = await col
    .find(
      { recordType: 'boe_item', hsn_code: { $exists: true, $nin: ['', null] } },
      { projection: { item_name: 1, hsn_code: 1, igst_rate: 1 } }
    )
    .limit(8000)
    .toArray()
    .catch(() => []);

  const rows: CachedBoeHsnRow[] = [];
  for (const d of rawDocs as any[]) {
    const cleanHsn = String(d.hsn_code || '').replace(/\D/g, '').slice(0, 8);
    const name = String(d.item_name || '').trim();
    if (cleanHsn.length >= 4 && name.length >= 2) {
      rows.push({
        item_name: name,
        item_lower: name.toLowerCase(),
        tokens: tokenizeItem(name),
        hsn_code: cleanHsn,
        igst_rate: Number(d.igst_rate || 18),
      });
    }
  }
  cachedBoeHsnCorpus = { loadedAt: Date.now(), rows };
  return rows;
}

export async function GET(req: NextRequest) {
  if (!isAnyAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const { searchParams } = new URL(req.url);
    const query = searchParams.get('q')?.trim() || searchParams.get('query')?.trim() || '';

    const suggestions: any[] = [];
    const seenHsn = new Set<string>();

    // 1. Query Trained Customs ML BOE Vectors (`customs_ml_vectors`: 6,946+ real BOE item <-> HSN pairs!)
    if (query) {
      const qLower = query.toLowerCase();
      const qTokens = tokenizeItem(query);
      const qSet = new Set(qTokens);
      const boeCorpus = await loadTrainedBoeHsnCorpus();
      const hsnScores = new Map<string, { score: number; count: number; sampleItem: string; gstRate: number }>();

      for (const row of boeCorpus) {
        let s = 0;
        if (row.item_lower === qLower) s += 10;
        else if (row.item_lower.includes(qLower) || qLower.includes(row.item_lower)) s += 4.5;
        let overlap = 0;
        for (const t of row.tokens) {
          if (qSet.has(t)) overlap++;
        }
        if (overlap > 0) {
          const jaccard = overlap / Math.max(1, qSet.size + row.tokens.length - overlap);
          s += overlap * 1.8 + jaccard * 4.0;
        }
        if (s > 0.8) {
          const prev = hsnScores.get(row.hsn_code);
          const nextScore = Math.max(prev?.score || 0, s) + (prev ? 0.12 : 0);
          hsnScores.set(row.hsn_code, {
            score: nextScore,
            count: (prev?.count || 0) + 1,
            sampleItem: s >= (prev?.score || 0) ? row.item_name : prev!.sampleItem,
            gstRate: row.igst_rate || 18,
          });
        }
      }

      const rankedMl = Array.from(hsnScores.entries())
        .sort((a, b) => b[1].score - a[1].score || b[1].count - a[1].count)
        .slice(0, 6);

      for (const [hsn, meta] of rankedMl) {
        suggestions.push({
          hsnCode: hsn,
          itemName: meta.sampleItem,
          category: `Customs ML BOE Model (${meta.count} records)`,
          gstRate: meta.gstRate || 18,
          description: `Predicted from trained BOE vectors (${meta.sampleItem})`,
          source: 'customs_ml_boe',
          confidencePct: Math.min(99, Math.round(58 + meta.score * 4)),
          isUserSaved: false,
        });
        seenHsn.add(hsn);
      }

      // 2. User-Saved Item <-> HSN overrides in MongoDB
      const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(escaped, 'i');

      const dbMatches = await ItemHsn.find({
        $or: [
          { itemName: regex },
          { hsnCode: new RegExp(`^${escaped}`) },
          { description: regex },
        ],
      })
        .sort({ usageCount: -1, updatedAt: -1 })
        .limit(8)
        .lean();

      for (const item of dbMatches) {
        if (!seenHsn.has(item.hsnCode)) {
          suggestions.push({
            hsnCode: item.hsnCode,
            itemName: item.itemName,
            category: item.category || 'User Saved',
            gstRate: item.gstRate || 18,
            description: item.description || '',
            source: item.source || 'user_saved',
            isUserSaved: true,
          });
          seenHsn.add(item.hsnCode);
        }
      }
    }

    // 2.5 Short / Generic Loading List Expansion (e.g. "CAR", "CAR COMPONENT", "STEERING WHEEL")
    if (query) {
      const renameMatch = lookupCustomsRenameSuggestion(query);
      if (renameMatch?.hsnCode && !seenHsn.has(renameMatch.hsnCode)) {
        suggestions.push({
          hsnCode: renameMatch.hsnCode,
          itemName: renameMatch.suggestedCustomsName || query.toUpperCase(),
          category: 'ML Short-Phrase Expansion',
          gstRate: renameMatch.hsnCode.startsWith('8708') ? 28 : 18,
          description: renameMatch.suggestedCustomsName || 'Expanded Automotive / Customs Description',
          source: 'customs_rename_ml',
          confidencePct: 92,
          isUserSaved: false,
        });
        seenHsn.add(renameMatch.hsnCode);
      }
    }

    // 3. Fallback Catalog & Heuristic Inference
    const catalogMatches = findHsnSuggestions(query);
    for (const catItem of catalogMatches) {
      if (!seenHsn.has(catItem.hsnCode)) {
        suggestions.push({
          hsnCode: catItem.hsnCode,
          itemName: catItem.itemName,
          category: catItem.category,
          gstRate: catItem.gstRate,
          description: catItem.description,
          source: 'catalog',
          isUserSaved: false,
        });
        seenHsn.add(catItem.hsnCode);
      }
    }

    const bestInference = query ? inferHsnByItemName(query) : null;

    return NextResponse.json({
      success: true,
      query,
      suggestions: suggestions.slice(0, 15),
      inferredHsn: suggestions[0]?.hsnCode || bestInference?.hsnCode || null,
    });
  } catch (error: any) {
    console.error('Error fetching HSN suggestions:', error);
    return NextResponse.json(
      { error: error?.message || 'Failed to fetch HSN suggestions' },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  if (!isAnyAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const body = await req.json();
    const { itemName, hsnCode, description, category, gstRate, source } = body;

    const cleanItemName = String(itemName || '').trim().toUpperCase();
    const cleanHsn = String(hsnCode || '').trim();

    if (!cleanItemName || !cleanHsn) {
      return NextResponse.json(
        { error: 'Item Name and HSN Code are required to link' },
        { status: 400 }
      );
    }

    const updated = await ItemHsn.findOneAndUpdate(
      { itemName: cleanItemName },
      {
        $set: {
          hsnCode: cleanHsn,
          description: (description || '').trim(),
          category: (category || 'General Cargo').trim(),
          gstRate: typeof gstRate === 'number' ? gstRate : 18,
          source: source || 'user_saved',
        },
        $inc: { usageCount: 1 },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    await recordEditLog(req, {
      action: 'UPDATE',
      entityType: 'ItemHsn',
      entityId: cleanItemName,
      description: `Linked item '${cleanItemName}' to HSN ${cleanHsn} (${typeof gstRate === 'number' ? gstRate : 18}% GST)`,
      details: { itemName: cleanItemName, hsnCode: cleanHsn, gstRate },
    });

    return NextResponse.json({
      success: true,
      message: `HSN ${cleanHsn} successfully linked to "${cleanItemName}"`,
      itemHsn: updated,
    });
  } catch (error: any) {
    console.error('Error linking Item to HSN:', error);
    return NextResponse.json(
      { error: error?.message || 'Failed to link item and HSN' },
      { status: 500 }
    );
  }
}
