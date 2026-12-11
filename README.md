# SignalScope Finance - Stock Prediction Workbench

Heavy in-browser data science application for stock time-series prediction:
live-style candlestick charts, technical indicators, walk-forward machine
learning models, strategy backtesting, anomaly and changepoint detection.

Educational and research use only. This is not financial advice. Past
performance does not guarantee future results.

## What it does

1. **Load Stock Data** - fetch delayed daily history by ticker from Stooq
   (for example AAPL, MSFT, NVDA, ^GSPC), fetch a custom CSV URL, or upload
   your own file: CSV, TXT, TSV, XLSX, XLS, ODS, JSON, JSONL, PDF table, or
   chart image via in-browser OCR. Paste CSV directly. Generic date + value
   series are also accepted.
2. **Audit and clean** - loading never cleans automatically. The audit flags
   missing rows, duplicate dates, OHLC inconsistencies, non-positive prices,
   unsorted rows, calendar gaps, missing volume and extreme jumps. Each fix
   is approved by the user before anything changes, with a before/after count.
3. **Live Chart and Indicators** - interactive candlestick chart with OHLCV
   crosshair readout, volume bars, range selector (1M/3M/6M/1Y/All), SMA,
   EMA, Bollinger Bands and VWAP overlays, RSI, MACD, Stochastic, ATR,
   rolling volatility, drawdown, support/resistance, anomaly markers and
   changepoints. Historical playback streams bars one by one with play,
   pause and speed - clearly labelled as simulation, not a live feed.
4. **Predict** - feature engineering from lags, returns, RSI, MACD, Bollinger
   position, stochastic, ATR, volatility, moving-average distance, range,
   gap, volume change and calendar. Models: naive, drift, ridge, gradient
   boosting, random forest, Holt trend. Walk-forward backtest in time order
   (never shuffled, features past-only, scaling fit on the training window),
   optional quick hyperparameter tuning, forecast with residual-based 95%
   intervals, next-step return and up-probability estimate.
5. **Backtest Strategy** - predicted-return, moving-average crossover, RSI,
   MACD or always-invested rules, executed at next-bar open with transaction
   cost and slippage in basis points. Equity curve versus buy-and-hold,
   Sharpe ratio, maximum drawdown, win rate, exposure and trades table.
6. **Report and Export** - optional Cohere AI analyst (your own key, kept in
   browser session only, grounded in computed facts) with a local grounded
   analyst fallback. Export cleaned OHLCV CSV, forecast CSV, trades CSV,
   Markdown report and a reproducible Python Jupyter notebook.

## Data sources and honesty notes

- Ticker fetch uses Stooq delayed daily CSV. It is not a live market feed.
  If the browser blocks the request (CORS/network), the app says so and asks
  for an upload. Prices are never invented.
- No pre-made or sample dataset is included. You supply the data.
- Accuracy was not benchmarked by the builder at the user's request; judge
  models by the walk-forward metrics shown for your own data. Direction
  accuracy near 50% means little directional edge.
- PDF and OCR extraction reconstruct tables from text and must be verified
  in the preview before training.

## Run locally

```bash
npm install
npm run dev
```

Production build:

```bash
npm run build
npm run preview
```

## Deploy

Vercel: import the GitHub repository, framework preset Vite, build command
`npm run build`, output directory `dist`. No environment variables required.

Cloudflare Pages: build command `npm run build`, output directory `dist`.
The included `public/_redirects` handles SPA routing.

The source ZIP excludes the heavy OCR vendor assets under `public/vendor`;
OCR then falls back to the tesseract.js CDN defaults. The full ZIP includes
those assets plus the ready-built `dist` for offline/heavy use.

## Limitations

- Daily bars are the primary target; intraday data works as generic bars but
  calendar features assume daily spacing.
- Browser memory limits very large histories; a few thousand bars is ideal.
- Strategy backtests ignore taxes, liquidity, corporate actions and
  survivorship bias, and can overfit.
- Forecasts are statistical estimates with wide uncertainty.
