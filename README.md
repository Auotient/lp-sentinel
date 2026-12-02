# LP Sentinel — Solana DEX LP Risk, Impermanent Loss & Real-Yield Stress-Tester

> **Track:** Trading & Financial Markets — *Long Tail: a CoinGecko API Hackathon on Solana*
> **Core Question:** *Are the numbers right, and is the risk handled?*

**LP Sentinel** is a real-time quantitative risk terminal for Solana DEX liquidity providers (Raydium, Orca, Meteora). Instead of chasing misleading headline "180% APR" numbers, LPs stress-test any live Solana pool against **exact closed-form v2 & Concentrated Liquidity (CLMM) impermanent loss**, **72-hour realized hourly volatility**, **CLMM out-of-range exit probability**, **order-flow imbalance**, and **Solana wallet concentration sizing** — before committing capital.

![LP Sentinel Live Dashboard](docs/screenshots/01-dashboard-live.png)

---

## Key Features

- **Live Solana DEX Pool Scanner**: Fetches live Trending & Top-24h-Volume Solana DEX pools (Raydium, Orca, Meteora) with client-side TTL caching (`45s` pools / `60s` OHLCV).
- **Exact Closed-Form IL & CLMM Math (`src/lib/lpMath.ts`)**:
  - Constant-product (`v2`) IL: $\text{IL}(r) = \frac{2\sqrt{r}}{1 + r} - 1$ (verified by unit tests: `2x` move = `-5.72%`, `4x` = `-20.00%`).
  - Concentrated liquidity (`CLMM`) IL for any symmetric band $[P_a, P_b]$ including out-of-range inventory clamping and conservative capital-efficiency scaling.
- **72h Realized Volatility & Band Fit**: Computes annualized log-return volatility ($\sigma$) and max peak-to-trough drawdown directly from live **CoinGecko hourly OHLCV candles**, overlaid visually against your chosen CLMM price band.
- **7-Scenario Price Shock Stress Matrix**: Simulates `-50%`, `-25%`, `-10%`, `0%`, `+25%`, `+50%`, and `+100%` shocks comparing **Net LP Value** (with conservative fee cap) vs. **HODL**.
- **Pre-Entry Risk Guardrails & Risk Score (`0–100`)**: Automated `PASS / WARN / FAIL` checks for thin TVL (`<$100k`), Vol/TVL turnover spikes, one-sided order flow (LVR), CLMM out-of-range probability, and `-25%` drawdown fee coverage — exportable as a Markdown **Risk Memo**.

![LP Sentinel Full Risk Terminal](docs/screenshots/02-full-risk-terminal.png)

---

## How CoinGecko API is used

CoinGecko's Solana On-Chain API drives every quantitative calculation in LP Sentinel (configured in [`src/lib/coingecko.ts`](src/lib/coingecko.ts)):

1. **Pool Discovery & Order Flow**:
   - `GET /networks/solana/trending_pools?page=1`
   - `GET /networks/solana/pools?page=1&sort=h24_volume_usd_desc`
   - Supplies live pool reserves (`reserve_in_usd`), 24h swap volume (`volume_usd.h24`), 1h/24h price changes, DEX venue, and 24h buy/sell transaction counts (`transactions.h24.buys` / `sells`) used to compute turnover ratios and order-flow imbalance.
2. **Realized Volatility & Historical Band Fit**:
   - `GET /networks/solana/pools/{pool_address}/ohlcv/hour?aggregate=1&limit=72`
   - Supplies 72 hourly OHLCV candles to compute annualized realized volatility, historical drawdown, and the percentage of the last 72 hours spent inside the user's selected CLMM range.
3. **Reference Pricing for Wallet Sizing**:
   - `GET /api/v3/simple/price?ids=solana&vs_currencies=usd`
   - Converts live Solana Mainnet wallet `SOL` balances into USD for position-sizing concentration checks.
4. **Tier Flexibility & Caching**:
   - Supports CoinGecko **Pro / Analyst API** (`pro-api.coingecko.com/api/v3/onchain` via `VITE_COINGECKO_API_KEY` + `VITE_COINGECKO_API_TIER=pro`), **Demo API**, and automatic seamless fallback to CoinGecko's public on-chain endpoint (`api.geckoterminal.com/api/v2`) with in-memory TTL caching so reviewers can run the app immediately with zero API key setup.

*Market & Solana on-chain DEX data **Powered by CoinGecko API** ([coingecko.com](https://www.coingecko.com/)).*

---

## How Solana is used

1. **Solana On-Chain DEX Risk Modeling (`network = solana`)**: Models real Raydium, Orca, and Meteora pool parameters, fee tiers, reserves, and hourly candles directly on Solana Mainnet pool addresses, with one-click deep links to inspect any pool on **Solscan** and **CoinGecko**.
2. **Live Solana Mainnet Wallet Integration ([`src/lib/solana.ts`](src/lib/solana.ts))**:
   - Supports connecting an injected Solana wallet (**Phantom / Solflare** via `window.solana.connect()`) OR pasting any valid base58 Solana public address.
   - Queries Solana Mainnet JSON-RPC (`getBalance` and `getTokenAccountsByOwner` for the SPL Token program `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA`) to calculate real **LP position allocation % of wallet equity** and flag over-concentration (`>35%`).

---

## Local Setup & Running

### Prerequisites
- Node.js 18+ and npm

### Install & Run
```bash
git clone https://github.com/Auotient/lp-sentinel.git
cd lp-sentinel
cp .env.example .env
npm install
npm run dev
```
Open `http://localhost:5173`.

### Optional Environment Variables (`.env.example`)
```env
VITE_COINGECKO_API_KEY=
VITE_COINGECKO_API_TIER=demo
VITE_SOLANA_RPC_URL=https://api.mainnet-beta.solana.com
```
> Leave `VITE_COINGECKO_API_KEY` empty to run immediately against CoinGecko's public Solana on-chain endpoint, or supply a CoinGecko Analyst / Pro key (`VITE_COINGECKO_API_TIER=pro`) for 500 RPM throughput. Never commit `.env` with real keys.

### Run Quantitative Unit Tests & Production Build
```bash
npm test
npm run build
```

---

## Disclaimer
LP Sentinel is an open-source analytics and risk modeling tool. It does not execute trades or provide financial advice.
