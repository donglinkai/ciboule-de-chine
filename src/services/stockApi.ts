import { OrderBook, OrderLevel, StockKey, StockQuote } from '../models/stock';

const FIELDS = 'f43,f44,f45,f46,f47,f48,f49,f50,f51,f52,f57,f58,f59,f60,f71,f84,f85,f116,f117,f162,f167,f168,f169,f170,f171,f173';
const UT = 'fa5fd1943c7b386f172d6893dbfba10b';
const CACHE_MS = 10_000;

const cache = new Map<string, { quote: StockQuote; at: number }>();

async function fetchWithTimeout(url: string, timeoutMs = 8000): Promise<Response> {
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
    return response;
  } finally {
    clearTimeout(timer);
  }
}

function numeric(value: unknown, digits = 0): number {
  if (typeof value !== 'number' || !isFinite(value)) {
    return 0;
  }
  return value / Math.pow(10, digits);
}

function toQuote(key: StockKey, data: any): StockQuote {
  const digits = typeof data.f59 === 'number' ? data.f59 : 2;
  return {
    ...key,
    name: typeof data.f58 === 'string' ? data.f58 : key.displayCode,
    price: numeric(data.f43, digits),
    change: numeric(data.f169, digits),
    changePercent: numeric(data.f170, digits),
    open: numeric(data.f46, digits),
    prevClose: numeric(data.f60, digits),
    high: numeric(data.f44, digits),
    low: numeric(data.f45, digits),
    volume: numeric(data.f47),
    amount: numeric(data.f48),
    turnover: numeric(data.f168, 2),
    marketCap: numeric(data.f116),
    floatMarketCap: numeric(data.f117),
    pe: numeric(data.f162, 2),
    pb: numeric(data.f167, 2),
    outer: numeric(data.f49),
    inner: numeric(data.f47) - numeric(data.f49),
    volumeRatio: numeric(data.f50, 2),
    limitUp: numeric(data.f51, digits),
    limitDown: numeric(data.f52, digits),
    avgPrice: numeric(data.f71, digits),
    amplitude: numeric(data.f171, 2),
    peStatic: numeric(data.f173),
    totalShares: numeric(data.f84),
    floatShares: numeric(data.f85),
    updatedAt: Date.now(),
    source: '东方财富',
  };
}

export async function getQuote(key: StockKey, force = false): Promise<StockQuote> {
  const cached = cache.get(key.key);
  if (!force && cached && Date.now() - cached.at < CACHE_MS) {
    return cached.quote;
  }

  const candidates = key.market === 'us'
    ? [`105.${key.code}`, `106.${key.code}`, `107.${key.code}`]
    : [key.secid];

  let data: any;
  let lastError: Error | undefined;

  for (const secid of candidates) {
    try {
      const url = `https://push2.eastmoney.com/api/qt/stock/get?secid=${encodeURIComponent(secid)}&fields=${FIELDS}&ut=${UT}`;
      const response = await fetchWithTimeout(url);
      const json = await response.json() as any;
      if (json?.data && json.data.f43 != null && json.data.f43 !== '-') {
        data = json.data;
        break;
      }
    } catch (error) {
      lastError = error as Error;
    }
  }

  if (!data) {
    throw new Error(lastError?.message || '未找到该股票的行情数据');
  }

  const quote = toQuote(key, data);
  cache.set(key.key, { quote, at: Date.now() });
  return quote;
}

const orderBookCache = new Map<string, { book: OrderBook; at: number }>();

export async function getOrderBook(key: StockKey, force = false): Promise<OrderBook | undefined> {
  if (key.market !== 'cn') {
    return undefined;
  }

  const cached = orderBookCache.get(key.key);
  if (!force && cached && Date.now() - cached.at < CACHE_MS) {
    return cached.book;
  }

  try {
    const prefix = /^[69]/.test(key.code) ? 'sh' : 'sz';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    let text: string;
    try {
      const response = await fetch(`https://qt.gtimg.cn/q=${prefix}${key.code}`, {
        signal: controller.signal,
        headers: { 'User-Agent': 'Mozilla/5.0 (StockViewer)' },
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      text = new TextDecoder('gbk').decode(await response.arrayBuffer());
    } finally {
      clearTimeout(timer);
    }

    const match = text.match(/="([^"]*)"/);
    if (!match) {
      return undefined;
    }
    const parts = match[1].split('~');
    if (parts.length < 29) {
      return undefined;
    }
    const num = (index: number): number => Number(parts[index]) || 0;
    const bids: OrderLevel[] = [];
    const asks: OrderLevel[] = [];
    for (let i = 0; i < 5; i++) {
      bids.push({ price: num(9 + i * 2), volume: num(10 + i * 2) });
      asks.push({ price: num(19 + i * 2), volume: num(20 + i * 2) });
    }
    if (bids.every((level) => level.price === 0)) {
      return undefined;
    }

    const book: OrderBook = { bids, asks, updatedAt: Date.now() };
    orderBookCache.set(key.key, { book, at: Date.now() });
    return book;
  } catch {
    return undefined;
  }
}

export async function getQuotes(keys: StockKey[], force = false): Promise<Map<string, StockQuote | Error>> {
  const result = new Map<string, StockQuote | Error>();
  const settled = await Promise.allSettled(keys.map((key) => getQuote(key, force)));
  keys.forEach((key, index) => {
    const item = settled[index];
    if (item.status === 'fulfilled') {
      result.set(key.key, item.value);
    } else {
      result.set(key.key, item.reason instanceof Error ? item.reason : new Error(String(item.reason)));
    }
  });
  return result;
}
