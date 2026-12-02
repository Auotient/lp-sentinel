import React from 'react';
import type { PoolMode, ShockScenario } from '../types';
import { getRangeBounds } from '../lib/lpMath';

interface PayoffChartProps {
  scenarios: ShockScenario[];
  mode: PoolMode;
  rangeWidthPct: number;
  depositUsd: number;
}

export const PayoffChart: React.FC<PayoffChartProps> = ({
  scenarios,
  mode,
  rangeWidthPct,
  depositUsd,
}) => {
  if (scenarios.length === 0) return null;

  const W = 560;
  const H = 220;
  const padL = 56;
  const padR = 20;
  const padT = 18;
  const padB = 34;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const minMove = -50;
  const maxMove = 100;
  const allVals = scenarios.flatMap((s) => [s.netLpValueUsd, s.hodlValueUsd, depositUsd]);
  const minVal = Math.min(...allVals) * 0.92;
  const maxVal = Math.max(...allVals) * 1.06;
  const valSpan = Math.max(1, maxVal - minVal);

  const xOf = (movePct: number) => padL + ((movePct - minMove) / (maxMove - minMove)) * plotW;
  const yOf = (val: number) => padT + plotH - ((val - minVal) / valSpan) * plotH;

  const lpPath = scenarios
    .map((s, i) => `${i === 0 ? 'M' : 'L'} ${xOf(s.priceMovePct).toFixed(1)} ${yOf(s.netLpValueUsd).toFixed(1)}`)
    .join(' ');
  const hodlPath = scenarios
    .map((s, i) => `${i === 0 ? 'M' : 'L'} ${xOf(s.priceMovePct).toFixed(1)} ${yOf(s.hodlValueUsd).toFixed(1)}`)
    .join(' ');

  const { lower, upper } = getRangeBounds(rangeWidthPct);
  const lowerMove = Math.max(minMove, (lower - 1) * 100);
  const upperMove = Math.min(maxMove, (upper - 1) * 100);
  const bandX1 = xOf(lowerMove);
  const bandX2 = xOf(upperMove);

  const yTicks = [minVal, minVal + valSpan * 0.5, maxVal];

  return (
    <div className="chart-card">
      <div className="chart-head">
        <div>
          <h3>Net LP Value vs. HODL Payoff</h3>
          <p className="muted">Includes projected swap fees minus exact {mode === 'clmm' ? 'CLMM' : 'v2'} impermanent loss</p>
        </div>
        <div className="legend">
          <span className="legend-item">
            <i className="dot emerald" /> Net LP
          </span>
          <span className="legend-item">
            <i className="dot slate" /> HODL
          </span>
        </div>
      </div>

      <svg viewBox={`0 0 ${W} ${H}`} className="svg-chart" role="img" aria-label="LP vs HODL Payoff Curve">
        {/* CLMM active range band */}
        {mode === 'clmm' && (
          <rect
            x={bandX1}
            y={padT}
            width={Math.max(2, bandX2 - bandX1)}
            height={plotH}
            fill="rgba(16, 185, 129, 0.08)"
            stroke="rgba(16, 185, 129, 0.28)"
            strokeDasharray="4 3"
          />
        )}

        {/* Horizontal gridlines */}
        {yTicks.map((tick, idx) => {
          const y = yOf(tick);
          return (
            <g key={idx}>
              <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="rgba(148,163,184,0.14)" />
              <text x={padL - 8} y={y + 4} textAnchor="end" className="axis-label">
                ${Math.round(tick).toLocaleString()}
              </text>
            </g>
          );
        })}

        {/* 0% spot vertical line */}
        <line
          x1={xOf(0)}
          y1={padT}
          x2={xOf(0)}
          y2={padT + plotH}
          stroke="rgba(248, 250, 252, 0.24)"
          strokeDasharray="3 3"
        />

        {/* HODL dashed curve */}
        <path d={hodlPath} fill="none" stroke="#94a3b8" strokeWidth="2" strokeDasharray="5 4" />

        {/* Net LP solid curve */}
        <path d={lpPath} fill="none" stroke="#10b981" strokeWidth="2.6" />

        {/* Data points */}
        {scenarios.map((s) => (
          <g key={s.label}>
            <circle
              cx={xOf(s.priceMovePct)}
              cy={yOf(s.netLpValueUsd)}
              r="3.8"
              fill={s.netVsHodlUsd >= 0 ? '#10b981' : '#f43f5e'}
              stroke="#0b0f17"
              strokeWidth="1.4"
            />
            <text
              x={xOf(s.priceMovePct)}
              y={H - 10}
              textAnchor="middle"
              className="axis-label"
            >
              {s.priceMovePct > 0 ? `+${s.priceMovePct}%` : `${s.priceMovePct}%`}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
};
