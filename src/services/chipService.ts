import { getCnExchange, StockKey } from '../models/stock';
import { fetchJson } from './http';

const UT = 'fa5fd1943c7b386f172d6893dbfba10b';
const CACHE_MS = 5 * 60 * 1000;
const BIN_COUNT = 160;
const BAR_COUNT = 2500;

export type ChipPeriod = '1m' | '3m' | '6m' | '1y' | '10y';

const PERIOD_DAYS: Record<ChipPeriod, number> = {
  '1m': 30,
  '3m': 90,
  '6m': 180,
  '1y': 365,
  '10y': 3650,
};

interface ChipBar {
  date: number;
  open: number;
  close: number;
  high: number;
  low: number;
  volume: number;
  turnover: number;
}

export interface ChipPoint {
  price: number;
  ratio: number;
  profit: boolean;
}

export interface ChipRange {
  low: number;
  high: number;
  concentration: number;
}

export interface ChipDistribution {
  points: ChipPoint[];
  currentPrice: number;
  avgCost: number;
  profitRatio: number;
  range90: ChipRange;
  range70: ChipRange;
  source: string;
  updatedAt: number;
  stale?: boolean;
}

interface CacheEntry {
  data: ChipDistribution;
  at: number;
}

const cache = new Map<string, CacheEntry>();

