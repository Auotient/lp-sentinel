import type { ApiTelemetry, OhlcvCandle, SolanaPool } from '../types';

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry<unknown>>();
const POOL_TTL_MS = 45_000;
const OHLCV_TTL_MS = 60_000;

function getEnvConfig() {
  const apiKey = (import.meta.env.VITE_COINGECKO_API_KEY || '').trim();
  const tier = (import.meta.env.VITE_COINGECKO_API_TIER || 'demo').trim().toLowerCase();
  return { apiKey, tier };
}

function getEndpointConfig(): {
  baseUrl: string;
  headers: Record<string, string>;
  provider: ApiTelemetry['provider'];
} {
  const { apiKey, tier } = getEnvConfig();
  if (apiKey && tier === 'pro') {
    return {
      baseUrl: 'https://pro-api.coingecko.com/api/v3/onchain',
      headers: { 'x-cg-pro-api-key': apiKey, Accept: 'application/json' },
      provider: 'coingecko-pro',
    };
  }
  if (apiKey) {
    return {
      baseUrl: 'https://api.coingecko.com/api/v3/onchain',
      headers: { 'x-cg-demo-api-key': apiKey, Accept: 'application/json' },
      provider: 'coingecko-demo',
    };
  }
  // Public CoinGecko GeckoTerminal Solana On-Chain API (identical JSON:API schema, zero key required)
  return {
    baseUrl: 'https://api.geckoterminal.com/api/v2',
    headers: { Accept: 'application/json;version=20230302' },
    provider: 'coingecko-public',
  };
}

