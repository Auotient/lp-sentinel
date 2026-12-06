import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import type {
  ApiTelemetry,
  OhlcvCandle,
  PoolMode,
  SimulationParams,
  SolanaPool,
  WalletContext,
} from './types';
import { fetchPoolOhlcv, fetchSolanaPools, fetchSolPriceUsd } from './lib/coingecko';
import {
  assessPoolRisk,
  computeHistoricalMetrics,
  estimateBreakevenDays25,
  formatCompact,
  simulateScenarios,
} from './lib/lpMath';
import { connectInjectedSolanaWallet, readSolanaWallet } from './lib/solana';
import { PayoffChart } from './components/PayoffChart';
import { PriceRangeChart } from './components/PriceRangeChart';

export default function App() {
  const [feed, setFeed] = useState<'trending' | 'top'>('trending');
  const [pools, setPools] = useState<SolanaPool[]>([]);
  const [selectedPoolId, setSelectedPoolId] = useState<string>('');
  const [search, setSearch] = useState('');
  const [loadingPools, setLoadingPools] = useState(true);
  const [poolError, setPoolError] = useState<string | null>(null);
  const [telemetry, setTelemetry] = useState<ApiTelemetry | null>(null);

  const [candles, setCandles] = useState<OhlcvCandle[]>([]);
  const [loadingCandles, setLoadingCandles] = useState(false);

  const [params, setParams] = useState<SimulationParams>({
    depositUsd: 2500,
    horizonDays: 30,
    mode: 'clmm',
    rangeWidthPct: 20,
    feeTierPct: 0.25,
  });

  const [walletInput, setWalletInput] = useState('');
  const [walletCtx, setWalletCtx] = useState<WalletContext | null>(null);
  const [walletLoading, setWalletLoading] = useState(false);
  const [walletError, setWalletError] = useState<string | null>(null);
  const [copiedMemo, setCopiedMemo] = useState(false);

  const loadPools = async (targetFeed: 'trending' | 'top') => {
    setLoadingPools(true);
    setPoolError(null);
    try {
      const { pools: fetched, telemetry: tel } = await fetchSolanaPools(targetFeed);
      setPools(fetched);
      setTelemetry(tel);
      if (fetched.length > 0) {
        setSelectedPoolId((prev) =>
          fetched.some((p) => p.id === prev) ? prev : fetched[0].id,
        );
      }
    } catch (e) {
      setPoolError(e instanceof Error ? e.message : 'Failed to load Solana pools');
    } finally {
      setLoadingPools(false);
    }
  };

  useEffect(() => {
    void loadPools(feed);
  }, [feed]);

  const filteredPools = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return pools;
    return pools.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.dex.toLowerCase().includes(q) ||
        p.address.toLowerCase().includes(q),
    );
  }, [pools, search]);

  const selectedPool = useMemo(
    () => pools.find((p) => p.id === selectedPoolId) || filteredPools[0] || null,
    [pools, filteredPools, selectedPoolId],
  );

  // Sync pool fee tier when user selects a different pool
  useEffect(() => {
    if (!selectedPool) return;
    setParams((prev) => ({ ...prev, feeTierPct: selectedPool.feeTierPct }));
    let cancelled = false;
    setLoadingCandles(true);
    fetchPoolOhlcv(selectedPool.address)
      .then(({ candles: c }) => {
        if (!cancelled) setCandles(c);
      })
      .catch(() => {
        if (!cancelled) setCandles([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingCandles(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedPool?.id]);

  // Recalculate wallet allocation percentage when deposit changes
  useEffect(() => {
    if (!walletCtx) return;
    const alloc =
      walletCtx.estimatedWalletUsd > 0
        ? Number(((params.depositUsd / walletCtx.estimatedWalletUsd) * 100).toFixed(1))
        : 0;
    if (alloc !== walletCtx.allocationPct) {
      setWalletCtx((prev) => (prev ? { ...prev, allocationPct: alloc } : null));
    }
  }, [params.depositUsd, walletCtx?.estimatedWalletUsd]);

  const histMetrics = useMemo(() => computeHistoricalMetrics(candles), [candles]);

  const scenarios = useMemo(() => {
    if (!selectedPool) return [];
    return simulateScenarios(selectedPool, params, histMetrics.annualizedVolPct);
  }, [selectedPool, params, histMetrics.annualizedVolPct]);

  const risk = useMemo(() => {
    if (!selectedPool) return null;
    return assessPoolRisk(selectedPool, params, candles, scenarios);
  }, [selectedPool, params, candles, scenarios]);

  const breakevenDays = useMemo(
    () => estimateBreakevenDays25(scenarios, params.horizonDays),
    [scenarios, params.horizonDays],
  );

  const handleWalletLookup = async (address?: string, source: 'phantom' | 'manual' = 'manual') => {
    setWalletError(null);
    setWalletLoading(true);
    try {
      const target = address || walletInput;
      const solPrice = await fetchSolPriceUsd();
      const ctx = await readSolanaWallet(target, solPrice, params.depositUsd, source);
      setWalletCtx(ctx);
      setWalletInput(ctx.address);
    } catch (e) {
      setWalletError(e instanceof Error ? e.message : 'Wallet lookup failed');
    } finally {
      setWalletLoading(false);
    }
  };

  const handlePhantomConnect = async () => {
    setWalletError(null);
    try {
      const addr = await connectInjectedSolanaWallet();
      await handleWalletLookup(addr, 'phantom');
    } catch (e) {
      setWalletError(e instanceof Error ? e.message : 'Wallet connection failed');
    }
  };

  const exportRiskMemo = () => {
    if (!selectedPool || !risk) return;
    const lines = [
      `# LP Sentinel Risk Memo — ${selectedPool.name} (${selectedPool.dex})`,
      `Generated: ${new Date().toISOString()}`,
      `Pool Address: ${selectedPool.address}`,
      `Data Source: CoinGecko Solana On-Chain API (${telemetry?.provider || 'coingecko-public'})`,
      '',
      `## Position Parameters`,
      `- Deposit: $${params.depositUsd.toLocaleString()}`,
      `- Mode: ${params.mode === 'clmm' ? `CLMM (±${params.rangeWidthPct}% range)` : 'Constant Product (v2 Full Range)'}`,
      `- Horizon: ${params.horizonDays} days | Fee Tier: ${params.feeTierPct}%`,
      '',
      `## Risk Summary`,
      `- Composite Risk Score: ${risk.riskScore}/100 (${risk.grade})`,
      `- Pool TVL: $${formatCompact(selectedPool.reserveUsd)} | 24h Vol: $${formatCompact(selectedPool.volume24hUsd)} (${risk.turnoverRatio}x turnover)`,
      `- 72h Realized Annualized Vol: ${risk.annualizedVolPct}% | Max 72h Drawdown: ${risk.maxHistoricalDrawdownPct}%`,
      `- CLMM Out-of-Range Risk (${params.horizonDays}d): ${risk.outOfRangeProbPct}%`,
      '',
      `## Guardrails`,
      ...risk.guardrails.map((g) => `- [${g.severity.toUpperCase()}] ${g.title} (${g.metric}): ${g.detail}`),
      '',
      `## Stress Scenarios`,
      `| Scenario | IL % | Est. Fees | Net LP Value | HODL Value | Net vs HODL |`,
      `|---|---:|---:|---:|---:|---:|`,
      ...scenarios.map(
        (s) =>
          `| ${s.label} | ${s.ilPct}% | $${s.feeIncomeUsd.toFixed(2)} | $${s.netLpValueUsd.toFixed(2)} | $${s.hodlValueUsd.toFixed(2)} | ${s.netVsHodlUsd >= 0 ? '+' : ''}$${s.netVsHodlUsd.toFixed(2)} |`,
      ),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `lp-sentinel-${selectedPool.baseSymbol.toLowerCase()}-${selectedPool.quoteSymbol.toLowerCase()}.md`;
    a.click();
    URL.revokeObjectURL(url);
    setCopiedMemo(true);
    setTimeout(() => setCopiedMemo(false), 2200);
  };

  return (
    <div className="app-shell">
      {/* Top Bar */}
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">
            <Activity size={18} />
          </div>
          <div>
            <h1>LP Sentinel</h1>
            <p className="subtitle">Solana DEX LP Risk, Impermanent Loss &amp; Real-Yield Stress-Tester</p>
          </div>
        </div>

        <div className="topbar-right">
          <div className="wallet-bar">
            <Wallet size={15} className="muted-icon" />
            <input
              type="text"
              value={walletInput}
              onChange={(e) => setWalletInput(e.target.value)}
              placeholder="Paste Solana address for sizing…"
              className="wallet-input"
            />
            <button
              className="btn secondary"
              onClick={() => handleWalletLookup()}
              disabled={walletLoading || !walletInput.trim()}
            >
              {walletLoading ? 'Reading…' : 'Check RPC'}
            </button>
            <button className="btn primary" onClick={handlePhantomConnect}>
              Connect Wallet
            </button>
          </div>

          <div className="api-badge" title="CoinGecko Solana On-Chain API">
            <span className="live-dot" />
            <span>
              {telemetry?.provider === 'coingecko-pro'
                ? 'CoinGecko Pro API'
                : telemetry?.provider === 'coingecko-demo'
                  ? 'CoinGecko Demo API'
                  : 'CoinGecko On-Chain API'}
            </span>
          </div>
        </div>
      </header>

      {/* Optional Wallet Sizing Banner */}
      {(walletCtx || walletError) && (
        <div className={`wallet-banner ${walletError ? 'error' : ''}`}>
          {walletError ? (
            <span>
              <AlertTriangle size={14} /> {walletError}
            </span>
          ) : (
            walletCtx && (
              <>
                <span>
                  <strong>Solana Mainnet Wallet:</strong> {walletCtx.address.slice(0, 6)}…
                  {walletCtx.address.slice(-6)} · <strong>{walletCtx.solBalance} SOL</strong> (≈$
                  {walletCtx.estimatedWalletUsd.toLocaleString()} @ ${walletCtx.solPriceUsd}/SOL) ·{' '}
                  {walletCtx.splTokenCount} SPL token accounts
                </span>
                <span
                  className={`pill ${
                    walletCtx.allocationPct > 35
                      ? 'fail'
                      : walletCtx.allocationPct > 20
                        ? 'warn'
                        : 'pass'
                  }`}
                >
                  LP Size = {walletCtx.allocationPct}% of SOL Balance
                  {walletCtx.allocationPct > 35 ? ' (High Concentration)' : ' (Sized)'}
                </span>
              </>
            )
          )}
        </div>
      )}

      {/* Main Split Workspace */}
      <div className="workspace">
        {/* Left Sidebar: Live Solana Pools */}
        <aside className="sidebar">
          <div className="sidebar-controls">
            <div className="segmented">
              <button
                className={feed === 'trending' ? 'active' : ''}
                onClick={() => setFeed('trending')}
              >
                Trending Pools
              </button>
              <button className={feed === 'top' ? 'active' : ''} onClick={() => setFeed('top')}>
                Top 24h Vol
              </button>
            </div>
            <div className="search-row">
              <Search size={14} className="muted-icon" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter SOL, USDC, raydium, orca…"
              />
              <button
                className="icon-btn"
                onClick={() => loadPools(feed)}
                title="Refresh CoinGecko pools"
              >
                <RefreshCw size={14} className={loadingPools ? 'spin' : ''} />
              </button>
            </div>
          </div>

          {poolError && <div className="error-box">{poolError}</div>}

          <div className="pool-list">
            {loadingPools && pools.length === 0 ? (
              <div className="empty-box">Fetching live Solana DEX pools from CoinGecko…</div>
            ) : (
              filteredPools.map((pool) => {
                const active = selectedPool?.id === pool.id;
                return (
                  <button
                    key={pool.id}
                    className={`pool-item ${active ? 'active' : ''}`}
                    onClick={() => setSelectedPoolId(pool.id)}
                  >
                    <div className="pool-item-top">
                      <span className="pool-name">{pool.name}</span>
                      <span
                        className={`chg ${pool.priceChange24h >= 0 ? 'pos' : 'neg'}`}
                      >
                        {pool.priceChange24h >= 0 ? '+' : ''}
                        {pool.priceChange24h.toFixed(1)}%
                      </span>
                    </div>
                    <div className="pool-item-meta">
                      <span className="dex-tag">{pool.dex}</span>
                      <span>TVL ${formatCompact(pool.reserveUsd)}</span>
                      <span>Vol ${formatCompact(pool.volume24hUsd)}</span>
                    </div>
                    <div className="pool-item-foot">
                      <span className="muted">Headline Fee APR</span>
                      <span className="apr-val">{Math.min(999, pool.grossFeeAprPct).toFixed(0)}%</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Right Quantitative Workbench */}
        <main className="main-panel">
          {selectedPool && risk ? (
            <>
              {/* Pool Hero & Risk Score */}
              <section className="hero-card">
                <div className="hero-left">
                  <div className="hero-title-row">
                    <h2>{selectedPool.name}</h2>
                    <span className="dex-tag lg">{selectedPool.dex}</span>
                    <span className="pill subtle">{selectedPool.feeTierPct}% fee</span>
                  </div>
                  <div className="hero-links">
                    <span className="mono muted">
                      {selectedPool.address.slice(0, 10)}…{selectedPool.address.slice(-8)}
                    </span>
                    <a
                      href={`https://solscan.io/account/${selectedPool.address}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Solscan <ExternalLink size={12} />
                    </a>
                    <a
                      href={`https://www.geckoterminal.com/solana/pools/${selectedPool.address}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      CoinGecko Pool <ExternalLink size={12} />
                    </a>
                  </div>
                </div>

                <div className="hero-kpis">
                  <div className="kpi">
                    <span className="kpi-label">Pool TVL</span>
                    <span className="kpi-val">${formatCompact(selectedPool.reserveUsd)}</span>
                  </div>
                  <div className="kpi">
                    <span className="kpi-label">24h Volume</span>
                    <span className="kpi-val">${formatCompact(selectedPool.volume24hUsd)}</span>
                  </div>
                  <div className="kpi">
                    <span className="kpi-label">72h Realized Vol</span>
                    <span className="kpi-val">{risk.annualizedVolPct}%</span>
                  </div>
                  <div className="kpi">
                    <span className="kpi-label">-25% IL Breakeven</span>
                    <span className="kpi-val">
                      {breakevenDays !== null ? `${breakevenDays}d` : '—'}
                    </span>
                  </div>
                  <div className={`risk-badge ${risk.grade.toLowerCase()}`}>
                    <span className="risk-score">{risk.riskScore}</span>
                    <div>
                      <div className="risk-title">RISK SCORE</div>
                      <div className="risk-grade">{risk.grade}</div>
                    </div>
                  </div>
                </div>
              </section>

              {/* Interactive Stress-Test Controls */}
              <section className="controls-card">
                <div className="control-group">
                  <label>Position Deposit (USD)</label>
                  <div className="input-with-prefix">
                    <span>$</span>
                    <input
                      type="number"
                      min={100}
                      max={1000000}
                      step={250}
                      value={params.depositUsd}
                      onChange={(e) =>
                        setParams((p) => ({
                          ...p,
                          depositUsd: Math.max(100, Number(e.target.value) || 100),
                        }))
                      }
                    />
                  </div>
                </div>

                <div className="control-group">
                  <label>Holding Horizon</label>
                  <div className="segmented compact">
                    {[7, 14, 30, 90].map((d) => (
                      <button
                        key={d}
                        className={params.horizonDays === d ? 'active' : ''}
                        onClick={() => setParams((p) => ({ ...p, horizonDays: d }))}
                      >
                        {d}d
                      </button>
                    ))}
                  </div>
                </div>

                <div className="control-group">
                  <label>Liquidity Curve</label>
                  <div className="segmented compact">
                    {(['clmm', 'v2'] as PoolMode[]).map((m) => (
                      <button
                        key={m}
                        className={params.mode === m ? 'active' : ''}
                        onClick={() => setParams((p) => ({ ...p, mode: m }))}
                      >
                        {m === 'clmm' ? 'CLMM Band' : 'v2 Full Range'}
                      </button>
                    ))}
                  </div>
                </div>

                {params.mode === 'clmm' && (
                  <div className="control-group wide">
                    <label>
                      CLMM Range Width: <strong>±{params.rangeWidthPct}%</strong> (
                      {risk.capitalEfficiencyMultiplier}x efficiency · {risk.outOfRangeProbPct}% exit risk)
                    </label>
                    <input
                      type="range"
                      min={5}
                      max={60}
                      step={1}
                      value={params.rangeWidthPct}
                      onChange={(e) =>
                        setParams((p) => ({ ...p, rangeWidthPct: Number(e.target.value) }))
                      }
                    />
                  </div>
                )}

                <div className="control-group action">
                  <button className="btn secondary" onClick={exportRiskMemo}>
                    <Download size={14} /> {copiedMemo ? 'Downloaded Memo' : 'Export Risk Memo'}
                  </button>
                </div>
              </section>

              {/* Charts Row */}
              <section className="charts-grid">
                <PriceRangeChart
                  candles={candles}
                  currentPrice={selectedPool.priceUsd}
                  mode={params.mode}
                  rangeWidthPct={params.rangeWidthPct}
                  baseSymbol={selectedPool.baseSymbol}
                  loading={loadingCandles}
                />
                <PayoffChart
                  scenarios={scenarios}
                  mode={params.mode}
                  rangeWidthPct={params.rangeWidthPct}
                  depositUsd={params.depositUsd}
                />
              </section>

              {/* Bottom Split: Shock Table + Pre-Entry Guardrails */}
              <section className="bottom-grid">
                <div className="table-card">
                  <div className="card-head">
                    <h3>Price Shock Stress Matrix ({params.horizonDays}d Horizon)</h3>
                    <span className="muted">Conservative fee cap (1.5%/day max) · Exact IL</span>
                  </div>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Shock</th>
                          <th>IL %</th>
                          <th>Est. Fees</th>
                          <th>Net LP</th>
                          <th>HODL</th>
                          <th>vs HODL</th>
                          <th>Band</th>
                        </tr>
                      </thead>
                      <tbody>
                        {scenarios.map((s) => (
                          <tr key={s.label}>
                            <td className="strong">{s.label}</td>
                            <td className={s.ilPct < -5 ? 'neg' : 'muted'}>{s.ilPct.toFixed(2)}%</td>
                            <td className="pos">+${s.feeIncomeUsd.toFixed(0)}</td>
                            <td>${s.netLpValueUsd.toLocaleString()}</td>
                            <td className="muted">${s.hodlValueUsd.toLocaleString()}</td>
                            <td className={s.netVsHodlUsd >= 0 ? 'pos strong' : 'neg strong'}>
                              {s.netVsHodlUsd >= 0 ? '+' : ''}${s.netVsHodlUsd.toFixed(0)}
                            </td>
                            <td>
                              <span className={`pill ${s.inRange ? 'pass' : 'fail'}`}>
                                {s.inRange ? 'In Range' : 'Out'}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="guardrails-card">
                  <div className="card-head">
                    <h3>Pre-Entry Risk Guardrails</h3>
                    <span className="muted">{risk.guardrails.length} automated checks</span>
                  </div>
                  <div className="guardrail-list">
                    {risk.guardrails.map((g) => (
                      <div key={g.id} className={`guardrail-item ${g.severity}`}>
                        <div className="guardrail-icon">
                          {g.severity === 'pass' ? (
                            <ShieldCheck size={17} />
                          ) : g.severity === 'warn' ? (
                            <AlertTriangle size={17} />
                          ) : (
                            <ShieldAlert size={17} />
                          )}
                        </div>
                        <div className="guardrail-body">
                          <div className="guardrail-top">
                            <strong>{g.title}</strong>
                            <span className={`pill ${g.severity}`}>{g.metric}</span>
                          </div>
                          <p>{g.detail}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </section>
            </>
          ) : (
            <div className="empty-box">Select a Solana DEX pool from the sidebar to run risk analysis.</div>
          )}
        </main>
      </div>

      {/* Required CoinGecko Attribution Footer */}
      <footer className="footer">
        <div className="footer-left">
          <CheckCircle2 size={14} className="emerald-text" />
          <span>
            Live Solana DEX pool reserves, 24h order flow, and 72h hourly OHLCV data{' '}
            <strong>Powered by CoinGecko API</strong> (
            <a href="https://www.coingecko.com/" target="_blank" rel="noreferrer">
              coingecko.com
            </a>
            ).
          </span>
        </div>
        <div className="footer-right muted">
          Analytics &amp; risk modeling only — not financial advice.
        </div>
      </footer>
    </div>
  );
}
