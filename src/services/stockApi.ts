import { OrderBook, OrderLevel, StockKey, StockQuote } from '../models/stock';
import { fetchArrayBuffer, fetchJson, mapSettledWithLimit } from './http';

const FIELDS = 'f43,f44,f45,f46,f47,f48,f49,f50,f51,f52,f57,f58,f59,f60,f71,f84,f85,f116,f117,f162,f167,f168,f169,f170,f171,f173';
const UT = 'fa5fd1943c7b386f172d6893dbfba10b';
const CACHE_MS = 10_000;
const REQUEST_TIMEOUT_MS = 5000;
const REQUEST_RETRIES = 1;
const MAX_CONCURRENCY = 3;

interface CachedQuote {
  quote: StockQuote;
  at: number;
  stale: boolean;
}

interface QuoteValues {
  name?: string;
  price: number;
  change: number;
  changePercent: number;
  open: number;
  prevClose: number;
  high: number;
  low: number;
  volume: number;
  amount: number;
  turnover: number;
  marketCap: number;
  floatMarketCap: number;
  pe: number;
  pb: number;
  outer: number;
  inner: number;
  volumeRatio: number;
  limitUp: number;
  limitDown: number;
  avgPrice: number;
  amplitude: number;
  peStatic: number;
  totalShares: number;
  floatShares: number;
}

const cache = new Map<string, CachedQuote>();
const orderBookCache = new Map<string, { book: OrderBook; at: number }>();

function numeric(value: unknown, digits = 0): number {
  if (typeof value !== 'number' || !isFinite(value)) {
    return 0;
  }
  return value / Math.pow(10, digits);
}

