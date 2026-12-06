import type {
  OhlcvCandle,
  RiskAssessment,
  RiskGuardrail,
  ShockScenario,
  SimulationParams,
  SolanaPool,
} from '../types';

/**
 * Exact constant-product (Uniswap v2 / Raydium AMM v4) impermanent loss fraction.
 * Returns a negative number or 0 (e.g. -0.05719 for a 2x price move).
 */
export function constantProductIL(priceRatio: number): number {
  if (priceRatio <= 0 || !Number.isFinite(priceRatio)) {
    throw new Error('priceRatio must be a positive finite number');
  }
  return (2 * Math.sqrt(priceRatio)) / (1 + priceRatio) - 1;
}

/**
 * Exact concentrated liquidity (CLMM / Raydium CLMM / Orca Whirlpool) impermanent loss
 * for a symmetric position opened at P0 = 1 with range [Pa, Pb] where Pa < 1 < Pb.
 *
 * Derivation (standard Uniswap v3 / Orca Whirlpool closed form):
 * - Initial value V0 = x0 * P0 + y0 = 2 - sqrt(Pa) - 1/sqrt(Pb) (for L = 1, P0 = 1)
 * - HODL value at P: V_hodl(P) = (1 - 1/sqrt(Pb)) * P + (1 - sqrt(Pa))
 * - LP value at P:
 *   - If P <= Pa: all base token, V_lp(P) = (1/sqrt(Pa) - 1/sqrt(Pb)) * P
 *   - If P >= Pb: all quote token, V_lp(P) = sqrt(Pb) - sqrt(Pa)
 *   - If Pa < P < Pb: V_lp(P) = 2*sqrt(P) - sqrt(Pa) - P/sqrt(Pb)
 * - IL = V_lp(P) / V_hodl(P) - 1
 */
export function concentratedIL(priceRatio: number, lowerRatio: number, upperRatio: number): number {
  if (priceRatio <= 0 || lowerRatio <= 0 || upperRatio <= lowerRatio) {
    throw new Error('Invalid price ratio or CLMM bounds');
  }
  const sqrtP = Math.sqrt(priceRatio);
  const sqrtPa = Math.sqrt(lowerRatio);
  const sqrtPb = Math.sqrt(upperRatio);

  // Initial token amounts for L = 1 at P0 = 1
  const x0 = 1 - 1 / sqrtPb;
  const y0 = 1 - sqrtPa;
  const hodlValue = x0 * priceRatio + y0;

  let lpValue: number;
  if (priceRatio <= lowerRatio) {
    const xOut = 1 / sqrtPa - 1 / sqrtPb;
    lpValue = xOut * priceRatio;
  } else if (priceRatio >= upperRatio) {
    lpValue = sqrtPb - sqrtPa;
  } else {
    lpValue = 2 * sqrtP - sqrtPa - priceRatio / sqrtPb;
  }

  return lpValue / hodlValue - 1;
}

/**
 * Capital efficiency multiplier for a concentrated range [Pa, Pb] relative to full-range v2.
 * For symmetric range [1/(1+w), 1+w], multiplier ≈ 1 / (1 - sqrt(Pa)).
 * Capped conservatively at 12x to avoid misleading fee extrapolation on ultra-tight ranges.
 */
export function clmmCapitalEfficiency(rangeWidthPct: number): number {
  const clamped = Math.max(2, Math.min(90, rangeWidthPct));
  const lower = 1 / (1 + clamped / 100);
  const mult = 1 / (1 - Math.sqrt(lower));
  return Math.min(12, Math.max(1, mult));
}

export function getRangeBounds(rangeWidthPct: number): { lower: number; upper: number } {
  const w = Math.max(2, Math.min(90, rangeWidthPct)) / 100;
  return {
    lower: 1 / (1 + w),
    upper: 1 + w,
  };
}

