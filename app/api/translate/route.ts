import { NextRequest, NextResponse } from 'next/server';
import { isAnyAuthenticated } from '@/lib/auth';
import { translateTextWithDualAi } from '@/lib/dualAiService';

export const dynamic = 'force-dynamic';

function getGoogleTranslate(): (text: string, opts: { from: string; to: string }) => Promise<{ text: string }> {
  const nodeRequire: NodeRequire = Function('return require')();
  const mod = nodeRequire('@iamtraction/google-translate');
  return mod?.default || mod;
}

// Server-side in-memory translation cache (preserves API quota & provides sub-millisecond response)
const liveCache = new Map<string, string>();

/**
 * Live Optimized Translation Endpoint (NVIDIA AI + Gemini AI + Google Fallback)
 * Translates Chinese to English (or any specified language pair) in real-time
 * without modifying any database records.
 */
export async function POST(req: NextRequest) {
  if (!isAnyAuthenticated(req)) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await req.json();
    const { text, texts, from = 'zh-CN', to = 'en' } = body;

    // 1. Single text translation
    if (typeof text === 'string') {
      const clean = text.trim();
      if (!clean) {
        return NextResponse.json({
          success: true,
          original: text,
          translated: '',
          provider: 'Dual AI (NVIDIA + Gemini)'
        });
      }

      const cacheKey = `${from}:${to}:${clean}`;
      if (liveCache.has(cacheKey)) {
        return NextResponse.json({
          success: true,
          original: text,
          translated: liveCache.get(cacheKey),
          cached: true,
          provider: 'Dual AI (Cached)'
        });
      }

      // Try NVIDIA / Gemini Dual AI first for specialized logistics translation
      let translatedText = '';
      let providerName = 'Google Translate';

      try {
        const aiResult = await translateTextWithDualAi(clean, from, to);
        if (aiResult.translated && aiResult.translated !== clean) {
          translatedText = aiResult.translated;
          providerName = aiResult.provider;
        }
      } catch (aiErr) {
        console.warn('AI translation fallback triggered:', aiErr);
      }

      if (!translatedText) {
        const translateFn = getGoogleTranslate();
        const res = await translateFn(clean, { from, to });
        translatedText = res.text;
      }

      liveCache.set(cacheKey, translatedText);

      return NextResponse.json({
        success: true,
        original: text,
        translated: translatedText,
        cached: false,
        provider: providerName
      });
    }

    // 2. Batch array translation
    if (Array.isArray(texts)) {
      const results = await Promise.all(
        texts.map(async (itemText: string) => {
          const clean = String(itemText || '').trim();
          if (!clean) {
            return { original: itemText, translated: '' };
          }
          const cacheKey = `${from}:${to}:${clean}`;
          if (liveCache.has(cacheKey)) {
            return { original: itemText, translated: liveCache.get(cacheKey)! };
          }
          try {
            const aiResult = await translateTextWithDualAi(clean, from, to);
            if (aiResult.translated && aiResult.translated !== clean) {
              liveCache.set(cacheKey, aiResult.translated);
              return { original: itemText, translated: aiResult.translated };
            }
          } catch (_) {}

          try {
            const translateFn = getGoogleTranslate();
            const res = await translateFn(clean, { from, to });
            liveCache.set(cacheKey, res.text);
            return { original: itemText, translated: res.text };
          } catch {
            return { original: itemText, translated: itemText };
          }
        })
      );

      return NextResponse.json({
        success: true,
        count: results.length,
        translations: results,
        provider: 'Dual AI (NVIDIA + Gemini)'
      });
    }

    return NextResponse.json({
      success: false,
      error: 'Invalid payload: provide "text" (string) or "texts" (array of strings)'
    }, { status: 400 });
  } catch (error: any) {
    console.error('Translation error:', error);
    return NextResponse.json({
      success: false,
      error: error.message || 'Translation failed'
    }, { status: 500 });
  }
}