function toNumber(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function buildQuote(key: StockKey, values: QuoteValues, source: string): StockQuote {
  return {
    ...key,
    name: values.name || key.displayCode,
    price: values.price,
    change: values.change,
    changePercent: values.changePercent,
    open: values.open,
    prevClose: values.prevClose,
    high: values.high,
    low: values.low,
    volume: values.volume,
    amount: values.amount,
    turnover: values.turnover,
    marketCap: values.marketCap,
    floatMarketCap: values.floatMarketCap,
    pe: values.pe,
    pb: values.pb,
    outer: values.outer,
    inner: values.inner,
    volumeRatio: values.volumeRatio,
    limitUp: values.limitUp,
    limitDown: values.limitDown,
    avgPrice: values.avgPrice,
    amplitude: values.amplitude,
    peStatic: values.peStatic,
    totalShares: values.totalShares,
    floatShares: values.floatShares,
    updatedAt: Date.now(),
    source,
  };
}

function staleQuote(quote: StockQuote, at: number): StockQuote {
  return {
    ...quote,
    updatedAt: at,
    stale: true,
    source: quote.source.includes('缓存') ? quote.source : `${quote.source}（缓存）`,
  };
}

function decodeGbk(buffer: ArrayBuffer): string {
  try {
    return new TextDecoder('gbk').decode(buffer);
  } catch {
    return new TextDecoder().decode(buffer);
  }
}

function tencentSymbol(key: StockKey): string {
  if (key.market === 'hk') {
    return `hk${key.code}`;
  }
  if (key.market === 'us') {
    return `us${key.code}`;
  }
  if (/^[69]/.test(key.code)) {
    return `sh${key.code}`;
  }
  if (/^[48]/.test(key.code)) {
    return `bj${key.code}`;
  }
  return `sz${key.code}`;
}

function sinaSymbol(key: StockKey): string {
  if (key.market === 'hk') {
    return `hk${key.code}`;
  }
  if (key.market === 'us') {
    return `gb_${key.code.toLowerCase()}`;
  }
  return tencentSymbol(key);
}

async function getEastmoneyQuote(key: StockKey): Promise<StockQuote | undefined> {
  const candidates = key.market === 'us'
    ? [key.secid, `106.${key.code}`, `107.${key.code}`]
    : [key.secid];
  let networkError: unknown;

  for (const secid of candidates) {
    const url = `https://push2.eastmoney.com/api/qt/stock/get?secid=${encodeURIComponent(secid)}&fields=${FIELDS}&ut=${UT}`;
    let json: any;
    try {
      json = await fetchJson<any>(url, {
        timeoutMs: REQUEST_TIMEOUT_MS,
        retries: REQUEST_RETRIES,
      });
    } catch (error) {
      networkError = error;
      break;
    }

    const data = json?.data;
    if (data && data.f43 != null && data.f43 !== '-') {
      const digits = typeof data.f59 === 'number' ? data.f59 : 2;
      return buildQuote(key, {
        name: typeof data.f58 === 'string' ? data.f58 : undefined,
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
      }, '东方财富');
    }
  }

  if (networkError) {
    throw networkError;
  }
  return undefined;
}

async function getTencentQuote(key: StockKey): Promise<StockQuote | undefined> {
  const url = `https://qt.gtimg.cn/q=${tencentSymbol(key)}`;
  const buffer = await fetchArrayBuffer(url, {
    timeoutMs: REQUEST_TIMEOUT_MS,
    retries: REQUEST_RETRIES,
  });
  const text = decodeGbk(buffer);
  const match = text.match(/="([^"]*)"/);
  if (!match) {
    return undefined;
  }
  const parts = match[1].split('~');
  const price = toNumber(parts[3]);
  if (parts.length < 40 || price <= 0) {
    return undefined;
  }

  const prevClose = toNumber(parts[4]);
  const volume = toNumber(parts[6]);
  const amount = toNumber(parts[37]) * 10000;
  const change = toNumber(parts[31]) || price - prevClose;
  const changePercent = toNumber(parts[32]) || (prevClose ? change / prevClose * 100 : 0);
  return buildQuote(key, {
    name: parts[1] || undefined,
    price,
    change,
    changePercent,
    open: toNumber(parts[5]),
    prevClose,
    high: toNumber(parts[33]) || toNumber(parts[41]),
    low: toNumber(parts[34]) || toNumber(parts[42]),
    volume,
    amount,
    turnover: toNumber(parts[38]),
    marketCap: toNumber(parts[45]) * 1e8,
    floatMarketCap: toNumber(parts[44]) * 1e8,
    pe: toNumber(parts[39]),
    pb: toNumber(parts[46]),
    outer: toNumber(parts[7]),
    inner: toNumber(parts[8]),
    volumeRatio: toNumber(parts[49]),
    limitUp: toNumber(parts[47]),
    limitDown: toNumber(parts[48]),
    avgPrice: toNumber(parts[51]) || (volume > 0 ? amount / (volume * 100) : 0),
    amplitude: toNumber(parts[43]),
    peStatic: 0,
    totalShares: 0,
    floatShares: 0,
  }, '腾讯财经');
}

async function getSinaQuote(key: StockKey): Promise<StockQuote | undefined> {
  const url = `https://hq.sinajs.cn/list=${sinaSymbol(key)}`;
  const buffer = await fetchArrayBuffer(url, {
    timeoutMs: REQUEST_TIMEOUT_MS,
    retries: REQUEST_RETRIES,
    headers: { Referer: 'https://finance.sina.com.cn' },
  });
  const text = decodeGbk(buffer);
  const match = text.match(/="([^"]*)"/);
  if (!match) {
    return undefined;
  }
  const parts = match[1].split(',');
  const price = toNumber(parts[3]);
  if (parts.length < 32 || price <= 0) {
    return undefined;
  }

  const prevClose = toNumber(parts[2]);
  const change = price - prevClose;
  const volume = Math.round(toNumber(parts[8]) / 100);
  const amount = toNumber(parts[9]);
  const date = parts[30] || '';
  const time = parts[31] || '';
  const parsedTime = date && time ? Date.parse(`${date.replace(/-/g, '/')} ${time}`) : NaN;
  const quote = buildQuote(key, {
    name: parts[0] || undefined,
    price,
    change,
    changePercent: prevClose ? change / prevClose * 100 : 0,
    open: toNumber(parts[1]),
    prevClose,
    high: toNumber(parts[4]),
    low: toNumber(parts[5]),
    volume,
    amount,
    turnover: 0,
    marketCap: 0,
    floatMarketCap: 0,
    pe: 0,
    pb: 0,
    outer: 0,
    inner: 0,
    volumeRatio: 0,
    limitUp: 0,
    limitDown: 0,
    avgPrice: volume > 0 ? amount / (volume * 100) : 0,
    amplitude: 0,
    peStatic: 0,
    totalShares: 0,
    floatShares: 0,
  }, '新浪财经');
  if (Number.isFinite(parsedTime)) {
    quote.updatedAt = parsedTime;
  }
  return quote;
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