async function fetchJsonWithFallback<T>(
  path: string,
  ttlMs: number,
): Promise<{ data: T; cached: boolean; provider: ApiTelemetry['provider'] }> {
  const now = Date.now();
  const existing = cache.get(path);
  if (existing && existing.expiresAt > now) {
    return {
      data: existing.data as T,
      cached: true,
      provider: getEndpointConfig().provider,
    };
  }

  const primary = getEndpointConfig();
  const tryFetch = async (base: string, headers: Record<string, string>) => {
    const res = await fetch(`${base}${path}`, { headers });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} from ${base}${path}`);
    }
    return (await res.json()) as T;
  };

  try {
    const data = await tryFetch(primary.baseUrl, primary.headers);
    cache.set(path, { data, expiresAt: now + ttlMs });
    return { data, cached: false, provider: primary.provider };
  } catch (err) {
    // If Pro/Demo key fails or rate-limits, fall back cleanly to public GeckoTerminal CoinGecko endpoint
    if (primary.provider !== 'coingecko-public') {
      const data = await tryFetch('https://api.geckoterminal.com/api/v2', {
        Accept: 'application/json;version=20230302',
      });
      cache.set(path, { data, expiresAt: now + ttlMs });
      return { data, cached: false, provider: 'coingecko-public' };
    }
    throw err;
  }
}

interface RawPoolItem {
  id: string;
  attributes: {
    address: string;
    name: string;
    base_token_price_usd?: string | null;
    reserve_in_usd?: string | null;
    pool_created_at?: string | null;
    price_change_percentage?: { h1?: string; h24?: string };
    volume_usd?: { h24?: string };
    transactions?: { h24?: { buys?: number; sells?: number } };
  };
  relationships?: {
    dex?: { data?: { id?: string } };
    base_token?: { data?: { id?: string } };
    quote_token?: { data?: { id?: string } };
  };
}

function parseFeeTierPct(name: string, dex: string): number {
  const m = name.match(/(\d+(?:\.\d+)?)%/);
  if (m) return Number(m[1]);
  if (dex.includes('orca')) return 0.3;
  if (dex.includes('meteora')) return 0.2;
  return 0.25;
}

function mapRawPool(item: RawPoolItem): SolanaPool {
  const a = item.attributes;
  const dex = item.relationships?.dex?.data?.id || 'solana-dex';
  const rawName = a.name || 'UNKNOWN / SOL';
  const cleanName = rawName.replace(/\s+\d+(?:\.\d+)?%$/, '');
  const parts = cleanName.split('/').map((s) => s.trim());
  const baseSymbol = parts[0] || 'TOKEN';
  const quoteSymbol = parts[1] || 'SOL';

  const priceUsd = Number(a.base_token_price_usd || 0);
  const reserveUsd = Number(a.reserve_in_usd || 0);
  const volume24hUsd = Number(a.volume_usd?.h24 || 0);
  const feeTierPct = parseFeeTierPct(rawName, dex);
  const grossFeeAprPct =
    reserveUsd > 0 ? ((volume24hUsd * (feeTierPct / 100)) / reserveUsd) * 365 * 100 : 0;

  const baseId = item.relationships?.base_token?.data?.id || '';
  const quoteId = item.relationships?.quote_token?.data?.id || '';

  return {
    id: item.id,
    address: a.address,
    name: cleanName,
    dex,
    baseSymbol,
    quoteSymbol,
    baseTokenAddress: baseId.replace(/^solana_/, ''),
    quoteTokenAddress: quoteId.replace(/^solana_/, ''),
    priceUsd,
    priceChange24h: Number(a.price_change_percentage?.h24 || 0),
    priceChange1h: Number(a.price_change_percentage?.h1 || 0),
    reserveUsd,
    volume24hUsd,
    buys24h: Number(a.transactions?.h24?.buys || 0),
    sells24h: Number(a.transactions?.h24?.sells || 0),
    poolCreatedAt: a.pool_created_at || null,
    feeTierPct,
    grossFeeAprPct: Number(grossFeeAprPct.toFixed(1)),
  };
}

export async function fetchSolanaPools(
  feed: 'trending' | 'top' = 'trending',
): Promise<{ pools: SolanaPool[]; telemetry: ApiTelemetry }> {
  const path =
    feed === 'trending'
      ? '/networks/solana/trending_pools?page=1'
      : '/networks/solana/pools?page=1&sort=h24_volume_usd_desc';

  const { data, cached, provider } = await fetchJsonWithFallback<{ data: RawPoolItem[] }>(
    path,
    POOL_TTL_MS,
  );

  const pools = (data.data || [])
    .map(mapRawPool)
    .filter((p) => p.reserveUsd > 5_000 && p.priceUsd > 0)
    .slice(0, 18);

  return {
    pools,
    telemetry: {
      provider,
      lastUpdatedIso: new Date().toISOString(),
      cached,
      endpointsCalled: [path],
    },
  };
}

export async function fetchPoolOhlcv(poolAddress: string): Promise<{
  candles: OhlcvCandle[];
  cached: boolean;
}> {
  const path = `/networks/solana/pools/${poolAddress}/ohlcv/hour?aggregate=1&limit=72`;
  const { data, cached } = await fetchJsonWithFallback<{
    data?: { attributes?: { ohlcv_list?: [number, number, number, number, number, number][] } };
  }>(path, OHLCV_TTL_MS);

  const list = data.data?.attributes?.ohlcv_list || [];
  const candles: OhlcvCandle[] = list
    .map(([ts, o, h, l, c, v]) => ({
      timestamp: Number(ts),
      open: Number(o),
      high: Number(h),
      low: Number(l),
      close: Number(c),
      volume: Number(v),
    }))
    .filter((c) => c.close > 0)
    .sort((a, b) => a.timestamp - b.timestamp);

  return { candles, cached };
}

export async function fetchSolPriceUsd(): Promise<number> {
  const key = 'sol_price_usd';
  const now = Date.now();
  const existing = cache.get(key);
  if (existing && existing.expiresAt > now) {
    return existing.data as number;
  }
  try {
    const res = await fetch(
      'https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd',
    );
    if (res.ok) {
      const body = (await res.json()) as { solana?: { usd?: number } };
      const price = body.solana?.usd;
      if (price && price > 0) {
        cache.set(key, { data: price, expiresAt: now + 120_000 });
        return price;
      }
    }
  } catch {
    // Fallback below
  }
  return 180;
}