function number(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function sinaSymbol(key: StockKey): string {
  if (key.market === 'hk' || key.market === 'us') {
    return '';
  }
  return `${getCnExchange(key) ?? 'sz'}${key.code}`;
}

async function getEastmoneyBars(key: StockKey): Promise<ChipBar[]> {
  const url = `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${encodeURIComponent(key.secid)}&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61&klt=101&fqt=0&end=20500101&lmt=${BAR_COUNT}&ut=${UT}`;
  const json = await fetchJson<any>(url, { timeoutMs: 8000, retries: 2 });
  const lines: string[] = json?.data?.klines ?? [];
  const bars = lines.map((line) => {
    const parts = line.split(',');
    return {
      date: Date.parse(parts[0] || ''),
      open: number(parts[1]),
      close: number(parts[2]),
      high: number(parts[3]),
      low: number(parts[4]),
      volume: number(parts[5]),
      turnover: number(parts[10]),
    };
  }).filter((bar) => bar.high > 0 && bar.low > 0 && bar.volume > 0 && Number.isFinite(bar.date));
  if (bars.length === 0) {
    throw new Error('东方财富筹码数据为空');
  }
  return bars;
}

async function getSinaBars(key: StockKey): Promise<ChipBar[]> {
  const symbol = sinaSymbol(key);
  if (!symbol) {
    throw new Error('筹码分布仅支持 A 股');
  }
  const url = `https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?symbol=${symbol}&scale=240&ma=no&datalen=${BAR_COUNT}`;
  const list = await fetchJson<any[]>(url, { timeoutMs: 8000, retries: 2 });
  if (!Array.isArray(list)) {
    throw new Error('新浪筹码数据为空');
  }
  const bars = list.map((item) => ({
    date: Date.parse(String(item.day || item.date || '')),
    open: number(item.open),
    close: number(item.close),
    high: number(item.high),
    low: number(item.low),
    volume: number(item.volume),
    turnover: 0,
  })).filter((bar) => bar.high > 0 && bar.low > 0 && bar.volume > 0 && Number.isFinite(bar.date));
  if (bars.length === 0) {
    throw new Error('新浪筹码数据为空');
  }
  return bars;
}

function filterByPeriod(bars: ChipBar[], period: ChipPeriod): ChipBar[] {
  if (bars.length === 0) {
    return bars;
  }
  const latest = bars[bars.length - 1].date;
  const cutoff = latest - PERIOD_DAYS[period] * 24 * 60 * 60 * 1000;
  return bars.filter((bar) => bar.date >= cutoff);
}

function costRange(points: ChipPoint[], from: number, to: number): ChipRange {
  let cumulative = 0;
  let low = points[0]?.price ?? 0;
  let high = points[points.length - 1]?.price ?? 0;
  for (const point of points) {
    cumulative += point.ratio;
    if (cumulative >= from) {
      low = point.price;
      break;
    }
  }
  cumulative = 0;
  for (const point of points) {
    cumulative += point.ratio;
    if (cumulative >= to) {
      high = point.price;
      break;
    }
  }
  const concentration = high + low > 0 ? (high - low) / (high + low) * 100 : 0;
  return { low, high, concentration };
}

function compute(
  bars: ChipBar[],
  floatShares: number,
  currentPrice: number,
  source: string,
  turnoverFallback: boolean
): ChipDistribution | undefined {
  if (bars.length < 20) {
    return undefined;
  }
  const minPrice = Math.min(...bars.map((bar) => bar.low));
  const maxPrice = Math.max(...bars.map((bar) => bar.high));
  if (!(maxPrice > minPrice)) {
    return undefined;
  }

  const step = (maxPrice - minPrice) / (BIN_COUNT - 1);
  const chips = new Float64Array(BIN_COUNT);

  for (const bar of bars) {
    const turnover = turnoverFallback && floatShares > 0
      ? bar.volume / floatShares * 100
      : bar.turnover;
    const rate = Math.max(0, Math.min(0.95, turnover / 100));
    for (let i = 0; i < BIN_COUNT; i++) {
      chips[i] *= 1 - rate;
    }

    const first = Math.max(0, Math.floor((bar.low - minPrice) / step));
    const last = Math.min(BIN_COUNT - 1, Math.ceil((bar.high - minPrice) / step));
    const average = (bar.open + bar.close + bar.high + bar.low) / 4;
    const weights = new Float64Array(last - first + 1);
    let total = 0;
    for (let i = first; i <= last; i++) {
      const price = minPrice + i * step;
      if (price < bar.low || price > bar.high) {
        continue;
      }
      let weight: number;
      if (bar.high - bar.low < 1e-9 || average <= bar.low || average >= bar.high) {
        weight = 1;
      } else if (price <= average) {
        weight = (price - bar.low) / (average - bar.low);
      } else {
        weight = (bar.high - price) / (bar.high - average);
      }
      weights[i - first] = Math.max(0, weight);
      total += weights[i - first];
    }
    if (total <= 0) {
      continue;
    }
    for (let i = first; i <= last; i++) {
      chips[i] += rate * weights[i - first] / total;
    }
  }

  const sum = Array.from(chips).reduce((acc, value) => acc + value, 0);
  if (sum <= 0) {
    return undefined;
  }
  const points: ChipPoint[] = Array.from(chips, (value, index) => {
    const price = minPrice + index * step;
    return { price, ratio: value / sum, profit: price <= currentPrice };
  });
  const avgCost = points.reduce((acc, point) => acc + point.price * point.ratio, 0);
  const profitRatio = points
    .filter((point) => point.profit)
    .reduce((acc, point) => acc + point.ratio, 0) * 100;

  return {
    points,
    currentPrice,
    avgCost,
    profitRatio,
    range90: costRange(points, 0.05, 0.95),
    range70: costRange(points, 0.15, 0.85),
    source,
    updatedAt: Date.now(),
  };
}

export async function getChipDistribution(
  key: StockKey,
  currentPrice: number,
  floatShares: number,
  period: ChipPeriod = '1y',
  force = false
): Promise<ChipDistribution> {
  const cacheKey = `chip:${key.key}:${period}`;
  const cached = cache.get(cacheKey);
  if (force) {
    for (const item of cache.keys()) {
      if (item.startsWith(`chip:${key.key}:`)) {
        cache.delete(item);
      }
    }
  } else if (cached && Date.now() - cached.at < CACHE_MS) {
    return cached.data;
  }

  let bars: ChipBar[] | undefined;
  let source = '东方财富';
  let turnoverFallback = false;
  try {
    bars = await getEastmoneyBars(key);
  } catch {
    bars = await getSinaBars(key);
    source = '新浪财经';
    turnoverFallback = true;
  }

  const data = compute(filterByPeriod(bars, period), floatShares, currentPrice, source, turnoverFallback);
  if (!data) {
    if (cached && !force) {
      return { ...cached.data, stale: true };
    }
    throw new Error('所选时间区间内的筹码数据不足');
  }
  cache.set(cacheKey, { data, at: Date.now() });
  return data;
}