/**
 * Compute annualized realized volatility (%) and max peak-to-trough drawdown (%)
 * from hourly OHLCV candles returned by CoinGecko.
 */
export function computeHistoricalMetrics(candles: OhlcvCandle[]): {
  annualizedVolPct: number;
  maxDrawdownPct: number;
} {
  if (candles.length < 3) {
    return { annualizedVolPct: 75, maxDrawdownPct: 12 };
  }
  const sorted = [...candles].sort((a, b) => a.timestamp - b.timestamp);
  const returns: number[] = [];
  let peak = sorted[0].close;
  let maxDd = 0;

  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1].close;
    const curr = sorted[i].close;
    if (prev > 0 && curr > 0) {
      returns.push(Math.log(curr / prev));
    }
    if (curr > peak) peak = curr;
    if (peak > 0) {
      const dd = ((peak - curr) / peak) * 100;
      if (dd > maxDd) maxDd = dd;
    }
  }

  if (returns.length < 2) {
    return { annualizedVolPct: 75, maxDrawdownPct: maxDd };
  }

  const mean = returns.reduce((acc, v) => acc + v, 0) / returns.length;
  const variance =
    returns.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / (returns.length - 1);
  const hourlyStd = Math.sqrt(variance);
  // Annualize hourly log-returns: sqrt(24 * 365) = sqrt(8760)
  const annualizedVolPct = Math.min(400, hourlyStd * Math.sqrt(8760) * 100);
  return {
    annualizedVolPct: Number(annualizedVolPct.toFixed(1)),
    maxDrawdownPct: Number(maxDd.toFixed(2)),
  };
}

/**
 * Approximate probability (%) that price exits a symmetric CLMM band within horizonDays
 * given annualized volatility, using first-passage normal scaling.
 */
export function estimateOutOfRangeProbPct(
  annualizedVolPct: number,
  rangeWidthPct: number,
  horizonDays: number,
): number {
  if (annualizedVolPct <= 0 || horizonDays <= 0) return 0;
  const horizonSigma = (annualizedVolPct / 100) * Math.sqrt(horizonDays / 365);
  const logBarrier = Math.log(1 + Math.max(2, rangeWidthPct) / 100);
  if (horizonSigma <= 0) return 0;
  const z = logBarrier / horizonSigma;
  // Standard normal tail approximation for two-sided exit (erfc(z / sqrt(2)))
  const probOneSide = 0.5 * erfc(z / Math.SQRT2);
  // Reflection principle gives ~2x single-barrier touch probability, clamped to [1, 99]
  const touchProb = Math.min(0.99, Math.max(0.01, 2.2 * probOneSide));
  return Math.round(touchProb * 100);
}

