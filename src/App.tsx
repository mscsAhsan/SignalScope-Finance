import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bar, RawTable, ColumnMap, ModelResult, StrategyResult, parseDelimited, parseJsonTable, parseJsonLines,
  tableFromText, autoMap, rowsToBars, auditBars, cleanBars, computeIndicators, trendLabel,
  supportResistance, returnAnomalies, priceChangepoints, volRegime, runStrategy, futureDates,
  fmt$, fmtPct, fmtVol, MODEL_LABELS, DEFAULT_PARAMS,
} from './lib/finance';
import { CandleChart, PanelChart, Overlay } from './components/FinanceCharts';
import { download, barsCsv, forecastCsv, tradesCsv, reportMd, notebookJson } from './lib/exports';

const STEPS = ['Load Stock Data', 'Live Chart and Indicators', 'Predict', 'Backtest Strategy', 'Report and Export'];
const RANGES: Record<string, number> = { '1M': 22, '3M': 66, '6M': 132, '1Y': 252, 'All': 100000 };

function stooqSymbol(input: string): string {
  const s = input.trim().toLowerCase();
  if (!s) return '';
  if (s.includes('.') || s.startsWith('^')) return s.replace('^', '');
  if (s.endsWith('-usd')) return s.replace('-usd', 'usd');
  return `${s}.us`;
}

