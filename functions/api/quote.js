// Cloudflare Pages version of the delayed daily stock history proxy.
// Same behaviour as api/quote.js (Vercel): browser calls /api/quote,
// this function fetches Stooq/Yahoo server-side to avoid CORS blocks.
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
  const res = await fetch(`https://stooq.com/q/d/l/?s=${encodeURIComponent(stooqSymbol(symbol))}&i=d`, {
    headers: { 'User-Agent': 'Mozilla/5.0 SignalScopeFinance/1.0' },
  });
  if (!res.ok) throw new Error(`Stooq HTTP ${res.status}`);
  const text = await res.text();
  if (!/^date,/i.test(text.trim())) throw new Error('Stooq returned no CSV history');
  return { csv: text, source: 'Stooq delayed daily data' };
}
async function fromYahoo(symbol) {
  const sym = yahooSymbol(symbol);
  const res = await fetch(
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=10y&interval=1d&includePrePost=false`,
    { headers: { 'User-Agent': 'Mozilla/5.0 SignalScopeFinance/1.0' } },
  );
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

export async function onRequestGet(context) {
  const url = new URL(context.request.url);
  const symbol = cleanSymbol(url.searchParams.get('symbol'));
  if (!symbol) {
    return Response.json({ error: 'Invalid or missing symbol. Example: /api/quote?symbol=AAPL' }, { status: 400 });
  }
  const errors = [];
  for (const attempt of [fromStooq, fromYahoo]) {
    try {
      const { csv, source } = await attempt(symbol);
      return new Response(csv, {
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'X-Data-Source': source,
          'Cache-Control': 'public, max-age=3600',
        },
      });
    } catch (e) {
      errors.push(String(e && e.message ? e.message : e));
    }
  }
  return Response.json(
    { error: `Could not fetch delayed daily history for ${symbol.toUpperCase()} from Stooq or Yahoo (${errors.join('; ')}). Check the ticker or upload an OHLCV file instead.` },
    { status: 502 },
  );
}
