import { StockKey } from '../models/stock';

export type ChartPeriod = 'trend' | 'day' | 'week' | 'month';

export interface TrendPoint {
  time: string;
  price: number;
  avg: number;
  volume: number;
}

export interface TrendData {
  preClose: number;
  points: TrendPoint[];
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
const cache = new Map<string, { data: unknown; at: number }>();

async function fetchJson(url: string, retries = 2): Promise<any> {
  let lastError: Error | undefined;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: { 'User-Agent': 'Mozilla/5.0 (StockViewer)' },
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      return await response.json();
    } catch (error) {
      lastError = error as Error;
      if (attempt < retries) {
        await new Promise((resolve) => setTimeout(resolve, 300 * (attempt + 1)));
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError ?? new Error('图表数据请求失败');
}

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

export async function getTrends(key: StockKey, force = false): Promise<TrendData | undefined> {
  const cacheKey = `trend:${key.key}`;
  const cached = fromCache<TrendData>(cacheKey, force);
  if (cached) {
    return cached;
  }

  const url = `https://push2his.eastmoney.com/api/qt/stock/trends2/get?fields1=f1,f2,f3,f4,f5,f6,f7,f8&fields2=f51,f52,f53,f54,f55,f56,f57,f58&ut=${UT}&ndays=1&iscr=0&iscca=1&secid=${encodeURIComponent(key.secid)}`;
  const json = await fetchJson(url);
  const lines: string[] = json?.data?.trends ?? [];
  if (lines.length === 0) {
    return undefined;
  }

  const points: TrendPoint[] = lines.map((line) => {
    const parts = line.split(',');
    return {
      time: (parts[0] || '').slice(11),
      price: Number(parts[2]) || 0,
      avg: Number(parts[7]) || 0,
      volume: Number(parts[5]) || 0,
    };
  }).filter((point) => point.price > 0);

  const data: TrendData = {
    preClose: Number(json.data.preClose) || 0,
    points,
  };
  cache.set(cacheKey, { data, at: Date.now() });
  return data;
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

  const klt = period === 'day' ? 101 : period === 'week' ? 102 : 103;
  const url = `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${encodeURIComponent(key.secid)}&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61&klt=${klt}&fqt=0&end=20500101&lmt=120&ut=${UT}`;
  const json = await fetchJson(url);
  const lines: string[] = json?.data?.klines ?? [];

  const data = lines.slice(-120).map((line) => {
    const parts = line.split(',');
    return {
      date: parts[0] || '',
      open: Number(parts[1]) || 0,
      close: Number(parts[2]) || 0,
      high: Number(parts[3]) || 0,
      low: Number(parts[4]) || 0,
      volume: Number(parts[5]) || 0,
      changePercent: Number(parts[8]) || 0,
    };
  }).filter((point) => point.close > 0);

  cache.set(cacheKey, { data, at: Date.now() });
  return data;
}
