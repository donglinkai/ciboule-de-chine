import { Market, parseStockCode, SearchResult, StockKey } from '../models/stock';
import { fetchText } from './http';

const CACHE_MS = 24 * 60 * 60 * 1000;
const cache = new Map<string, { items: SearchResult[]; at: number }>();

function decodeUnicode(text: string): string {
  return text.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) =>
    String.fromCharCode(parseInt(hex, 16))
  );
}

function parseHint(hint: string): SearchResult | undefined {
  const parts = hint.split('~');
  if (parts.length < 5 || !/^(GP|ZS)/.test(parts[4])) {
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

function parseExactStockKey(term: string): StockKey | undefined {
  const upper = term.toUpperCase();
  const hasExplicitMarket = /^(SH|SZ|BJ|HK|US)/.test(upper) || /\.(SH|SZ|BJ|HK|US)$/.test(upper);
  if (!hasExplicitMarket && !/^\d+$/.test(term)) {
    return undefined;
  }

  const key = parseStockCode(term);
  if (!key) {
    return undefined;
  }
  if (key.market === 'cn' && !/^\d{6}$/.test(key.code)) {
    return undefined;
  }
  if (key.market === 'hk' && !/^\d{1,5}$/.test(key.code)) {
    return undefined;
  }
  return key;
}

function prioritizeExactResult(term: string, items: SearchResult[]): SearchResult[] {
  const exactKey = parseExactStockKey(term);
  if (!exactKey) {
    return items;
  }

  const exact = items.find((item) => item.key === exactKey.key);
  const target: SearchResult = exact
    ? { ...exact }
    : { ...exactKey, name: exactKey.displayCode, pinyin: '' };
  return [target, ...items.filter((item) => item.key !== exactKey.key)];
}

export async function searchStocks(keyword: string): Promise<SearchResult[]> {
  const term = keyword.trim();
  if (!term) {
    return [];
  }

  const cacheKey = term.toLowerCase();
  const cached = cache.get(cacheKey);
  if (cached && Date.now() - cached.at < CACHE_MS) {
    return prioritizeExactResult(term, cached.items);
  }

  let items: SearchResult[] = [];
  let sourceAvailable = false;
  try {
    const url = `https://smartbox.gtimg.cn/s3/?q=${encodeURIComponent(term)}&t=all`;
    const text = await fetchText(url, { timeoutMs: 6000, retries: 1 });
    const match = text.match(/v_hint="([^"]*)"/);
    if (match) {
      items = match[1].split('^').map(parseHint).filter((item): item is SearchResult => !!item);
      sourceAvailable = true;
    }
  } catch {
    // 搜索接口不可用时，允许直接输入代码添加
  }

  items = prioritizeExactResult(term, items);

  if (items.length === 0) {
    const key = parseStockCode(term);
    if (key) {
      items = [{ ...key, name: key.displayCode, pinyin: '' }];
    }
  }

  if (sourceAvailable) {
    cache.set(cacheKey, { items, at: Date.now() });
  }
  return items;
}
