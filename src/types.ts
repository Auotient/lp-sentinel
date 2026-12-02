export interface SolanaPool {
  id: string;
  address: string;
  name: string;
  dex: string;
  baseSymbol: string;
  quoteSymbol: string;
  baseTokenAddress: string;
  quoteTokenAddress: string;
  priceUsd: number;
  priceChange24h: number;
  priceChange1h: number;
  reserveUsd: number;
  volume24hUsd: number;
  buys24h: number;
  sells24h: number;
  poolCreatedAt: string | null;
  feeTierPct: number;
  /** Estimated gross annualized fee APR (%) = (volume24h * feeRate / reserveUsd) * 365 * 100 */
  grossFeeAprPct: number;
}

export interface OhlcvCandle {
  timestamp: number; // unix seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export type PoolMode = 'v2' | 'clmm';

export interface SimulationParams {
  depositUsd: number;
  horizonDays: number;
  mode: PoolMode;
  /** Symmetric range width in percent around entry price (e.g. 15 means -15% to +15%) for CLMM */
  rangeWidthPct: number;
  /** Pool swap fee rate in percent (e.g. 0.25 means 0.25%) */
  feeTierPct: number;
}

export interface ShockScenario {
  label: string;
  priceMovePct: number;
  endPriceRatio: number;
  ilPct: number;
  ilUsd: number;
  feeIncomeUsd: number;
  netLpValueUsd: number;
  hodlValueUsd: number;
  netVsHodlUsd: number;
  netReturnPct: number;
  inRange: boolean;
}

export type GuardrailSeverity = 'pass' | 'warn' | 'fail';

export interface RiskGuardrail {
  id: string;
  title: string;
  severity: GuardrailSeverity;
  metric: string;
  detail: string;
}

export interface RiskAssessment {
  /** 0 = safest, 100 = highest risk */
  riskScore: number;
  grade: 'LOW' | 'MODERATE' | 'ELEVATED' | 'CRITICAL';
  turnoverRatio: number;
  buyRatioPct: number;
  annualizedVolPct: number;
  maxHistoricalDrawdownPct: number;
  outOfRangeProbPct: number;
  capitalEfficiencyMultiplier: number;
  guardrails: RiskGuardrail[];
}

export interface WalletContext {
  address: string;
  solBalance: number;
  solPriceUsd: number;
  estimatedWalletUsd: number;
  splTokenCount: number;
  allocationPct: number;
  source: 'phantom' | 'manual';
}

export interface ApiTelemetry {
  provider: 'coingecko-pro' | 'coingecko-demo' | 'coingecko-public';
  lastUpdatedIso: string;
  cached: boolean;
  endpointsCalled: string[];
}
