import type { WalletContext } from '../types';

declare global {
  interface Window {
    solana?: {
      isPhantom?: boolean;
      connect: () => Promise<{ publicKey: { toString: () => string } }>;
      disconnect?: () => Promise<void>;
    };
  }
}

const CUSTOM_RPC = (import.meta.env.VITE_SOLANA_RPC_URL || '').trim();
const RPC_ENDPOINTS = [
  ...(CUSTOM_RPC ? [CUSTOM_RPC] : []),
  'https://solana-rpc.publicnode.com',
  'https://solana.drpc.org',
  'https://api.mainnet-beta.solana.com',
];

const SOLANA_BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function isValidSolanaAddress(address: string): boolean {
  return SOLANA_BASE58_RE.test(address.trim());
}

async function rpcCall<T>(method: string, params: unknown[]): Promise<T> {
  let lastErr: Error | null = null;
  for (const endpoint of RPC_ENDPOINTS) {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      if (!res.ok) {
        lastErr = new Error(`Solana RPC HTTP ${res.status} (${endpoint})`);
        continue;
      }
      const json = (await res.json()) as { result?: T; error?: { message?: string } };
      if (json.error) {
        lastErr = new Error(json.error.message || 'Solana RPC error');
        continue;
      }
      return json.result as T;
    } catch (e) {
      lastErr = e instanceof Error ? e : new Error('Solana RPC network error');
    }
  }
  throw lastErr || new Error('All Solana RPC endpoints failed');
}

export async function readSolanaWallet(
  address: string,
  solPriceUsd: number,
  depositUsd: number,
  source: 'phantom' | 'manual',
): Promise<WalletContext> {
  const clean = address.trim();
  if (!isValidSolanaAddress(clean)) {
    throw new Error('Invalid Solana base58 public address.');
  }

  const balRes = await rpcCall<{ value: number }>('getBalance', [clean]);
  const solBalance = Number(((balRes?.value || 0) / 1e9).toFixed(4));

  let splTokenCount = 0;
  try {
    const tokRes = await rpcCall<{ value: unknown[] }>('getTokenAccountsByOwner', [
      clean,
      { programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' },
      { encoding: 'jsonParsed' },
    ]);
    splTokenCount = tokRes?.value?.length || 0;
  } catch {
    // Some public RPC nodes rate-limit getTokenAccountsByOwner; balance still succeeds.
  }

  const estimatedWalletUsd = Number((solBalance * solPriceUsd).toFixed(2));
  const allocationPct =
    estimatedWalletUsd > 0 ? Number(((depositUsd / estimatedWalletUsd) * 100).toFixed(1)) : 0;

  return {
    address: clean,
    solBalance,
    solPriceUsd,
    estimatedWalletUsd,
    splTokenCount,
    allocationPct,
    source,
  };
}

export async function connectInjectedSolanaWallet(): Promise<string> {
  if (!window.solana) {
    throw new Error('No Solana wallet extension (Phantom / Solflare) detected. Paste any Solana address instead.');
  }
  const resp = await window.solana.connect();
  return resp.publicKey.toString();
}
