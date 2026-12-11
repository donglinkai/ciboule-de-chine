import { getCnExchange, StockKey } from '../models/stock';
import { fetchJson } from './http';

export type ChartPeriod = 'trend' | 'day' | 'week' | 'month' | 'chip';

export interface TrendPoint {
  time: string;
  price: number;
  avg: number;
  volume: number;
}

export interface TrendData {
  preClose: number;
  points: TrendPoint[];
  stale?: boolean;
  source?: string;
}

export interface KlinePoint {
  date: string;
  open: number;
  close: number;
  high: number;
  low: number;
  volume: number;
  changePercent: number;
}

const UT = 'fa5fd1943c7b386f172d6893dbfba10b';
const CACHE_MS = 60_000;
const SOURCE_COOLDOWN_MS = 5 * 60 * 1000;
const cache = new Map<string, { data: unknown; at: number }>();
const sourceCooldown = new Map<string, number>();

function fromCache<T>(key: string, force: boolean): T | undefined {
  if (force) {
    return undefined;
  }
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < CACHE_MS) {
    return cached.data as T;
  }
  return undefined;
}

function sourceAvailable(name: string): boolean {
  return Date.now() >= (sourceCooldown.get(name) ?? 0);
}

function markSourceFailed(name: string): void {
  sourceCooldown.set(name, Date.now() + SOURCE_COOLDOWN_MS);
}

function markSourceOK(name: string): void {
  sourceCooldown.delete(name);
}

function tencentSymbol(key: StockKey): string {
  if (key.market === 'hk') {
    return `hk${key.code}`;
  }
  if (key.market === 'us') {
    return `us${key.code}`;
  }
  return `${getCnExchange(key) ?? 'sz'}${key.code}`;
}

function normalizeTime(raw: string): string {
  const value = raw.trim();
  if (/^\d{4}$/.test(value)) {
    return `${value.slice(0, 2)}:${value.slice(2)}`;
  }
  return value.slice(11) || value;
}

function parseEastmoneyTrends(json: any): TrendData | undefined {
  const lines: string[] = json?.data?.trends ?? [];
  if (lines.length === 0) {
    return undefined;
  }
  const points: TrendPoint[] = lines.map((line) => {
    const parts = line.split(',');
    return {
      time: normalizeTime(parts[0] || ''),
      price: Number(parts[2]) || 0,
      avg: Number(parts[7]) || 0,
      volume: Number(parts[5]) || 0,
    };
  }).filter((point) => point.price > 0);
  if (points.length === 0) {
    return undefined;
  }
  return { preClose: Number(json.data.preClose) || 0, points, source: '东方财富' };
}

async function getEastmoneyTrends(key: StockKey, host: string): Promise<TrendData | undefined> {
  const url = `https://${host}.eastmoney.com/api/qt/stock/trends2/get?fields1=f1,f2,f3,f4,f5,f6,f7,f8&fields2=f51,f52,f53,f54,f55,f56,f57,f58&ut=${UT}&ndays=1&iscr=0&iscca=1&secid=${encodeURIComponent(key.secid)}`;
  const json = await fetchJson<any>(url, {
    timeoutMs: 5000,
    retries: 0,
    headers: { Referer: 'https://quote.eastmoney.com/' },
  });
  return parseEastmoneyTrends(json);
}

function parseTencentTrends(json: any, symbol: string): TrendData | undefined {
  const block = json?.data?.[symbol];
  const lines: string[] = block?.data?.data ?? [];
  if (lines.length === 0) {
    return undefined;
  }

  let cumulativeVolume = 0;
  const points: TrendPoint[] = [];
  for (const line of lines) {
    const parts = String(line).trim().split(/\s+/);
    const price = Number(parts[1]) || 0;
    if (price <= 0) {
      continue;
    }
    const nextCumulative = Number(parts[2]) || 0;
    const volume = Math.max(0, nextCumulative - cumulativeVolume);
    cumulativeVolume = nextCumulative;

    const amount = Number(parts[3]) || 0;
    let avg = 0;
    if (amount > 0 && nextCumulative > 0) {
      const perShare = amount / nextCumulative;
      const perLot = amount / (nextCumulative * 100);
      const candidate = Math.abs(perShare - price) <= Math.abs(perLot - price) ? perShare : perLot;
      if (candidate > 0 && candidate >= price * 0.5 && candidate <= price * 2) {
        avg = candidate;
      }
    }

    points.push({ time: normalizeTime(parts[0] || ''), price, avg, volume });
  }
  if (points.length === 0) {
    return undefined;
  }

  const quote = block?.qt?.[symbol];
  const preClose = Number(quote?.[4]) || 0;
  if (preClose <= 0) {
    return undefined;
  }
  return { preClose, points, source: '腾讯财经' };
}

async function getTencentTrends(key: StockKey): Promise<TrendData | undefined> {
  const symbol = tencentSymbol(key);
  const url = `https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=${encodeURIComponent(symbol)}`;
  const json = await fetchJson<any>(url, { timeoutMs: 6000, retries: 1 });
  return parseTencentTrends(json, symbol);
}