export default function App() {
  const [dark, setDark] = useState(() => (localStorage.getItem('signalscope-finance-theme') || 'dark') === 'dark');
  const [step, setStep] = useState(0);
  const [symbol, setSymbol] = useState('');
  const [tickerInput, setTickerInput] = useState('AAPL');
  const [dataProvider, setDataProvider] = useState(() => sessionStorage.getItem('signalscope-provider') || 'proxy');
  const [stockApiKey, setStockApiKey] = useState(() => sessionStorage.getItem('signalscope-stock-key') || '');
  const [customUrl, setCustomUrl] = useState('');
  const [table, setTable] = useState<RawTable | null>(null);
  const [map, setMap] = useState<ColumnMap>({ date:'', open:'', high:'', low:'', close:'', volume:'' });
  const [rawBars, setRawBars] = useState<Bar[]>([]);
  const [bars, setBars] = useState<Bar[]>([]);
  const [approved, setApproved] = useState<Set<string>>(new Set());
  const [cleanNotes, setCleanNotes] = useState<string[]>([]);
  const [source, setSource] = useState('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [paste, setPaste] = useState('');
  const [range, setRange] = useState('1Y');
  const [showSma, setShowSma] = useState(true);
  const [showEma, setShowEma] = useState(false);
  const [showBoll, setShowBoll] = useState(true);
  const [showVwap, setShowVwap] = useState(false);
  const [chartType, setChartType] = useState<'candle'|'line'>('candle');
  const [playIdx, setPlayIdx] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(4);
  const [horizon, setHorizon] = useState(10);
  const [models, setModels] = useState<string[]>(['naive','drift','ridge','gboost','forest']);
  const [tune, setTune] = useState(false);
  const [trials, setTrials] = useState(8);
  const [results, setResults] = useState<ModelResult[]>([]);
  const [selectedModel, setSelectedModel] = useState('');
  const [trainStatus, setTrainStatus] = useState('');
  const [rule, setRule] = useState('pred');
  const [threshold, setThreshold] = useState(0.1);
  const [costBps, setCostBps] = useState(5);
  const [slipBps, setSlipBps] = useState(5);
  const [strategy, setStrategy] = useState<StrategyResult | null>(null);
  const [cohereKey, setCohereKey] = useState(() => sessionStorage.getItem('signalscope-cohere-key') || '');
  const [analyst, setAnalyst] = useState('');
  const [analystBusy, setAnalystBusy] = useState(false);
  const workerRef = useRef<Worker | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => { document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem('signalscope-finance-theme', dark ? 'dark' : 'light'); }, [dark]);
  useEffect(() => { if (!playing || playIdx === null) return;
    const id = setInterval(() => setPlayIdx(p => {
      if (p === null || p >= bars.length - 1) { setPlaying(false); return p; } return p + 1;
    }), Math.max(30, 400 / speed));
    return () => clearInterval(id); }, [playing, playIdx, bars.length, speed]);

  const audit = useMemo(() => rawBars.length ? auditBars(rawBars) : null, [rawBars]);
  const visibleBars = useMemo(() => {
    const upto = playIdx !== null ? bars.slice(0, playIdx + 1) : bars;
    return upto.slice(-RANGES[range]);
  }, [bars, range, playIdx]);
  const ind = useMemo(() => bars.length ? computeIndicators(bars) : null, [bars]);
  const visInd = useMemo(() => visibleBars.length ? computeIndicators(visibleBars) : null, [visibleBars]);
  const anomalies = useMemo(() => bars.length ? returnAnomalies(bars) : [], [bars]);
  const cps = useMemo(() => bars.length > 80 ? priceChangepoints(bars) : [], [bars]);
  const sr = useMemo(() => bars.length ? supportResistance(bars) : { support: [], resistance: [] }, [bars]);
  const best = results.find(r => r.model === selectedModel) || results[0];
  const last = bars[bars.length - 1], prev = bars[bars.length - 2];
  const dayChange = last && prev?.close ? (last.close / prev.close - 1) * 100 : NaN;

  function acceptTable(t: RawTable, sym: string, src: string) {
    const m = autoMap(t.headers);
    if (!m.date || !m.close) throw new Error(`Could not detect date and close columns. Found: ${t.headers.join(', ')}. Rename columns or map them below after loading a recognisable file.`);
    const rb = rowsToBars(t, m);
    setTable(t); setMap(m); setRawBars(rb); setBars([]); setResults([]); setStrategy(null);
    setSymbol(sym); setSource(src); setPlayIdx(null); setCleanNotes([]);
    const a = auditBars(rb);
    setApproved(new Set(a.issues.map(i => i.id)));
    setStatus(`Loaded ${rb.length} bars from ${src}. Audit complete - review issues and approve cleaning. Nothing has been cleaned yet.`);
    setError('');
  }
  async function handleFile(file: File) {
    setError(''); setStatus(`Reading ${file.name}...`);
    try {
      const name = file.name.toLowerCase();
      if (/\.(xlsx|xls|ods)$/.test(name)) {
        const XLSX = await import('xlsx');
        const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true });
        const ws = wb.Sheets[wb.SheetNames[0]];
        const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: '' });
        const headers = [...new Set(rows.flatMap(r => Object.keys(r)))];
        acceptTable({ headers, rows: rows.map(r => Object.fromEntries(Object.entries(r).map(([k,v]) =>
          [k, v instanceof Date ? v.toISOString().slice(0,10) : String(v ?? '')]))), source: file.name, warnings: wb.SheetNames.length > 1 ? [`Workbook has ${wb.SheetNames.length} sheets; first sheet "${wb.SheetNames[0]}" loaded.`] : [] },
          file.name.replace(/\.[^.]+$/, '').toUpperCase(), `Uploaded file ${file.name}`);
      } else if (name.endsWith('.pdf')) {
        setStatus('Extracting text from PDF in your browser...');
        const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
        pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/legacy/build/pdf.worker.min.mjs', import.meta.url).toString();
        const doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
        let text = '';
        for (let p = 1; p <= doc.numPages; p++) { const page = await doc.getPage(p);
          const tc = await page.getTextContent();
          const items = tc.items.map((it: any) => ({ s: it.str, x: it.transform[4], y: Math.round(it.transform[5]) }));
          const lines = new Map<number, typeof items>();
          items.forEach((it: any) => { const a = lines.get(it.y) || []; a.push(it); lines.set(it.y, a); });
          [...lines.entries()].sort((a,b) => b[0]-a[0]).forEach(([, a]) => { text += a.sort((x:any,y:any)=>x.x-y.x).map((i:any)=>i.s).join(' ') + '\n'; });
        }
        acceptTable(tableFromText(text, file.name), file.name.replace(/\.[^.]+$/, '').toUpperCase(), `PDF extraction from ${file.name} (${doc.numPages} pages)`);
      } else if (/\.(png|jpe?g|webp|bmp)$/.test(name)) {
        setStatus('Running OCR in your browser - first run downloads the engine...');
        const mod: any = await import('tesseract.js');
        const createWorker = mod.createWorker ?? mod.default?.createWorker;
        let worker: any;
        try {
          const probe = await fetch('/vendor/tesseract/worker.min.js', { method: 'HEAD' });
          worker = probe.ok ? await createWorker('eng', 1, { workerPath: '/vendor/tesseract/worker.min.js', corePath: '/vendor/tesseract/core', langPath: '/vendor/tesseract/lang' })
                            : await createWorker('eng');
        } catch { worker = await createWorker('eng'); }
        const { data } = await worker.recognize(file);
        await worker.terminate();
        acceptTable(tableFromText(data.text, file.name), file.name.replace(/\.[^.]+$/, '').toUpperCase(), `OCR extraction from image ${file.name}`);
      } else {
        const text = await file.text();
        const t = name.endsWith('.json') ? parseJsonTable(text, file.name)
          : name.endsWith('.jsonl') ? parseJsonLines(text, file.name)
          : parseDelimited(text, file.name);
        acceptTable(t, file.name.replace(/\.[^.]+$/, '').toUpperCase(), `Uploaded file ${file.name}`);
      }
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); setStatus(''); }
  }
  async function fetchTicker() {
    setError(''); const sym = tickerInput.trim().toUpperCase();
    if (!sym) { setError('Enter a ticker first, for example AAPL.'); return; }
    sessionStorage.setItem('signalscope-provider', dataProvider);
    if (stockApiKey.trim()) sessionStorage.setItem('signalscope-stock-key', stockApiKey.trim());
    setStatus(`Fetching delayed daily history for ${sym}...`);
    try {
      let text = ''; let sourceLabel = '';
      if (dataProvider === 'alphavantage' || dataProvider === 'twelvedata') {
        const key = stockApiKey.trim();
        if (!key) throw new Error('Paste your free API key first, or choose the no-key proxy provider.');
        if (dataProvider === 'alphavantage') {
          const url = `https://www.alphavantage.co/query?function=TIME_SERIES_DAILY&symbol=${encodeURIComponent(sym)}&outputsize=full&datatype=csv&apikey=${encodeURIComponent(key)}`;
          const res = await fetch(url);
          if (!res.ok) throw new Error(`Alpha Vantage returned HTTP ${res.status}.`);
          text = await res.text();
          if (!/timestamp/i.test(text.slice(0, 200))) throw new Error('Alpha Vantage did not return history - check the ticker, key, or free-plan daily limit (25 requests/day).');
          sourceLabel = 'Alpha Vantage free API';
        } else {
          const url = `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(sym)}&interval=1day&outputsize=5000&format=CSV&apikey=${encodeURIComponent(key)}`;
          const res = await fetch(url);
          if (!res.ok) throw new Error(`Twelve Data returned HTTP ${res.status}.`);
          text = await res.text();
          if (!/datetime/i.test(text.slice(0, 200))) throw new Error('Twelve Data did not return history - check the ticker, key, or free-plan limit.');
          sourceLabel = 'Twelve Data free API';
        }
      } else {
        // No-key route: our own serverless proxy fetches Stooq/Yahoo server-side,
        // because browsers are CORS-blocked from calling them directly.
        const res = await fetch(`/api/quote?symbol=${encodeURIComponent(sym)}`);
        const body = await res.text();
        if (!res.ok) {
          let msg = body;
          try { msg = JSON.parse(body).error || body; } catch { /* keep raw */ }
          throw new Error(msg || `Proxy returned HTTP ${res.status}. If running locally without the API function, deploy to Vercel/Cloudflare or use a free API key provider.`);
        }
        text = body;
        sourceLabel = res.headers.get('X-Data-Source') || 'Delayed daily data via proxy';
      }
      if (!/date|timestamp|datetime/i.test(text.slice(0, 300))) throw new Error('Provider did not return CSV history for that symbol. Check the ticker or upload a file.');
      acceptTable(parseDelimited(text, `${sourceLabel} ${sym}`), sym,
        `${sourceLabel} for ${sym}, fetched ${new Date().toLocaleString()} - delayed daily data, not a live market feed`);
    } catch (e) {
      setStatus('');
      setError(`Ticker fetch failed (${e instanceof Error ? e.message : e}). No prices were invented - try a free API key provider above, or upload OHLCV CSV/TXT/XLSX/JSON instead.`);
    }
  }
  async function fetchCustomUrl() {
    setError(''); if (!customUrl.trim()) { setError('Paste a CSV URL first.'); return; }
    setStatus('Fetching CSV from URL...');
    try { const res = await fetch(customUrl.trim()); if (!res.ok) throw new Error(`HTTP ${res.status}`);
      acceptTable(parseDelimited(await res.text(), customUrl), 'CUSTOM', `CSV URL fetched ${new Date().toLocaleString()}`);
    } catch (e) { setStatus(''); setError(`URL fetch failed (${e instanceof Error ? e.message : e}). The server may block browser CORS. Download the file and upload it instead.`); }
  }
  function applyMap(m: ColumnMap) { setMap(m); if (table) { const rb = rowsToBars(table, m); setRawBars(rb); setBars([]);
    setApproved(new Set(auditBars(rb).issues.map(i => i.id))); } }
  function applyCleaning() {
    const { bars: cleaned, diff } = cleanBars(rawBars, approved);
    setBars(cleaned); setCleanNotes(diff.notes); setResults([]); setStrategy(null); setPlayIdx(null);
    setStatus(`Cleaning applied only after your approval: ${diff.before} bars in, ${diff.after} bars out, ${diff.removed} removed, ${diff.repaired} repaired.`);
    setStep(1);
  }
  function train() {
    if (!bars.length) return;
    setTrainStatus('Starting worker...'); setResults([]);
    workerRef.current?.terminate();
    const w = new Worker(new URL('./worker/forecast.worker.ts', import.meta.url), { type: 'module' });
    workerRef.current = w;
    w.onmessage = (e: MessageEvent) => {
      if (e.data.type === 'progress') setTrainStatus(`${e.data.label} - ${e.data.pct}%`);
      else if (e.data.type === 'result') { setResults(e.data.results); setSelectedModel(e.data.results[0]?.model || '');
        setTrainStatus('Training and walk-forward backtest complete.'); }
      else if (e.data.type === 'error') setTrainStatus(`Error: ${e.data.message}`);
    };
    w.onerror = () => setTrainStatus('Worker error. Try fewer models or less history.');
    w.postMessage({ bars, config: { horizon, models, tune, trials, params: DEFAULT_PARAMS } });
  }
  function backtestStrategy() {
    const predMap = new Map<string, number>();
    best?.backtest.forEach(r => predMap.set(r.date, r.predRet));
    setStrategy(runStrategy(bars, rule, threshold, costBps, slipBps, predMap));
  }
  async function runAnalyst() {
    if (!bars.length || !ind) return;
    const i = bars.length - 1;
    const facts = { symbol, bars: bars.length, lastDate: last?.date, lastClose: last?.close, dayChangePct: dayChange,
      trend: trendLabel(bars, ind), rsi: ind.rsi[i], volatilityPct: ind.vol[i], regime: volRegime(bars),
      support: sr.support, resistance: sr.resistance, anomalies: anomalies.length,
      bestModel: best ? { label: best.label, rmse: best.rmse, dirAcc: best.dirAcc, nextRetPct: best.nextRet * 100, upProb: best.upProb } : null,
      strategy: strategy ? { rule, totalRet: strategy.totalRet, bhRet: strategy.bhRet, sharpe: strategy.sharpe, maxDd: strategy.maxDd } : null };
    if (!cohereKey.trim()) {
      setAnalyst(`Local grounded analyst (no Cohere key): ${symbol} is in a ${facts.trend.toLowerCase()} with RSI ${facts.rsi?.toFixed(1) ?? '-'} and annualised volatility ${facts.volatilityPct?.toFixed(1) ?? '-'}% (${facts.regime}). ` +
        (best ? `${best.label} was best by walk-forward RMSE (${best.rmse.toFixed(2)}), directional accuracy ${best.dirAcc.toFixed(1)}%, next-step estimate ${fmtPct(best.nextRet*100)} with up probability ${(best.upProb*100).toFixed(0)}%. ` : 'No model has been trained yet. ') +
        `Support near ${sr.support.map(v=>fmt$(v)).join(', ') || '-'}; resistance near ${sr.resistance.map(v=>fmt$(v)).join(', ') || '-'}. Educational research only, not financial advice.`);
      return;
    }
    setAnalystBusy(true);
    try {
      sessionStorage.setItem('signalscope-cohere-key', cohereKey.trim());
      const res = await fetch('https://api.cohere.com/v2/chat', { method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cohereKey.trim()}` },
        body: JSON.stringify({ model: 'command-a-03-2025', messages: [
          { role: 'system', content: 'You are a data science analyst. Explain only from the supplied computed facts. Never invent numbers, never give financial advice or buy/sell recommendations. End with a risk caveat.' },
          { role: 'user', content: `Computed facts JSON:\n${JSON.stringify(facts, null, 2)}\nWrite a concise interpretation: trend, momentum, volatility, model evidence, risks.` }] }) });
      if (!res.ok) throw new Error(`Cohere HTTP ${res.status}`);
      const data = await res.json();
      const text = data?.message?.content?.map((c: any) => c.text || '').join('') || '';
      if (!text) throw new Error('Empty Cohere response.');
      setAnalyst(`Cohere AI interpretation (grounded in computed facts above):\n${text}`);
    } catch (e) {
      setAnalyst(`Cohere call failed (${e instanceof Error ? e.message : e}). This can be an invalid key, rate limit, or browser CORS block. Use the local grounded analyst by clearing the key, or check the key. No AI text was fabricated.`);
    } finally { setAnalystBusy(false); }
  }

  const overlays: Overlay[] = visInd ? [
    ...(showSma ? [{ name:'SMA 20', color:'#f59e0b', values:visInd.sma20 }, { name:'SMA 50', color:'#8b5cf6', values:visInd.sma50 }] : []),
    ...(showEma ? [{ name:'EMA 12', color:'#06b6d4', values:visInd.ema12 }, { name:'EMA 26', color:'#ec4899', values:visInd.ema26 }] : []),
    ...(showBoll ? [{ name:'Bollinger upper', color:'#94a3b8', values:visInd.boll.upper, dash:true }, { name:'Bollinger lower', color:'#94a3b8', values:visInd.boll.lower, dash:true }] : []),
    ...(showVwap ? [{ name:'VWAP 20', color:'#84cc16', values:visInd.vwap }] : []),
  ] : [];
  const offset = bars.length - visibleBars.length - (playIdx !== null ? bars.length - playIdx - 1 : 0);
  const anomalySet = new Set(anomalies.map(a => a.index - offset).filter(i => i >= 0 && i < visibleBars.length));
  const cpSet = new Set(cps.map(c => c.index - offset).filter(i => i >= 0 && i < visibleBars.length));
  const canStep = (s: number) => s === 0 || (s === 1 && bars.length > 0) || (s >= 2 && bars.length > 0);
  const indicatorRows: [string, string][] = ind && last ? [
    ['Trend', trendLabel(bars, ind)], ['RSI 14', ind.rsi[ind.rsi.length-1]?.toFixed(1) ?? '-'],
    ['MACD histogram', ind.macd.hist[ind.macd.hist.length-1]?.toFixed(3) ?? '-'],
    ['Stochastic %K', ind.stoch.k[ind.stoch.k.length-1]?.toFixed(1) ?? '-'],
    ['ATR 14', ind.atr[ind.atr.length-1]?.toFixed(2) ?? '-'],
    ['Volatility (ann.)', ind.vol[ind.vol.length-1] ? `${ind.vol[ind.vol.length-1]!.toFixed(1)}%` : '-'],
    ['Drawdown from peak', `${ind.dd[ind.dd.length-1].toFixed(1)}%`],
    ['Volatility regime', volRegime(bars)],
    ['Support', sr.support.map(v => fmt$(v)).join(', ') || '-'],
    ['Resistance', sr.resistance.map(v => fmt$(v)).join(', ') || '-'],
  ] : [];

  return (
    <div className="mx-auto max-w-[1400px] px-4 pb-16 pt-5 sm:px-6">
      <header className="card sticky top-3 z-20 flex flex-wrap items-center gap-3 px-5 py-4 backdrop-blur">
        <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-600 to-teal-500 text-lg font-black text-white">S</div>
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-extrabold tracking-tight">SignalScope Finance</h1>
          <p className="hint">Stock prediction workbench - live-style charts, indicators, walk-forward models, strategy backtest</p>
        </div>
        {symbol && <span className="chip">{symbol} {bars.length ? `- ${bars.length} bars` : ''}</span>}
        <button className="btn-ghost" onClick={() => setDark(d => !d)}>{dark ? 'Light theme' : 'Dark terminal'}</button>
      </header>

      <div className="mt-4 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-100">
        Educational and research tool only - not financial advice. Ticker data is delayed daily data, playback is historical simulation, and forecasts are statistical estimates. Past performance does not guarantee future results.
      </div>
      {error && <div className="mt-4 rounded-2xl border border-rose-300 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-800 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-100">{error}</div>}
      {status && <div className="mt-4 rounded-2xl border border-teal-300 bg-teal-50 px-4 py-3 text-sm font-medium text-teal-900 dark:border-teal-800 dark:bg-teal-950/50 dark:text-teal-100">{status}</div>}

      <nav className="mt-5 flex flex-col gap-2 lg:flex-row" aria-label="Workflow steps">
        {STEPS.map((label, i) => (
          <button key={label} disabled={!canStep(i)} onClick={() => setStep(i)}
            className={`step-btn ${step === i ? 'step-active' : !canStep(i) ? 'step-disabled' : i < step || bars.length ? 'step-done' : 'step-idle'}`}
            title={canStep(i) ? label : 'Load and clean data first'}>
            <span className="step-num" style={{ background: step === i ? 'rgba(255,255,255,.22)' : undefined }}>{i+1}</span>
            <span className="text-sm font-bold leading-tight">{label}</span>
          </button>))}
      </nav>

      {bars.length > 0 && ind && last && (
        <section className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          {[['Last close', fmt$(last.close), last.date], ['Day change', fmtPct(dayChange), prev ? `vs ${prev.date}` : ''],
            ['Volume', fmtVol(last.volume), 'last bar'], ['RSI 14', ind.rsi[ind.rsi.length-1]?.toFixed(1) ?? '-', 'momentum'],
            ['Trend', trendLabel(bars, ind), volRegime(bars)],
            ['Forecast next', best ? fmtPct(best.nextRet*100) : 'Train model', best ? `${best.label}, up ${(best.upProb*100).toFixed(0)}%` : 'Step 3']]
            .map(([l,v,s]) => <div key={l} className="kpi"><div className="kpi-label">{l}</div><div className="kpi-value">{v}</div><div className="kpi-sub">{s}</div></div>)}
        </section>
      )}

      {step === 0 && (
        <main className="mt-5 grid gap-5 xl:grid-cols-5">
          <section className="card p-6 xl:col-span-3">
            <h2 className="chart-title">Load stock data</h2>
            <p className="chart-sub">Fetch delayed daily history by ticker, or upload your own OHLCV file. Generic date + value series also work.</p>
            <div className="mt-5 grid gap-3 sm:grid-cols-[1fr_auto]">
              <div><label className="label">Ticker symbol</label>
                <input className="input" value={tickerInput} onChange={e => setTickerInput(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && fetchTicker()} placeholder="AAPL, MSFT, NVDA, ^GSPC" /></div>
              <button className="btn-primary self-end" onClick={fetchTicker}>Fetch daily history</button>
            </div>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <div><label className="label">Data provider</label>
                <select className="input" value={dataProvider} onChange={e => setDataProvider(e.target.value)}>
                  <option value="proxy">Free proxy - no API key (Stooq/Yahoo delayed daily)</option>
                  <option value="alphavantage">Alpha Vantage - free API key</option>
                  <option value="twelvedata">Twelve Data - free API key</option>
                </select></div>
              <div><label className="label">Free API key (only for Alpha Vantage / Twelve Data)</label>
                <input className="input" type="password" value={stockApiKey} onChange={e => setStockApiKey(e.target.value)}
                  placeholder="Paste your free API key" autoComplete="off" /></div>
            </div>
            <p className="hint mt-2">No key? Keep the free proxy selected - it fetches delayed daily data server-side so the browser CORS block does not apply (works on the deployed Vercel/Cloudflare site). Want your own key? Get a free one from <a className="underline" href="https://www.alphavantage.co/support/#api-key" target="_blank" rel="noreferrer">Alpha Vantage</a> (25 requests/day free) or <a className="underline" href="https://twelvedata.com/pricing" target="_blank" rel="noreferrer">Twelve Data</a> (800 requests/day free), paste it above and select that provider. Your key stays in this browser session only and is never uploaded or exported. Prices are never invented.</p>
            <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_auto]">
              <div><label className="label">Custom CSV URL</label>
                <input className="input" value={customUrl} onChange={e => setCustomUrl(e.target.value)} placeholder="https://example.com/history.csv" /></div>
              <button className="btn-ghost self-end" onClick={fetchCustomUrl}>Fetch URL</button>
            </div>
            <div className="dropzone dropzone-idle mt-5" role="button" tabIndex={0}
              onClick={() => fileRef.current?.click()}
              onKeyDown={e => e.key === 'Enter' && fileRef.current?.click()}
              onDragOver={e => e.preventDefault()}
              onDrop={e => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) handleFile(f); }}>
              <div className="text-4xl font-black text-indigo-500">+</div>
              <div className="mt-2 font-bold">Drop OHLCV file here or click to browse</div>
              <div className="hint mt-1">CSV, TXT, TSV, XLSX, XLS, ODS, JSON, JSONL, PDF table, or chart image for OCR</div>
            </div>
            <input ref={fileRef} type="file" className="hidden" accept=".csv,.txt,.tsv,.xlsx,.xls,.ods,.json,.jsonl,.pdf,.png,.jpg,.jpeg,.webp,.bmp"
              onChange={e => { const f = e.target.files?.[0]; if (f) handleFile(f); e.target.value = ''; }} />
            <label className="label mt-5">Or paste CSV data</label>
            <textarea className="input min-h-[110px] font-mono text-xs" value={paste} onChange={e => setPaste(e.target.value)}
              placeholder={'date,open,high,low,close,volume\n2026-01-02,100,104,99,103,1200000'} />
            <button className="btn-secondary mt-3" disabled={!paste.trim()} onClick={() => {
              try { acceptTable(parseDelimited(paste, 'Pasted data'), 'PASTED', 'Pasted CSV data'); }
              catch (e) { setError(e instanceof Error ? e.message : String(e)); } }}>Load pasted data</button>
          </section>

          <section className="card p-6 xl:col-span-2">
            <h2 className="chart-title">Audit first, clean only on your approval</h2>
            <p className="chart-sub">Loading data never cleans it automatically.</p>
            {!table && <div className="chart-caption">Expected columns: date, open, high, low, close, volume. At least about 130 daily bars are recommended for indicators and walk-forward prediction.</div>}
            {table && <>
              <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
                <div className="rounded-2xl bg-slate-50 p-3 dark:bg-slate-800"><b>{rawBars.length}</b><div className="hint">raw bars</div></div>
                <div className="rounded-2xl bg-slate-50 p-3 dark:bg-slate-800"><b>{table.headers.length}</b><div className="hint">columns detected</div></div>
              </div>
              {table.warnings.map(w => <p key={w} className="hint mt-2">{w}</p>)}
              <div className="mt-4 grid grid-cols-2 gap-3">
                {(Object.keys(map) as (keyof ColumnMap)[]).map(k => (
                  <div key={k}><label className="label">{k} column</label>
                    <select className="input" value={map[k]} onChange={e => applyMap({ ...map, [k]: e.target.value })}>
                      <option value="">- none -</option>
                      {table.headers.map(h => <option key={h} value={h}>{h}</option>)}
                    </select></div>))}
              </div>
              {audit && <div className="mt-5 space-y-2">
                {audit.issues.length === 0 && <p className="chart-caption">Audit found no major issues. You can still apply standard sorting and validation.</p>}
                {audit.issues.map(issue => (
                  <label key={issue.id} className="flex cursor-pointer items-start gap-3 rounded-2xl border border-slate-200 p-3 dark:border-slate-800">
                    <input type="checkbox" checked={approved.has(issue.id)} onChange={e => {
                      const next = new Set(approved); e.target.checked ? next.add(issue.id) : next.delete(issue.id); setApproved(next); }} />
                    <span className="text-sm"><b>{issue.label}: {issue.count}</b><br /><span className="hint">{issue.detail} Fix: {issue.fix}</span></span>
                  </label>))}
              </div>}
              <button className="btn-primary mt-5 w-full" onClick={applyCleaning}>Approve and clean data</button>
              <div className="table-wrap mt-5 max-h-[260px]"><table className="data-table"><thead><tr>
                {table.headers.slice(0,7).map(h => <th key={h}>{h}</th>)}</tr></thead>
                <tbody>{table.rows.slice(0,8).map((r,i) => <tr key={i}>{table.headers.slice(0,7).map(h => <td key={h}>{r[h]}</td>)}</tr>)}</tbody></table></div>
            </>}
          </section>
        </main>
      )}

      {step === 1 && bars.length > 0 && visInd && (
        <main className="mt-5 space-y-5">
          <section className="card p-5">
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex-1"><h2 className="chart-title">{symbol} live-style chart</h2>
                <p className="chart-sub">{source}. Playback streams historical bars - it is not a live market feed.</p></div>
              <div className="segmented">{Object.keys(RANGES).map(r =>
                <button key={r} className={range === r ? 'seg-active' : ''} onClick={() => setRange(r)}>{r}</button>)}</div>
              <div className="segmented">
                <button className={chartType === 'candle' ? 'seg-active' : ''} onClick={() => setChartType('candle')}>Candles</button>
                <button className={chartType === 'line' ? 'seg-active' : ''} onClick={() => setChartType('line')}>Line</button>
              </div>
            </div>
            <div className="mt-3 flex flex-wrap gap-4 text-sm font-semibold">
              {[['SMA 20/50', showSma, setShowSma], ['EMA 12/26', showEma, setShowEma], ['Bollinger Bands', showBoll, setShowBoll], ['VWAP 20', showVwap, setShowVwap]]
                .map(([label, val, setter]: any) => <label key={label} className="flex items-center gap-2">
                  <input type="checkbox" checked={val} onChange={e => setter(e.target.checked)} />{label}</label>)}
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-3 rounded-2xl bg-slate-50 p-3 dark:bg-slate-800/70">
              <button className="btn-primary" onClick={() => { if (playIdx === null) setPlayIdx(Math.min(60, bars.length - 1)); setPlaying(p => !p); }}>
                {playing ? 'Pause playback' : playIdx === null ? 'Start historical playback' : 'Resume playback'}</button>
              <button className="btn-ghost" onClick={() => { setPlaying(false); setPlayIdx(null); }}>Show full history</button>
              <label className="text-sm font-semibold">Speed {speed}x
                <input type="range" min={1} max={20} value={speed} onChange={e => setSpeed(+e.target.value)} className="ml-2 w-32 align-middle" /></label>
              {playIdx !== null && <span className="chip">Bar {playIdx + 1}/{bars.length} - {bars[playIdx].date} - close {fmt$(bars[playIdx].close)}</span>}
            </div>
            <div className="mt-3">
              {chartType === 'candle'
                ? <CandleChart bars={visibleBars} overlays={overlays} anomalies={anomalySet} changepoints={cpSet}
                    forecast={playIdx === null ? best?.forecast : undefined} forecastDates={best ? futureDates(bars, best.forecast.length) : undefined}
                    lower={playIdx === null ? best?.lower : undefined} upper={playIdx === null ? best?.upper : undefined} dark={dark} height={440} />
                : <PanelChart title={`${symbol} close`} dates={visibleBars.map(b => b.date)} dark={dark} height={400}
                    series={[{ name:'Close', color:'#6366f1', values:visibleBars.map(b=>b.close) },
                      ...overlays.map(o => ({ name:o.name, color:o.color, values:o.values, dash:o.dash }))]} />}
            </div>
            <p className="chart-caption">How to read it: candles show open/high/low/close per bar, bars below show volume. Amber dots mark extreme return anomalies; violet lines mark mean-shift changepoints in log price.</p>
          </section>
          <section className="grid gap-5 xl:grid-cols-2">
            <div className="card p-5"><PanelChart title="RSI 14" dates={visibleBars.map(b=>b.date)} dark={dark} bounds={[0,100]}
              series={[{name:'RSI',color:'#8b5cf6',values:visInd.rsi}]} />
              <p className="chart-caption">RSI above 70 is conventionally overbought, below 30 oversold - context matters, it is not a signal by itself.</p></div>
            <div className="card p-5"><PanelChart title="MACD" dates={visibleBars.map(b=>b.date)} dark={dark} zeroLine
              series={[{name:'MACD',color:'#6366f1',values:visInd.macd.line},{name:'Signal',color:'#f59e0b',values:visInd.macd.signal},{name:'Histogram',color:'#0d9488',values:visInd.macd.hist,type:'bar'}]} />
              <p className="chart-caption">MACD compares EMA 12 and EMA 26; histogram sign shows short-term momentum direction.</p></div>
            <div className="card p-5"><PanelChart title="Stochastic and ATR" dates={visibleBars.map(b=>b.date)} dark={dark}
              series={[{name:'Stochastic %K',color:'#06b6d4',values:visInd.stoch.k},{name:'Stochastic %D',color:'#ec4899',values:visInd.stoch.d}]} />
              <p className="chart-caption">Stochastic locates close within the recent 14-bar range. ATR in the table measures typical bar range.</p></div>
            <div className="card p-5"><PanelChart title="Rolling volatility and drawdown" dates={visibleBars.map(b=>b.date)} dark={dark} unit="%"
              series={[{name:'Volatility ann.',color:'#f59e0b',values:visInd.vol},{name:'Drawdown',color:'#e11d48',values:visInd.dd}]} />
              <p className="chart-caption">Volatility is annualised from 20-bar log returns. Drawdown shows distance below the prior peak.</p></div>
          </section>
          <section className="card p-5">
            <h3 className="chart-title">Indicator snapshot</h3>
            <div className="table-wrap mt-3"><table className="data-table"><tbody>
              {indicatorRows.map(([k,v]) => <tr key={k}><td className="font-semibold">{k}</td><td>{v}</td></tr>)}
            </tbody></table></div>
            {anomalies.length > 0 && <p className="chart-caption">{anomalies.length} extreme return anomalies detected. Latest: {anomalies[anomalies.length-1].date} ({fmtPct(anomalies[anomalies.length-1].retPct)}, z {anomalies[anomalies.length-1].z.toFixed(1)}).</p>}
          </section>
        </main>
      )}

      {step === 2 && bars.length > 0 && (
        <main className="mt-5 space-y-5">
          <section className="card p-6">
            <h2 className="chart-title">Predict {symbol}</h2>
            <p className="chart-sub">Features use lags, returns, RSI, MACD, Bollinger position, stochastic, ATR, volatility, moving-average distance, range, gap, volume change and calendar - all past-only. Validation is walk-forward in time order, never shuffled.</p>
            <div className="mt-5 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {Object.entries(MODEL_LABELS).map(([key,label]) => (
                <label key={key} className={`model-card ${models.includes(key) ? 'model-on' : 'model-off'}`}>
                  <input type="checkbox" checked={models.includes(key)} onChange={e =>
                    setModels(m => e.target.checked ? [...m,key] : m.filter(x => x !== key))} />
                  <span><b className="block text-sm">{label}</b><span className="hint">
                    {key==='naive'?'Baseline: tomorrow equals today':key==='drift'?'Average historical return':key==='ridge'?'Regularised linear model on indicators':
                     key==='gboost'?'Gradient-boosted trees on indicator features':key==='forest'?'Bagged decision trees':'Trend extrapolation baseline'}</span></span>
                </label>))}
            </div>
            <div className="mt-5 grid gap-4 md:grid-cols-4">
              <div><label className="label">Forecast horizon (bars)</label>
                <input type="number" min={1} max={60} className="input" value={horizon} onChange={e => setHorizon(Math.max(1,Math.min(60,+e.target.value||1)))} /></div>
              <label className="flex items-end gap-2 pb-3 text-sm font-semibold">
                <input type="checkbox" checked={tune} onChange={e => setTune(e.target.checked)} /> Quick hyperparameter tuning</label>
              <div><label className="label">Tuning trials per model</label>
                <input type="number" min={3} max={30} className="input" value={trials} disabled={!tune} onChange={e => setTrials(Math.max(3,Math.min(30,+e.target.value||8)))} /></div>
              <button className="btn-primary self-end" disabled={!models.length} onClick={train}>Train and backtest</button>
            </div>
            {trainStatus && <p className="chart-caption">{trainStatus}</p>}
            <p className="hint mt-3">Tuning searches tree count, depth, learning rate, regularisation and subsampling using walk-forward RMSE. More trials take longer in your browser.</p>
          </section>
          {results.length > 0 && <>
            <section className="card p-5">
              <h3 className="chart-title">Model leaderboard - walk-forward backtest</h3>
              <div className="table-wrap mt-3"><table className="data-table"><thead><tr>
                <th>Model</th><th className="num">RMSE</th><th className="num">MAE</th><th className="num">MAPE</th>
                <th className="num">Direction acc.</th><th className="num">Next return</th><th className="num">Up probability</th><th></th></tr></thead>
                <tbody>{results.map(r => <tr key={r.model}>
                  <td className="font-semibold">{r.label}</td><td className="num">{r.rmse.toFixed(2)}</td>
                  <td className="num">{r.mae.toFixed(2)}</td><td className="num">{r.mape.toFixed(2)}%</td>
                  <td className="num">{r.dirAcc.toFixed(1)}%</td><td className="num">{fmtPct(r.nextRet*100)}</td>
                  <td className="num">{(r.upProb*100).toFixed(0)}%</td>
                  <td><button className="btn-ghost !px-3 !py-1.5" onClick={() => setSelectedModel(r.model)}>View</button></td></tr>)}</tbody></table></div>
              <p className="chart-caption">Direction accuracy near 50% means little directional edge. Up probability is a logistic transform of predicted return versus backtest residual volatility - treat it as a rough confidence score, not a calibrated guarantee.</p>
            </section>
            {best && <section className="card p-5">
              <h3 className="chart-title">{best.label} forecast</h3>
              <p className="chart-sub">Next {best.forecast.length} bars with residual-based 95% interval. Multi-step returns decay toward zero to avoid runaway extrapolation.</p>
              <CandleChart bars={bars.slice(-160)} overlays={[]} forecast={best.forecast} lower={best.lower} upper={best.upper}
                forecastDates={futureDates(bars,best.forecast.length)} dark={dark} height={420} />
              <div className="table-wrap mt-4 max-h-[300px]"><table className="data-table"><thead><tr>
                <th>Date</th><th className="num">Forecast</th><th className="num">Lower 95%</th><th className="num">Upper 95%</th></tr></thead>
                <tbody>{best.forecast.map((v,i) => <tr key={i}><td>{futureDates(bars,best.forecast.length)[i]}</td>
                  <td className="num">{fmt$(v)}</td><td className="num">{fmt$(best.lower[i])}</td><td className="num">{fmt$(best.upper[i])}</td></tr>)}</tbody></table></div>
            </section>}
            {best && <section className="card p-5">
              <PanelChart title={`${best.label} backtest - actual vs predicted close`} dark={dark} height={360}
                dates={best.backtest.map(r=>r.date)}
                series={[{name:'Actual',color:'#0d9488',values:best.backtest.map(r=>r.actual)},
                         {name:'Predicted',color:'#6366f1',values:best.backtest.map(r=>r.predicted),dash:true}]} />
              <p className="chart-caption">Each prediction was made by a model trained only on earlier bars. Close tracking of level does not prove directional edge - check direction accuracy in the leaderboard.</p>
            </section>}
          </>}
        </main>
      )}

      {step === 3 && bars.length > 0 && (
        <main className="mt-5 space-y-5">
          <section className="card p-6">
            <h2 className="chart-title">Strategy backtest</h2>
            <p className="chart-sub">Signals are computed at bar close and executed at next bar open. Costs and slippage are deducted on every trade.</p>
            <div className="mt-5 grid gap-4 md:grid-cols-2 xl:grid-cols-5">
              <div><label className="label">Rule</label><select className="input" value={rule} onChange={e => setRule(e.target.value)}>
                <option value="pred">Model predicted return</option><option value="ma">SMA 20 above SMA 50</option>
                <option value="rsi">RSI below threshold</option><option value="macd">MACD histogram positive</option>
                <option value="hold">Always invested</option></select></div>
              <div><label className="label">{rule === 'rsi' ? 'RSI threshold' : 'Predicted return threshold %'}</label>
                <input type="number" step="0.1" className="input" value={threshold} onChange={e => setThreshold(+e.target.value||0)} /></div>
              <div><label className="label">Transaction cost (bps)</label>
                <input type="number" min={0} className="input" value={costBps} onChange={e => setCostBps(Math.max(0,+e.target.value||0))} /></div>
              <div><label className="label">Slippage (bps)</label>
                <input type="number" min={0} className="input" value={slipBps} onChange={e => setSlipBps(Math.max(0,+e.target.value||0))} /></div>
              <button className="btn-primary self-end" onClick={backtestStrategy}>Run backtest</button>
            </div>
            {rule === 'pred' && !best && <p className="chart-caption">Train a model in Step 3 first so predicted-return signals exist, or choose an indicator rule.</p>}
          </section>
          {strategy && <>
            <section className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
              {[['Strategy return',fmtPct(strategy.totalRet),'after costs'],['Buy and hold',fmtPct(strategy.bhRet),'same window'],
                ['Sharpe',strategy.sharpe.toFixed(2),'annualised'],['Max drawdown',`${strategy.maxDd.toFixed(1)}%`,'peak to trough'],
                ['Win rate',`${strategy.winRate.toFixed(0)}%`,`${strategy.trades.length} trades`],
                ['Exposure',`${strategy.exposure.toFixed(0)}%`,'time invested']]
                .map(([l,v,s]) => <div key={l} className="kpi"><div className="kpi-label">{l}</div><div className="kpi-value">{v}</div><div className="kpi-sub">{s}</div></div>)}
            </section>
            <section className="card p-5">
              <PanelChart title="Equity curve - strategy vs buy and hold (start 100,000)" dark={dark} height={380}
                dates={strategy.equity.map(e=>e.date)}
                series={[{name:'Strategy',color:'#6366f1',values:strategy.equity.map(e=>e.value)},
                         {name:'Buy and hold',color:'#94a3b8',values:strategy.equity.map(e=>e.bh),dash:true}]} />
              <p className="chart-caption">Backtests ignore taxes, liquidity, corporate actions and survivorship bias, and can overfit the chosen rule. Research only.</p>
            </section>
            <section className="card p-5"><h3 className="chart-title">Trades</h3>
              <div className="table-wrap mt-3"><table className="data-table"><thead><tr>
                <th>Entry</th><th>Exit</th><th className="num">Entry price</th><th className="num">Exit price</th><th className="num">Return</th><th className="num">Bars</th></tr></thead>
                <tbody>{strategy.trades.slice(-100).map((t,i) => <tr key={i}><td>{t.entryDate}</td><td>{t.exitDate}</td>
                  <td className="num">{fmt$(t.entry)}</td><td className="num">{fmt$(t.exit)}</td>
                  <td className="num">{fmtPct(t.retPct)}</td><td className="num">{t.bars}</td></tr>)}
                  {strategy.trades.length === 0 && <tr><td colSpan={6}>No completed trades under this rule.</td></tr>}</tbody></table></div>
            </section>
          </>}
        </main>
      )}

      {step === 4 && bars.length > 0 && (
        <main className="mt-5 grid gap-5 xl:grid-cols-2">
          <section className="card p-6">
            <h2 className="chart-title">AI analyst</h2>
            <p className="chart-sub">Optional Cohere explanation grounded in computed indicators and metrics. Without a key, a local grounded analyst runs instead. The key stays in this browser session and is never exported.</p>
            <label className="label mt-4">Cohere API key (optional)</label>
            <input type="password" className="input" value={cohereKey} onChange={e => setCohereKey(e.target.value)}
              placeholder="Paste your own key - or leave empty for local analyst" autoComplete="off" />
            <div className="mt-3 flex flex-wrap gap-3">
              <button className="btn-primary" disabled={analystBusy} onClick={runAnalyst}>{analystBusy ? 'Analysing...' : 'Generate analyst note'}</button>
              <button className="btn-ghost" onClick={() => { setCohereKey(''); sessionStorage.removeItem('signalscope-cohere-key'); }}>Clear key</button>
            </div>
            {analyst && <div className="chart-caption whitespace-pre-wrap">{analyst}</div>}
          </section>
          <section className="card p-6">
            <h2 className="chart-title">Report and export</h2>
            <p className="chart-sub">Everything is generated locally from your data and computed results.</p>
            <div className="mt-5 grid gap-3 sm:grid-cols-2">
              <button className="btn-ghost" onClick={() => download(`${symbol||'stock'}-cleaned-ohlcv.csv`, barsCsv(bars), 'text/csv')}>Cleaned OHLCV CSV</button>
              <button className="btn-ghost" disabled={!best} onClick={() => best && download(`${symbol}-forecast.csv`, forecastCsv(bars,best), 'text/csv')}>Forecast CSV</button>
              <button className="btn-ghost" disabled={!strategy} onClick={() => strategy && download(`${symbol}-trades.csv`, tradesCsv(strategy), 'text/csv')}>Trades CSV</button>
              <button className="btn-ghost" onClick={() => download(`${symbol}-report.md`,
                reportMd({ symbol, source, bars, auditNotes: cleanNotes, results, strategy, strategyRule: rule, analyst }), 'text/markdown')}>Markdown report</button>
              <button className="btn-ghost" onClick={() => download(`${symbol}-notebook.ipynb`, notebookJson(symbol), 'application/json')}>Python notebook (.ipynb)</button>
              <button className="btn-ghost" onClick={() => setStep(1)}>Back to live chart</button>
            </div>
            <div className="chart-caption">
              Data source: {source || '-'}<br />
              Bars: {bars.length} ({bars[0]?.date} to {last?.date})<br />
              {cleanNotes.length ? <>Cleaning log: {cleanNotes.join(' ')}</> : 'No cleaning notes yet.'}
            </div>
          </section>
        </main>
      )}

      <footer className="mt-10 text-center text-xs text-slate-500 dark:text-slate-400">
        SignalScope Finance - in-browser data science for stock time series. Delayed or user-supplied data only; not a live feed and not financial advice.
      </footer>
    </div>
  );
}
