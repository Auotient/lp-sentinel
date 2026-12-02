import { describe, expect, it } from 'vitest';
import {
  assessPoolRisk,
  clmmCapitalEfficiency,
  computeHistoricalMetrics,
  concentratedIL,
  constantProductIL,
  estimateOutOfRangeProbPct,
  simulateScenarios,
} from './lpMath';
import type { OhlcvCandle, SimulationParams, SolanaPool } from '../types';

describe('lpMath quantitative engine', () => {
  it('computes exact constant-product IL at benchmark ratios', () => {
    expect(constantProductIL(1)).toBeCloseTo(0, 6);
    // 2x price move => 2*sqrt(2)/3 - 1 = -0.057190958...
    expect(constantProductIL(2)).toBeCloseTo(-0.057191, 5);
    // 0.5x price move is symmetric with 2x
    expect(constantProductIL(0.5)).toBeCloseTo(-0.057191, 5);
    // 4x price move => 2*2/5 - 1 = -0.20
    expect(constantProductIL(4)).toBeCloseTo(-0.2, 6);
  });

  it('computes stricter concentrated IL than v2 and clamps outside range', () => {
    const v2 = constantProductIL(1.25);
    const clmm = concentratedIL(1.25, 1 / 1.3, 1.3);
    expect(clmm).toBeLessThan(v2);
    expect(concentratedIL(1, 0.8, 1.25)).toBeCloseTo(0, 6);

    // Out of range above upper bound should stay negative and finite
    const outUp = concentratedIL(2.0, 0.85, 1.15);
    expect(outUp).toBeLessThan(constantProductIL(2.0));
    expect(Number.isFinite(outUp)).toBe(true);
  });

  it('caps CLMM capital efficiency multiplier safely', () => {
    expect(clmmCapitalEfficiency(20)).toBeGreaterThan(5);
    expect(clmmCapitalEfficiency(2)).toBeLessThanOrEqual(12);
  });

  it('computes annualized volatility and max drawdown from OHLCV candles', () => {
    const candles: OhlcvCandle[] = [
      { timestamp: 1, open: 100, high: 102, low: 99, close: 100, volume: 10 },
      { timestamp: 2, open: 100, high: 112, low: 100, close: 110, volume: 12 },
      { timestamp: 3, open: 110, high: 110, low: 85, close: 88, volume: 15 },
      { timestamp: 4, open: 88, high: 95, low: 88, close: 94, volume: 11 },
    ];
    const metrics = computeHistoricalMetrics(candles);
    expect(metrics.maxDrawdownPct).toBeCloseTo(20.0, 1);
    expect(metrics.annualizedVolPct).toBeGreaterThan(50);
  });

  it('flags thin liquidity and tight CLMM out-of-range risk accurately', () => {
    const riskyPool: SolanaPool = {
      id: 'solana_test',
      address: 'TestPoolAddress1111111111111111111111111111',
      name: 'MEME / SOL',
      dex: 'raydium',
      baseSymbol: 'MEME',
      quoteSymbol: 'SOL',
      baseTokenAddress: 'Base111',
      quoteTokenAddress: 'So11111111111111111111111111111111111111112',
      priceUsd: 0.05,
      priceChange24h: -18,
      priceChange1h: -4,
      reserveUsd: 45_000,
      volume24hUsd: 600_000,
      buys24h: 120,
      sells24h: 380,
      poolCreatedAt: null,
      feeTierPct: 0.25,
      grossFeeAprPct: 1200,
    };

    const params: SimulationParams = {
      depositUsd: 2000,
      horizonDays: 30,
      mode: 'clmm',
      rangeWidthPct: 8,
      feeTierPct: 0.25,
    };

    const candles: OhlcvCandle[] = Array.from({ length: 24 }, (_, i) => ({
      timestamp: 1700000000 + i * 3600,
      open: 1,
      high: 1.05,
      low: 0.95,
      close: i % 2 === 0 ? 1.04 : 0.96,
      volume: 1000,
    }));

    const scenarios = simulateScenarios(riskyPool, params, 160);
    const assessment = assessPoolRisk(riskyPool, params, candles, scenarios);

    expect(assessment.riskScore).toBeGreaterThanOrEqual(70);
    expect(assessment.guardrails.some((g) => g.id === 'liquidity' && g.severity === 'fail')).toBe(true);
    expect(assessment.guardrails.some((g) => g.id === 'range' && g.severity === 'fail')).toBe(true);
    expect(estimateOutOfRangeProbPct(160, 8, 30)).toBeGreaterThan(65);
  });
});
