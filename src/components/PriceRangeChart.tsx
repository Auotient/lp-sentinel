import React from 'react';
import type { OhlcvCandle, PoolMode } from '../types';
import { getRangeBounds } from '../lib/lpMath';

interface PriceRangeChartProps {
  candles: OhlcvCandle[];
  currentPrice: number;
  mode: PoolMode;
  rangeWidthPct: number;
  baseSymbol: string;
  loading: boolean;
}

export const PriceRangeChart: React.FC<PriceRangeChartProps> = ({
  candles,
  currentPrice,
  mode,
  rangeWidthPct,
  baseSymbol,
  loading,
}) => {
  const W = 560;
  const H = 220;
  const padL = 62;
  const padR = 18;
  const padT = 18;
  const padB = 34;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const { lower, upper } = getRangeBounds(rangeWidthPct);
  const lowerPrice = currentPrice * lower;
  const upperPrice = currentPrice * upper;

  const closes = candles.map((c) => c.close);
  const priceSeries = closes.length >= 2 ? closes : [currentPrice * 0.98, currentPrice];
  const minP = Math.min(...priceSeries, mode === 'clmm' ? lowerPrice * 0.98 : currentPrice * 0.95);
  const maxP = Math.max(...priceSeries, mode === 'clmm' ? upperPrice * 1.02 : currentPrice * 1.05);
  const span = Math.max(1e-9, maxP - minP);

  const xOf = (idx: number) =>
    padL + (priceSeries.length <= 1 ? 0 : (idx / (priceSeries.length - 1)) * plotW);
  const yOf = (p: number) => padT + plotH - ((p - minP) / span) * plotH;

  const path = priceSeries
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xOf(i).toFixed(1)} ${yOf(p).toFixed(1)}`)
    .join(' ');

  const formatPx = (p: number) => {
    if (p >= 100) return `$${p.toFixed(1)}`;
    if (p >= 1) return `$${p.toFixed(3)}`;
    if (p >= 0.01) return `$${p.toFixed(4)}`;
    return `$${p.toExponential(2)}`;
  };

  const outOfRangeCount =
    mode === 'clmm'
      ? priceSeries.filter((p) => p < lowerPrice || p > upperPrice).length
      : 0;
  const inRangeHistPct =
    priceSeries.length > 0 ? Math.round(((priceSeries.length - outOfRangeCount) / priceSeries.length) * 100) : 100;

  return (
    <div className="chart-card">
      <div className="chart-head">
        <div>
          <h3>72h Realized Price vs. {mode === 'clmm' ? `±${rangeWidthPct}% CLMM Band` : 'Full Range'}</h3>
          <p className="muted">
            {loading
              ? 'Loading CoinGecko hourly OHLCV candles…'
              : `${candles.length || 0} hourly candles · ${inRangeHistPct}% of last 72h inside band`}
          </p>
        </div>
        <span className="pill subtle">{baseSymbol} / USD</span>
      </div>

      <svg viewBox={`0 0 ${W} ${H}`} className="svg-chart" role="img" aria-label="72h OHLCV Price Chart">
        {mode === 'clmm' && (
          <>
            <rect
              x={padL}
              y={yOf(upperPrice)}
              width={plotW}
              height={Math.max(2, yOf(lowerPrice) - yOf(upperPrice))}
              fill="rgba(56, 189, 248, 0.08)"
            />
            <line
              x1={padL}
              y1={yOf(upperPrice)}
              x2={W - padR}
              y2={yOf(upperPrice)}
              stroke="#38bdf8"
              strokeWidth="1.2"
              strokeDasharray="4 3"
            />
            <line
              x1={padL}
              y1={yOf(lowerPrice)}
              x2={W - padR}
              y2={yOf(lowerPrice)}
              stroke="#38bdf8"
              strokeWidth="1.2"
              strokeDasharray="4 3"
            />
          </>
        )}

        {[minP, (minP + maxP) / 2, maxP].map((tick, idx) => {
          const y = yOf(tick);
          return (
            <g key={idx}>
              <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="rgba(148,163,184,0.12)" />
              <text x={padL - 8} y={y + 4} textAnchor="end" className="axis-label">
                {formatPx(tick)}
              </text>
            </g>
          );
        })}

        <path d={path} fill="none" stroke="#38bdf8" strokeWidth="2.4" />

        <text x={padL} y={H - 10} className="axis-label">
          72h ago
        </text>
        <text x={W - padR} y={H - 10} textAnchor="end" className="axis-label">
          Now ({formatPx(currentPrice)})
        </text>
      </svg>
    </div>
  );
};