export async function getQuote(key: StockKey, force = false): Promise<StockQuote> {
  const cached = cache.get(key.key);
  if (!force && cached && !cached.stale && Date.now() - cached.at < CACHE_MS) {
    return cached.quote;
  }

  let quote: StockQuote | undefined;
  let lastError: Error | undefined;

  try {
    quote = await getEastmoneyQuote(key);
  } catch (error) {
    lastError = asError(error);
  }

  if (!quote) {
    try {
      quote = await getTencentQuote(key);
    } catch (error) {
      lastError = lastError ?? asError(error);
    }
  }

  if (!quote && key.market === 'cn') {
    try {
      quote = await getSinaQuote(key);
    } catch (error) {
      lastError = lastError ?? asError(error);
    }
  }

  if (quote) {
    cache.set(key.key, { quote, at: Date.now(), stale: false });
    return quote;
  }

  if (cached) {
    cache.set(key.key, { quote: cached.quote, at: cached.at, stale: true });
    return staleQuote(cached.quote, cached.at);
  }

  throw new Error(`获取 ${key.displayCode} 行情失败：${lastError?.message || '数据源均无有效数据'}`);
}

export async function getOrderBook(key: StockKey, force = false): Promise<OrderBook | undefined> {
  if (key.market !== 'cn') {
    return undefined;
  }

  const cached = orderBookCache.get(key.key);
  if (!force && cached && Date.now() - cached.at < CACHE_MS) {
    return cached.book;
  }

  try {
    const url = `https://qt.gtimg.cn/q=${tencentSymbol(key)}`;
    const buffer = await fetchArrayBuffer(url, {
      timeoutMs: REQUEST_TIMEOUT_MS,
      retries: REQUEST_RETRIES,
    });
    const text = decodeGbk(buffer);
    const match = text.match(/="([^"]*)"/);
    if (!match) {
      return cached?.book;
    }
    const parts = match[1].split('~');
    if (parts.length < 29) {
      return cached?.book;
    }
    const bids: OrderLevel[] = [];
    const asks: OrderLevel[] = [];
    for (let i = 0; i < 5; i++) {
      bids.push({ price: toNumber(parts[9 + i * 2]), volume: toNumber(parts[10 + i * 2]) });
      asks.push({ price: toNumber(parts[19 + i * 2]), volume: toNumber(parts[20 + i * 2]) });
    }
    if (bids.every((level) => level.price === 0)) {
      return cached?.book;
    }

    const book: OrderBook = { bids, asks, updatedAt: Date.now() };
    orderBookCache.set(key.key, { book, at: Date.now() });
    return book;
  } catch {
    return cached?.book ? { ...cached.book, stale: true } : undefined;
  }
}

export async function getQuotes(keys: StockKey[], force = false): Promise<Map<string, StockQuote | Error>> {
  const result = new Map<string, StockQuote | Error>();
  const settled = await mapSettledWithLimit(
    keys,
    MAX_CONCURRENCY,
    async (key) => await getQuote(key, force)
  );
  keys.forEach((key, index) => {
    const item = settled[index];
    if (item.status === 'fulfilled') {
      result.set(key.key, item.value);
    } else {
      result.set(key.key, asError(item.reason));
    }
  });
  return result;
}