function erfc(x: number): number {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const ans =
    t *
    Math.exp(
      -z * z -
        1.26551223 +
        t *
          (1.00002368 +
            t *
              (0.37409196 +
                t *
                  (0.09678418 +
                    t *
                      (-0.18628806 +
                        t *
                          (0.27886807 +
                            t *
                              (-1.13520398 +
                                t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))),
    );
  return x >= 0 ? ans : 2 - ans;
}

/**
 * Run deterministic stress scenarios across price shocks for a Solana pool.
 */
export function simulateScenarios(
  pool: SolanaPool,
  params: SimulationParams,
  annualizedVolPct: number,
): ShockScenario[] {
  const shocks = [
    { label: 'Crash -50%', movePct: -50 },
    { label: 'Drawdown -25%', movePct: -25 },
    { label: 'Dip -10%', movePct: -10 },
    { label: 'Sideways 0%', movePct: 0 },
    { label: 'Rally +25%', movePct: 25 },
    { label: 'Breakout +50%', movePct: 50 },
    { label: '2x Move +100%', movePct: 100 },
  ];

  const { lower, upper } = getRangeBounds(params.rangeWidthPct);
  const effMult = params.mode === 'clmm' ? clmmCapitalEfficiency(params.rangeWidthPct) : 1;

  // Base daily fee rate from live pool volume/reserve ratio
  const effectiveReserve = Math.max(pool.reserveUsd, 10_000);
  const dailyFeeRate = (pool.volume24hUsd * (params.feeTierPct / 100)) / effectiveReserve;
  // Cap extrapolated base daily fee rate at 1.5%/day to avoid meme-spike illusions
  const conservativeDailyFee = Math.min(0.015, dailyFeeRate);

  const outProb =
    params.mode === 'clmm'
      ? estimateOutOfRangeProbPct(annualizedVolPct, params.rangeWidthPct, params.horizonDays) / 100
      : 0;
  // Expected in-range time factor (when out of range, CLMM earns 0 fees)
  const inRangeTimeFactor = params.mode === 'clmm' ? Math.max(0.2, 1 - 0.65 * outProb) : 1;

  return shocks.map(({ label, movePct }) => {
    const ratio = 1 + movePct / 100;
    const inRange = params.mode === 'v2' ? true : ratio >= lower && ratio <= upper;
    const ilFrac =
      params.mode === 'v2' ? constantProductIL(ratio) : concentratedIL(ratio, lower, upper);

    // 50/50 initial HODL value for v2, or exact CLMM initial asset mix
    let hodlValueUsd: number;
    if (params.mode === 'v2') {
      hodlValueUsd = params.depositUsd * (0.5 * ratio + 0.5);
    } else {
      const sqrtPa = Math.sqrt(lower);
      const sqrtPb = Math.sqrt(upper);
      const x0 = 1 - 1 / sqrtPb;
      const y0 = 1 - sqrtPa;
      const baseWeight = x0 / (x0 + y0);
      const quoteWeight = y0 / (x0 + y0);
      hodlValueUsd = params.depositUsd * (baseWeight * ratio + quoteWeight);
    }

    const lpWithoutFees = hodlValueUsd * (1 + ilFrac);
    const ilUsd = lpWithoutFees - hodlValueUsd;
    // If shock pushes position outside CLMM range, assume only partial horizon earned fees
    const shockInRangeFactor = inRange ? inRangeTimeFactor : inRangeTimeFactor * 0.45;
    const feeIncomeUsd =
      params.depositUsd * conservativeDailyFee * effMult * params.horizonDays * shockInRangeFactor;
    const netLpValueUsd = lpWithoutFees + feeIncomeUsd;
    const netVsHodlUsd = netLpValueUsd - hodlValueUsd;
    const netReturnPct = ((netLpValueUsd - params.depositUsd) / params.depositUsd) * 100;

    return {
      label,
      priceMovePct: movePct,
      endPriceRatio: ratio,
      ilPct: Number((ilFrac * 100).toFixed(2)),
      ilUsd: Number(ilUsd.toFixed(2)),
      feeIncomeUsd: Number(feeIncomeUsd.toFixed(2)),
      netLpValueUsd: Number(netLpValueUsd.toFixed(2)),
      hodlValueUsd: Number(hodlValueUsd.toFixed(2)),
      netVsHodlUsd: Number(netVsHodlUsd.toFixed(2)),
      netReturnPct: Number(netReturnPct.toFixed(2)),
      inRange,
    };
  });
}

/**
 * Generate an auditable, deterministic Risk Score (0-100) and pre-entry guardrails.
 */
export function assessPoolRisk(
  pool: SolanaPool,
  params: SimulationParams,
  candles: OhlcvCandle[],
  scenarios: ShockScenario[],
): RiskAssessment {
  const { annualizedVolPct, maxDrawdownPct } = computeHistoricalMetrics(candles);
  const turnoverRatio = pool.reserveUsd > 0 ? pool.volume24hUsd / pool.reserveUsd : 0;
  const totalTxns = pool.buys24h + pool.sells24h;
  const buyRatioPct = totalTxns > 0 ? (pool.buys24h / totalTxns) * 100 : 50;
  const outOfRangeProbPct =
    params.mode === 'clmm'
      ? estimateOutOfRangeProbPct(annualizedVolPct, params.rangeWidthPct, params.horizonDays)
      : 0;
  const capitalEfficiencyMultiplier =
    params.mode === 'clmm' ? Number(clmmCapitalEfficiency(params.rangeWidthPct).toFixed(2)) : 1;

  const guardrails: RiskGuardrail[] = [];
  let score = 18; // baseline smart-contract + market risk

  // 1. Liquidity Depth Guardrail
  if (pool.reserveUsd < 100_000) {
    score += 28;
    guardrails.push({
      id: 'liquidity',
      title: 'Thin Pool Liquidity',
      severity: 'fail',
      metric: `$${formatCompact(pool.reserveUsd)} TVL`,
      detail: 'Pool reserves below $100k expose LPs to severe slippage and single-whale manipulation.',
    });
  } else if (pool.reserveUsd < 500_000) {
    score += 12;
    guardrails.push({
      id: 'liquidity',
      title: 'Moderate Liquidity Depth',
      severity: 'warn',
      metric: `$${formatCompact(pool.reserveUsd)} TVL`,
      detail: 'Reserves are between $100k and $500k. Keep position size under 1% of pool TVL.',
    });
  } else {
    guardrails.push({
      id: 'liquidity',
      title: 'Institutional Liquidity Depth',
      severity: 'pass',
      metric: `$${formatCompact(pool.reserveUsd)} TVL`,
      detail: 'Deep pool reserves absorb routine Solana DEX order flow with lower manipulation risk.',
    });
  }

  // 2. Volume / TVL Turnover Anomaly Check
  if (turnoverRatio > 8) {
    score += 18;
    guardrails.push({
      id: 'turnover',
      title: 'Elevated Vol/TVL Spike',
      severity: 'warn',
      metric: `${turnoverRatio.toFixed(2)}x daily`,
      detail: 'Headline APR is likely inflated by transient event volume or bot churn; fees may mean-revert fast.',
    });
  } else if (turnoverRatio < 0.08) {
    score += 14;
    guardrails.push({
      id: 'turnover',
      title: 'Low Fee Turnover',
      severity: 'warn',
      metric: `${turnoverRatio.toFixed(2)}x daily`,
      detail: 'Low volume relative to TVL means fee income may not offset impermanent loss.',
    });
  } else {
    guardrails.push({
      id: 'turnover',
      title: 'Healthy Fee Turnover',
      severity: 'pass',
      metric: `${turnoverRatio.toFixed(2)}x daily`,
      detail: 'Organic daily volume-to-TVL ratio supports sustainable swap fee accrual.',
    });
  }

  // 3. Order Flow Imbalance Check
  if (buyRatioPct < 38 || buyRatioPct > 68) {
    score += 10;
    guardrails.push({
      id: 'orderflow',
      title: 'One-Sided Order Flow',
      severity: 'warn',
      metric: `${buyRatioPct.toFixed(0)}% buys / ${(100 - buyRatioPct).toFixed(0)}% sells`,
      detail: 'Directional flow increases adverse selection (LVR) against passive LPs.',
    });
  } else {
    guardrails.push({
      id: 'orderflow',
      title: 'Balanced Two-Way Flow',
      severity: 'pass',
      metric: `${buyRatioPct.toFixed(0)}% buys / ${(100 - buyRatioPct).toFixed(0)}% sells`,
      detail: 'Two-sided swap activity maximizes fee capture with lower directional inventory bleed.',
    });
  }

  // 4. Realized Volatility & CLMM Out-of-Range Check
  if (params.mode === 'clmm' && outOfRangeProbPct >= 65) {
    score += 22;
    guardrails.push({
      id: 'range',
      title: 'High Out-of-Range Probability',
      severity: 'fail',
      metric: `${outOfRangeProbPct}% exit risk (${params.horizonDays}d)`,
      detail: `±${params.rangeWidthPct}% band is tight for ${annualizedVolPct}% annualized vol. Widen range or shorten rebalance cycle.`,
    });
  } else if (params.mode === 'clmm' && outOfRangeProbPct >= 40) {
    score += 10;
    guardrails.push({
      id: 'range',
      title: 'Active Rebalance Required',
      severity: 'warn',
      metric: `${outOfRangeProbPct}% exit risk (${params.horizonDays}d)`,
      detail: `Moderate probability of leaving ±${params.rangeWidthPct}% band; set automated alerts.`,
    });
  } else {
    guardrails.push({
      id: 'range',
      title: params.mode === 'v2' ? 'Full-Range Coverage' : 'Well-Buffered CLMM Range',
      severity: 'pass',
      metric:
        params.mode === 'v2'
          ? '0% out-of-range'
          : `${outOfRangeProbPct}% exit risk (${params.horizonDays}d)`,
      detail:
        params.mode === 'v2'
          ? 'Constant-product curve stays active at all prices with lower fee concentration.'
          : 'Selected CLMM bounds comfortably absorb typical realized volatility.',
    });
  }

  // 5. -25% Drawdown Net Yield Stress Check
  const dd25 = scenarios.find((s) => s.priceMovePct === -25);
  if (dd25 && dd25.netVsHodlUsd < 0) {
    score += 10;
    guardrails.push({
      id: 'stress25',
      title: 'Underperforms HODL on -25% Drop',
      severity: 'warn',
      metric: `${dd25.netVsHodlUsd >= 0 ? '+' : ''}$${dd25.netVsHodlUsd.toFixed(0)} vs HODL`,
      detail: `Projected ${params.horizonDays}d fees ($${dd25.feeIncomeUsd.toFixed(0)}) do not cover IL ($${Math.abs(dd25.ilUsd).toFixed(0)}) on a 25% drawdown.`,
    });
  } else if (dd25) {
    guardrails.push({
      id: 'stress25',
      title: 'Fee Buffer Covers -25% IL',
      severity: 'pass',
      metric: `+$${dd25.netVsHodlUsd.toFixed(0)} vs HODL`,
      detail: `Projected ${params.horizonDays}d fees exceed impermanent loss under a -25% shock.`,
    });
  }

  const riskScore = Math.min(100, Math.max(5, Math.round(score)));
  const grade: RiskAssessment['grade'] =
    riskScore >= 75 ? 'CRITICAL' : riskScore >= 55 ? 'ELEVATED' : riskScore >= 35 ? 'MODERATE' : 'LOW';

  return {
    riskScore,
    grade,
    turnoverRatio: Number(turnoverRatio.toFixed(2)),
    buyRatioPct: Number(buyRatioPct.toFixed(1)),
    annualizedVolPct,
    maxHistoricalDrawdownPct: maxDrawdownPct,
    outOfRangeProbPct,
    capitalEfficiencyMultiplier,
    guardrails,
  };
}

/**
 * Estimate how many days of projected swap fees are required to recover
 * impermanent loss from a -25% drawdown shock. Returns null if fees are zero.
 */
export function estimateBreakevenDays25(scenarios: ShockScenario[], horizonDays: number): number | null {
  const dd25 = scenarios.find((s) => s.priceMovePct === -25);
  if (!dd25 || dd25.feeIncomeUsd <= 0 || horizonDays <= 0) return null;
  const dailyFee = dd25.feeIncomeUsd / horizonDays;
  if (dailyFee <= 0) return null;
  return Number((Math.abs(dd25.ilUsd) / dailyFee).toFixed(1));
}

export function formatCompact(n: number): string {
  if (!Number.isFinite(n)) return '0';
  if (Math.abs(n) >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (Math.abs(n) >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toFixed(2);
}
