import type { Bar, ModelResult, StrategyResult } from './finance';
import { futureDates } from './finance';

export function download(name: string, content: string, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a'); a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
export const barsCsv = (bars: Bar[]) =>
  'date,open,high,low,close,volume\n' + bars.map(b => [b.date,b.open,b.high,b.low,b.close,b.volume].join(',')).join('\n');
export function forecastCsv(bars: Bar[], r: ModelResult) {
  const dates = futureDates(bars, r.forecast.length);
  return 'date,forecast,lower_95,upper_95,model\n' + r.forecast.map((v,i) =>
    [dates[i], v.toFixed(4), r.lower[i].toFixed(4), r.upper[i].toFixed(4), r.label].join(',')).join('\n');
}
export const tradesCsv = (s: StrategyResult) =>
  'entry_date,exit_date,entry,exit,return_pct,bars_held\n' +
  s.trades.map(t => [t.entryDate,t.exitDate,t.entry.toFixed(4),t.exit.toFixed(4),t.retPct.toFixed(3),t.bars].join(',')).join('\n');
export function reportMd(opts: { symbol: string; source: string; bars: Bar[]; auditNotes: string[];
    results: ModelResult[]; strategy: StrategyResult | null; strategyRule: string; analyst: string }) {
  const b = opts.bars; const best = opts.results[0];
  return `# SignalScope Finance report - ${opts.symbol}

Generated ${new Date().toISOString()} in the browser. Educational and research use only.
This is not financial advice. Past performance does not guarantee future results.

## Data
- Source: ${opts.source}
- Bars: ${b.length} (${b[0]?.date} to ${b[b.length-1]?.date})
- Last close: ${b[b.length-1]?.close}
${opts.auditNotes.map(n => `- Cleaning: ${n}`).join('\n')}

## Models (walk-forward backtest, no shuffling)
${opts.results.length ? opts.results.map(r =>
  `- ${r.label}: RMSE ${r.rmse.toFixed(3)}, MAE ${r.mae.toFixed(3)}, MAPE ${r.mape.toFixed(2)}%, directional accuracy ${r.dirAcc.toFixed(1)}%, next-step return estimate ${(r.nextRet*100).toFixed(2)}%, up probability ${(r.upProb*100).toFixed(1)}%`).join('\n')
  : '- No model run yet.'}
${best ? `\nBest by RMSE: ${best.label}. Forecast horizon: ${best.forecast.length} bars. Intervals are residual-based approximations.` : ''}

## Strategy backtest
${opts.strategy ? `- Rule: ${opts.strategyRule}
- Strategy return: ${opts.strategy.totalRet.toFixed(2)}% vs buy-and-hold ${opts.strategy.bhRet.toFixed(2)}%
- Sharpe: ${opts.strategy.sharpe.toFixed(2)}, max drawdown: ${opts.strategy.maxDd.toFixed(2)}%, win rate: ${opts.strategy.winRate.toFixed(1)}%, trades: ${opts.strategy.trades.length}
- Costs and slippage were deducted as configured. Backtests can overfit and ignore liquidity, taxes and corporate actions.`
  : '- No strategy backtest run yet.'}

## Analyst note
${opts.analyst || 'No analyst note generated.'}

## Limitations
- Daily bars only in this version; delayed or user-supplied data, not a live market feed.
- Indicators and features are past-only; execution in strategy backtest uses next-bar open.
- Forecasts are statistical estimates with wide uncertainty, especially beyond a few bars.
`;
}
export function notebookJson(symbol: string) {
  const code = (s: string) => ({ cell_type: 'code', execution_count: null, metadata: {}, outputs: [], source: s.split('\n').map(l => l + '\n') });
  const md = (s: string) => ({ cell_type: 'markdown', metadata: {}, source: s.split('\n').map(l => l + '\n') });
  return JSON.stringify({ nbformat: 4, nbformat_minor: 5,
    metadata: { kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' } },
    cells: [
      md(`# SignalScope Finance - ${symbol}\nReproducible starting point exported from the browser app. Educational use only, not financial advice.`),
      code(`import pandas as pd\nimport numpy as np\n\n# Export cleaned OHLCV from SignalScope, then load it here\ndf = pd.read_csv('cleaned-ohlcv.csv', parse_dates=['date']).sort_values('date')\ndf.tail()`),
      code(`close = df['close']\ndf['ret1'] = close.pct_change()\ndf['ret5'] = close.pct_change(5)\ndf['sma20'] = close.rolling(20).mean()\ndf['sma50'] = close.rolling(50).mean()\ndelta = close.diff()\ngain = delta.clip(lower=0).ewm(alpha=1/14, adjust=False).mean()\nloss = (-delta.clip(upper=0)).ewm(alpha=1/14, adjust=False).mean()\ndf['rsi14'] = 100 - 100/(1 + gain/loss)\ndf['target_ret'] = close.shift(-1)/close - 1\ndata = df.dropna().copy()`),
      code(`from sklearn.ensemble import HistGradientBoostingRegressor, RandomForestRegressor\nfrom sklearn.linear_model import Ridge\nfrom sklearn.model_selection import TimeSeriesSplit\nfrom sklearn.metrics import mean_squared_error\n\nfeatures = ['ret1','ret5','sma20','sma50','rsi14']\nX, y = data[features], data['target_ret']\nfor name, model in [('ridge', Ridge()), ('gboost', HistGradientBoostingRegressor()), ('forest', RandomForestRegressor(n_estimators=300, n_jobs=-1))]:\n    preds, actual = [], []\n    for train_idx, test_idx in TimeSeriesSplit(n_splits=5).split(X):\n        model.fit(X.iloc[train_idx], y.iloc[train_idx])\n        preds.extend(model.predict(X.iloc[test_idx])); actual.extend(y.iloc[test_idx])\n    rmse = mean_squared_error(actual, preds) ** 0.5\n    direction = (np.sign(preds) == np.sign(actual)).mean()\n    print(name, 'return RMSE', round(rmse, 5), 'directional accuracy', round(direction, 3))`),
    ] }, null, 2);
}
