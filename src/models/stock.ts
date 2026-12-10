export type Market = 'cn' | 'hk' | 'us';

export interface StockKey {
  key: string;
  market: Market;
  code: string;
  secid: string;
  displayCode: string;
  exchange?: 'sh' | 'sz' | 'bj';
}

export interface StockQuote extends StockKey {
  name: string;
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
  updatedAt: number;
  source: string;
  stale?: boolean;
}

export interface OrderLevel {
  price: number;
  volume: number;
}

export interface OrderBook {
  bids: OrderLevel[];
  asks: OrderLevel[];
  updatedAt: number;
  stale?: boolean;
}

export interface WatchItem extends StockKey {
  name?: string;
}

export interface SearchResult extends StockKey {
  name: string;
  pinyin: string;
}

function marketFromToken(token: string): Market | undefined {
  switch (token.toUpperCase()) {
    case 'SH':
    case 'SZ':
    case 'BJ':
      return 'cn';
    case 'HK':
      return 'hk';
    case 'US':
      return 'us';
    default:
      return undefined;
  }
}

function buildKey(market: Market, code: string, exchange?: string): StockKey {
  let secid: string;
  let displayCode: string;
  let key: string;
  let normalizedExchange: 'sh' | 'sz' | 'bj' | undefined;
  if (market === 'cn') {
    const inferred = /^[69]/.test(code) ? '1' : '0';
    const explicit = exchange === 'sh' ? '1' : exchange === 'sz' || exchange === 'bj' ? '0' : undefined;
    const prefix = explicit ?? inferred;
    secid = `${prefix}.${code}`;
    displayCode = code;
    key = explicit && explicit !== inferred ? `${market}:${prefix}.${code}` : `${market}:${code}`;
    normalizedExchange = exchange === 'sh' || exchange === 'sz' || exchange === 'bj'
      ? exchange
      : prefix === '1' ? 'sh' : /^[48]/.test(code) ? 'bj' : 'sz';
  } else if (market === 'hk') {
    const padded = code.padStart(5, '0');
    secid = `116.${padded}`;
    displayCode = padded;
    key = `${market}:${padded}`;
  } else {
    const clean = code.toUpperCase().replace(/\.(OQ|N|O|PK)$/, '');
    secid = `105.${clean}`;
    displayCode = clean;
    key = `${market}:${clean}`;
  }
  return {
    key,
    market,
    code: displayCode,
    secid,
    displayCode,
    exchange: normalizedExchange,
  };
}

export function getCnExchange(key: StockKey): 'sh' | 'sz' | 'bj' | undefined {
  if (key.market !== 'cn') {
    return undefined;
  }
  if (key.exchange) {
    return key.exchange;
  }
  if (key.secid.startsWith('1.')) {
    return 'sh';
  }
  if (/^[48]/.test(key.code)) {
    return 'bj';
  }
  return 'sz';
}

export function parseStockCode(input: string): StockKey | undefined {
  if (typeof input !== 'string') {
    return undefined;
  }
  let value = input.trim().toUpperCase().replace(/\s+/g, '');
  if (!value) {
    return undefined;
  }

  let market: Market | undefined;
  let exchange: string | undefined;

  const prefix = value.match(/^(SH|SZ|BJ|HK|US)(.+)$/);
  if (prefix) {
    market = marketFromToken(prefix[1]);
    exchange = prefix[1].toLowerCase();
    value = prefix[2];
  }

  const suffix = value.match(/^(.+)\.(SH|SZ|BJ|HK|US)$/);
  if (suffix) {
    market = marketFromToken(suffix[2]);
    exchange = suffix[2].toLowerCase();
    value = suffix[1];
  }

  if (/^[A-Z]{1,8}\.(OQ|N|O|PK)$/.test(value)) {
    market = 'us';
    value = value.split('.')[0];
  }

  if (/^\d{6}$/.test(value)) {
    return buildKey(market ?? 'cn', value, exchange);
  }
  if (/^\d{1,5}$/.test(value)) {
    return buildKey(market ?? 'hk', value);
  }
  if (/^[A-Z][A-Z0-9]{0,9}$/.test(value)) {
    return buildKey(market ?? 'us', value);
  }
  return undefined;
}

export function formatNumber(value: number, digits = 2): string {
  if (!isFinite(value)) {
    return '--';
  }
  return value.toLocaleString('zh-CN', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function formatCompact(value: number): string {
  if (!isFinite(value) || value === 0) {
    return '--';
  }
  const abs = Math.abs(value);
  if (abs >= 1e12) {
    return `${formatNumber(value / 1e12)}万亿`;
  }
  if (abs >= 1e8) {
    return `${formatNumber(value / 1e8)}亿`;
  }
  if (abs >= 1e4) {
    return `${formatNumber(value / 1e4)}万`;
  }
  return formatNumber(value);
}

export function marketLabel(market: Market): string {
  switch (market) {
    case 'cn':
      return '沪深';
    case 'hk':
      return '港股';
    case 'us':
      return '美股';
  }
}
