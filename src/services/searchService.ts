import { Market, parseStockCode, SearchResult } from '../models/stock';

const CACHE_MS = 24 * 60 * 60 * 1000;
const cache = new Map<string, { items: SearchResult[]; at: number }>();

function decodeUnicode(text: string): string {
  return text.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) =>
    String.fromCharCode(parseInt(hex, 16))
  );
}

async function fetchWithTimeout(url: string, timeoutMs = 6000): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (StockViewer)' },
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return await response.text();
  } finally {
    clearTimeout(timer);
  }
}

function parseHint(hint: string): SearchResult | undefined {
  const parts = hint.split('~');
  if (parts.length < 4 || !parts[4]?.startsWith('GP')) {
    return undefined;
  }

  const prefix = parts[0].toLowerCase();
  const market: Market | undefined =
    prefix === 'hk' ? 'hk'
      : prefix === 'us' ? 'us'
        : prefix === 'sh' || prefix === 'sz' || prefix === 'bj' ? 'cn'
          : undefined;
  if (!market) {
    return undefined;
  }

  const key = parseStockCode(parts[0] + parts[1]);
  if (!key) {
    return undefined;
  }

  return {
    ...key,
    name: decodeUnicode(parts[2]),
    pinyin: parts[3] || '',
  };
}

export async function searchStocks(keyword: string): Promise<SearchResult[]> {
  const term = keyword.trim();
  if (!term) {
    return [];
  }

  const cacheKey = term.toLowerCase();
  const cached = cache.get(cacheKey);
  if (cached && Date.now() - cached.at < CACHE_MS) {
    return cached.items;
  }

  let items: SearchResult[] = [];
  try {
    const url = `https://smartbox.gtimg.cn/s3/?q=${encodeURIComponent(term)}&t=all`;
    const text = await fetchWithTimeout(url);
    const match = text.match(/v_hint="([^"]*)"/);
    if (match) {
      items = match[1].split('^').map(parseHint).filter((item): item is SearchResult => !!item);
    }
  } catch {
    // 搜索接口不可用时，允许直接输入代码添加
  }

  if (items.length === 0) {
    const key = parseStockCode(term);
    if (key) {
      items = [{ ...key, name: key.displayCode, pinyin: '' }];
    }
  }

  cache.set(cacheKey, { items, at: Date.now() });
  return items;
}
