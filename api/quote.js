// Serverless proxy for delayed daily stock history.
// The browser cannot call Stooq/Yahoo directly because of CORS, so this
// function fetches server-side and returns plain CSV. No API key needed.
// Educational/research use only - delayed daily data, not a live feed.

function cleanSymbol(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!/^[a-z0-9.\-^=]{1,20}$/.test(s)) return '';
  return s;
}

function stooqSymbol(s) {
  if (s.includes('.') || s.startsWith('^')) return s.replace('^', '');
  if (s.endsWith('-usd')) return s.replace('-usd', 'usd');
  return `${s}.us`;
}

function yahooSymbol(s) {
  if (s.startsWith('^')) return s.toUpperCase();
  if (s.endsWith('.us')) return s.slice(0, -3).toUpperCase();
  return s.toUpperCase();
}

async function fromStooq(symbol) {
  const url = `https://stooq.com/q/d/l/?s=${encodeURIComponent(stooqSymbol(symbol))}&i=d`;
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 SignalScopeFinance/1.0' } });
  if (!res.ok) throw new Error(`Stooq HTTP ${res.status}`);
  const text = await res.text();
  if (!/^date,/i.test(text.trim())) throw new Error('Stooq returned no CSV history');
  return { csv: text, source: 'Stooq delayed daily data' };
}

async function fromYahoo(symbol) {
  const sym = yahooSymbol(symbol);
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=10y&interval=1d&includePrePost=false`;
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 SignalScopeFinance/1.0' } });
  if (!res.ok) throw new Error(`Yahoo HTTP ${res.status}`);
  const json = await res.json();
  const result = json && json.chart && json.chart.result && json.chart.result[0];
  if (!result || !result.timestamp) throw new Error('Yahoo returned no history');
  const q = result.indicators.quote[0];
  const lines = ['Date,Open,High,Low,Close,Volume'];
  for (let i = 0; i < result.timestamp.length; i++) {
    if (q.close[i] == null) continue;
    const d = new Date(result.timestamp[i] * 1000).toISOString().slice(0, 10);
    lines.push([d, q.open[i], q.high[i], q.low[i], q.close[i], q.volume[i] || 0].join(','));
  }
  if (lines.length < 30) throw new Error('Yahoo history too short');
  return { csv: lines.join('\n'), source: 'Yahoo Finance delayed daily data' };
}

export default async function handler(req, res) {
  const symbol = cleanSymbol(req.query && req.query.symbol);
  if (!symbol) {
    res.status(400).json({ error: 'Invalid or missing symbol. Example: /api/quote?symbol=AAPL' });
    return;
  }
  const errors = [];
  for (const attempt of [fromStooq, fromYahoo]) {
    try {
      const { csv, source } = await attempt(symbol);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('X-Data-Source', source);
      res.setHeader('Cache-Control', 's-maxage=3600, stale-while-revalidate=86400');
      res.status(200).send(csv);
      return;
    } catch (e) {
      errors.push(String(e && e.message ? e.message : e));
    }
  }
  res.status(502).json({
    error: `Could not fetch delayed daily history for ${symbol.toUpperCase()} from Stooq or Yahoo (${errors.join('; ')}). Check the ticker or upload an OHLCV file instead.`,
  });
}
