import axios from 'axios';
import net from 'net';
import { TradeNewsModel } from '@/lib/tradeNewsService';
import { connectToDatabase } from '@/lib/mongodb';

export interface WebSearchSnippet {
  title: string;
  url: string;
  snippet: string;
  source: string;
}

export interface LiveWebSearchResponse {
  query: string;
  provider: 'searxng' | 'duckduckgo' | 'trade_news_cache';
  results: WebSearchSnippet[];
  savedToDbCount: number;
}

function isDisallowedHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase();
  if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  const ipVer = net.isIP(h);
  if (ipVer === 4) {
    const [a, b] = h.split('.').map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
  }
  if (ipVer === 6 && (h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80'))) {
    return true;
  }
  return false;
}

/** Validate that a target URL is a safe public HTTP/HTTPS URL before fetching. */
export function isSafePublicUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    return !isDisallowedHost(u.hostname);
  } catch {
    return false;
  }
}

function decodeHtmlEntities(input: string): string {
  return String(input || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseDuckDuckGoHref(rawHref: string): string {
  try {
    const normalized = rawHref.startsWith('//') ? `https:${rawHref}` : rawHref;
    const u = new URL(normalized, 'https://duckduckgo.com');
    const uddg = u.searchParams.get('uddg');
    const finalUrl = uddg ? decodeURIComponent(uddg) : u.toString();
    return isSafePublicUrl(finalUrl) ? finalUrl : '';
  } catch {
    return '';
  }
}

/**
 * Search the live web (using configured SearXNG or DuckDuckGo HTML) and optionally
 * persist relevant trade/customs/freight updates into PostgreSQL `trade_news`.
 */
export async function searchLiveWeb(
  query: string,
  options?: { maxResults?: number; persistTradeNews?: boolean; category?: string },
): Promise<LiveWebSearchResponse> {
  const cleanQuery = String(query || '').trim().slice(0, 240);
  const maxResults = Math.max(1, Math.min(8, options?.maxResults ?? 4));
  if (!cleanQuery) {
    return { query: cleanQuery, provider: 'duckduckgo', results: [], savedToDbCount: 0 };
  }

  let results: WebSearchSnippet[] = [];
  let provider: LiveWebSearchResponse['provider'] = 'duckduckgo';

  const searxngUrl = process.env.SEARXNG_URL?.trim();
  if (searxngUrl) {
    try {
      const resp = await axios.get(`${searxngUrl.replace(/\/$/, '')}/search`, {
        params: { q: cleanQuery, format: 'json', language: 'en' },
        timeout: 6500,
      });
      const rows = Array.isArray(resp.data?.results) ? resp.data.results : [];
      results = rows
        .slice(0, maxResults)
        .map((r: any) => ({
          title: decodeHtmlEntities(r.title || ''),
          url: isSafePublicUrl(String(r.url || '')) ? String(r.url) : '',
          snippet: decodeHtmlEntities(r.content || r.snippet || '').slice(0, 360),
          source: String(r.engine || 'searxng'),
        }))
        .filter((r: WebSearchSnippet) => Boolean(r.title || r.snippet));
      if (results.length > 0) provider = 'searxng';
    } catch {
      // fall through cleanly to DuckDuckGo HTML
    }
  }

  if (results.length === 0) {
    try {
      const resp = await axios.post(
        'https://html.duckduckgo.com/html/',
        new URLSearchParams({ q: cleanQuery }).toString(),
        {
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36',
          },
          timeout: 7000,
        },
      );
      const html = String(resp.data || '');
      const linkRe = /class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|div)>)?/gi;
      let match: RegExpExecArray | null;
      while ((match = linkRe.exec(html)) && results.length < maxResults) {
        const url = parseDuckDuckGoHref(match[1]);
        const title = decodeHtmlEntities(match[2]);
        const snippet = decodeHtmlEntities(match[3] || '');
        if (!title && !snippet) continue;
        results.push({
          title,
          url,
          snippet: snippet.slice(0, 360),
          source: url ? new URL(url).hostname : 'web',
        });
      }
    } catch {
      // non-fatal web search outage
    }
  }

  let savedToDbCount = 0;
  if (options?.persistTradeNews && results.length > 0) {
    try {
      await connectToDatabase().catch(() => null);
      for (const item of results) {
        if (!item.url || !item.title) continue;
        await TradeNewsModel.findOneAndUpdate(
          { url: item.url },
          {
            $set: {
              title: item.title,
              description: item.snippet || item.title,
              url: item.url,
              source: `WebSearch (${item.source})`,
              category: options.category || 'trade_policy',
              publishedAt: new Date(),
              excuseSnippet: item.snippet.slice(0, 220),
            },
          },
          { upsert: true, new: true },
        ).catch(() => null);
        savedToDbCount++;
      }
    } catch {
      // non-fatal persistence skip
    }
  }

  return { query: cleanQuery, provider, results, savedToDbCount };
}
