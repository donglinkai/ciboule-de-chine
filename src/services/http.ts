export interface FetchOptions {
  timeoutMs?: number;
  retries?: number;
  headers?: Record<string, string>;
}

type RequestError = Error & { status?: number; retryAfterMs?: number };

const DEFAULT_TIMEOUT_MS = 8000;
const DEFAULT_RETRIES = 2;
const USER_AGENT = 'Mozilla/5.0 (StockViewer)';
const inflight = new Map<string, Promise<unknown>>();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function host(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '行情接口';
  }
}

function normalizeError(error: unknown, url: string): Error {
  const requestError = error as RequestError | undefined;
  const cause = (error as { cause?: { code?: string; message?: string } } | undefined)?.cause;
  const name = requestError?.name ?? '';

  if (name === 'AbortError' || name === 'TimeoutError') {
    return new Error(`${host(url)} 请求超时，请稍后重试`);
  }
  if (requestError?.status === 429) {
    return new Error(`${host(url)} 请求过于频繁（HTTP 429），请稍后重试`);
  }
  if (requestError?.status !== undefined) {
    return new Error(`${host(url)} 返回 HTTP ${requestError.status}`);
  }

  const detail = cause?.code || cause?.message || '';
  const suffix = detail && detail !== 'fetch failed' ? `（${detail}）` : '';
  return new Error(`无法连接 ${host(url)}${suffix}，请检查网络后重试`);
}

function isRetryable(error: unknown): boolean {
  if (error instanceof SyntaxError) {
    return false;
  }
  const status = (error as RequestError | undefined)?.status;
  return status === undefined || status === 408 || status === 429 || status >= 500;
}

function retryDelay(error: unknown, attempt: number): number {
  const retryAfterMs = (error as RequestError | undefined)?.retryAfterMs;
  if (retryAfterMs !== undefined && retryAfterMs > 0) {
    return Math.min(retryAfterMs, 5000);
  }
  const base = Math.min(2000, 250 * 2 ** attempt);
  return base + Math.floor(Math.random() * 200);
}

async function request<T>(
  url: string,
  options: FetchOptions,
  parse: (response: Response) => Promise<T>
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': USER_AGENT, ...options.headers },
    });
    if (!response.ok) {
      const error = new Error(`HTTP ${response.status}`) as RequestError;
      error.status = response.status;
      const retryAfter = response.headers.get('retry-after');
      if (retryAfter) {
        const seconds = Number(retryAfter);
        error.retryAfterMs = Number.isFinite(seconds)
          ? seconds * 1000
          : Math.max(0, Date.parse(retryAfter) - Date.now());
      }
      throw error;
    }
    return await parse(response);
  } finally {
    clearTimeout(timer);
  }
}

async function withRetry<T>(
  url: string,
  options: FetchOptions,
  parse: (response: Response) => Promise<T>
): Promise<T> {
  const retries = options.retries ?? DEFAULT_RETRIES;
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await request(url, options, parse);
    } catch (error) {
      lastError = error;
      if (attempt >= retries || !isRetryable(error)) {
        break;
      }
      await sleep(retryDelay(error, attempt));
    }
  }
  throw normalizeError(lastError, url);
}

function once<T>(key: string, task: () => Promise<T>): Promise<T> {
  const pending = inflight.get(key);
  if (pending) {
    return pending as Promise<T>;
  }
  const promise = task().finally(() => inflight.delete(key));
  inflight.set(key, promise);
  return promise;
}

export function fetchText(url: string, options: FetchOptions = {}): Promise<string> {
  return once(`text:${url}`, () => withRetry(url, options, (response) => response.text()));
}

export function fetchJson<T>(url: string, options: FetchOptions = {}): Promise<T> {
  return once(`json:${url}`, () => withRetry(url, options, async (response) => await response.json() as T));
}

export function fetchArrayBuffer(url: string, options: FetchOptions = {}): Promise<ArrayBuffer> {
  return once(`buffer:${url}`, () => withRetry(url, options, (response) => response.arrayBuffer()));
}

export function mapSettledWithLimit<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<PromiseSettledResult<R>[]> {
  const results = new Array<PromiseSettledResult<R>>(items.length);
  let cursor = 0;
  const size = Math.max(1, Math.min(limit, items.length));
  return Promise.all(
    Array.from({ length: size }, async () => {
      while (cursor < items.length) {
        const index = cursor++;
        try {
          results[index] = { status: 'fulfilled', value: await worker(items[index], index) };
        } catch (reason) {
          results[index] = { status: 'rejected', reason };
        }
      }
    })
  ).then(() => results);
}