export async function getTrends(key: StockKey, force = false): Promise<TrendData | undefined> {
  const cacheKey = `trend:${key.key}`;
  const cached = fromCache<TrendData>(cacheKey, force);
  if (cached) {
    return cached;
  }

  const sources: Array<{ name: string; load: () => Promise<TrendData | undefined> }> = [
    { name: 'eastmoney-his', load: () => getEastmoneyTrends(key, 'push2his') },
    { name: 'eastmoney-push2', load: () => getEastmoneyTrends(key, 'push2') },
    { name: 'tencent', load: () => getTencentTrends(key) },
  ];

  let lastError: unknown;
  for (const source of sources) {
    if (!sourceAvailable(source.name)) {
      continue;
    }
    try {
      const data = await source.load();
      markSourceOK(source.name);
      if (data) {
        cache.set(cacheKey, { data, at: Date.now() });
        return data;
      }
      lastError = new Error(`${source.name} 未返回有效分时数据`);
    } catch (error) {
      markSourceFailed(source.name);
      lastError = error;
    }
  }

  const previous = cache.get(cacheKey);
  if (previous) {
    return { ...(previous.data as TrendData), stale: true };
  }
  throw lastError instanceof Error ? lastError : new Error('分时数据获取失败，所有数据源均不可用');
}

function toKlinePoint(parts: string[]): KlinePoint | undefined {
  const close = Number(parts[2]) || 0;
  if (!parts[0] || close <= 0) {
    return undefined;
  }
  return {
    date: parts[0],
    open: Number(parts[1]) || 0,
    close,
    high: Number(parts[3]) || 0,
    low: Number(parts[4]) || 0,
    volume: Number(parts[5]) || 0,
    changePercent: Number(parts[8]) || 0,
  };
}

async function getEastmoneyKlines(key: StockKey, period: 'day' | 'week' | 'month'): Promise<KlinePoint[]> {
  const klt = period === 'day' ? 101 : period === 'week' ? 102 : 103;
  const url = `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${encodeURIComponent(key.secid)}&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61&klt=${klt}&fqt=0&end=20500101&lmt=120&ut=${UT}`;
  const json = await fetchJson<any>(url, {
    timeoutMs: 5000,
    retries: 0,
    headers: { Referer: 'https://quote.eastmoney.com/' },
  });
  const lines: string[] = json?.data?.klines ?? [];
  const points = lines.slice(-120).map((line) => toKlinePoint(line.split(',')))
    .filter((point): point is KlinePoint => !!point);
  if (points.length === 0) {
    throw new Error('东方财富 K 线数据为空');
  }
  return points;
}

async function getSinaKlines(key: StockKey, period: 'day' | 'week' | 'month'): Promise<KlinePoint[]> {
  if (key.market !== 'cn') {
    throw new Error('新浪 K 线兜底仅支持 A 股');
  }
  const scale = period === 'day' ? 240 : period === 'week' ? 1200 : 7200;
  const symbol = `${getCnExchange(key) ?? 'sz'}${key.code}`;
  const url = `https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?symbol=${symbol}&scale=${scale}&ma=no&datalen=120`;
  const list = await fetchJson<any[]>(url, { timeoutMs: 6000, retries: 1 });
  if (!Array.isArray(list)) {
    throw new Error('新浪 K 线数据为空');
  }
  const points = list.map((item) => toKlinePoint([
    String(item.day || item.date || ''),
    String(item.open),
    String(item.close),
    String(item.high),
    String(item.low),
    String(item.volume),
    '',
    '',
    '',
  ])).filter((point): point is KlinePoint => !!point);
  if (points.length === 0) {
    throw new Error('新浪 K 线数据为空');
  }
  points.forEach((point, index) => {
    const prevClose = index > 0 ? points[index - 1].close : 0;
    if (prevClose > 0) {
      point.changePercent = (point.close - prevClose) / prevClose * 100;
    }
  });
  return points;
}

export async function getKlines(
  key: StockKey,
  period: 'day' | 'week' | 'month',
  force = false
): Promise<KlinePoint[]> {
  const cacheKey = `kline:${key.key}:${period}`;
  const cached = fromCache<KlinePoint[]>(cacheKey, force);
  if (cached) {
    return cached;
  }

  const sources: Array<{ name: string; load: () => Promise<KlinePoint[]> }> = [
    { name: 'eastmoney-kline', load: () => getEastmoneyKlines(key, period) },
    { name: 'sina-kline', load: () => getSinaKlines(key, period) },
  ];

  let lastError: unknown;
  for (const source of sources) {
    if (!sourceAvailable(source.name)) {
      continue;
    }
    try {
      const data = await source.load();
      markSourceOK(source.name);
      cache.set(cacheKey, { data, at: Date.now() });
      return data;
    } catch (error) {
      markSourceFailed(source.name);
      lastError = error;
    }
  }

  const previous = cache.get(cacheKey);
  if (previous) {
    return previous.data as KlinePoint[];
  }
  throw lastError instanceof Error ? lastError : new Error('K 线数据获取失败，所有数据源均不可用');
}
