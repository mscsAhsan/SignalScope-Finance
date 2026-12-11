
// SignalScope Finance engine: ingestion helpers, audit/cleaning, technical
// indicators, leakage-safe feature engineering, forecasting models,
// walk-forward backtesting, strategy backtesting and anomaly detection.
// All computation is local to the browser. No market data is fabricated.
import { mean, std, quantile, mulberry32, changepoints } from './stats';

export interface Bar { date: string; t: number; open: number; high: number; low: number; close: number; volume: number; }
export type RawTable = { headers: string[]; rows: Record<string, string>[]; source: string; warnings: string[] };
export interface ColumnMap { date: string; open: string; high: string; low: string; close: string; volume: string; }
export interface AuditIssue { id: string; label: string; count: number; detail: string; fix: string; }
export interface AuditResult { issues: AuditIssue[]; rows: number; gaps: number; duplicates: number; missing: number; ohlcBad: number; nonPositive: number; }
export interface CleanDiff { before: number; after: number; removed: number; repaired: number; notes: string[]; }

export const fmt$ = (v: number, d = 2) => Number.isFinite(v) ? v.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d }) : '-';
export const fmtPct = (v: number, d = 2) => Number.isFinite(v) ? `${v >= 0 ? '+' : ''}${v.toFixed(d)}%` : '-';
export const fmtVol = (v: number) => !Number.isFinite(v) || !v ? '-' : v >= 1e9 ? `${(v/1e9).toFixed(2)}B` : v >= 1e6 ? `${(v/1e6).toFixed(2)}M` : v >= 1e3 ? `${(v/1e3).toFixed(1)}K` : String(Math.round(v));

export function parseNumber(raw: unknown): number {
  if (typeof raw === 'number') return raw;
  if (raw === null || raw === undefined) return NaN;
  const s = String(raw).trim().replace(/[$€£¥,]/g, '').replace(/%$/, '').replace(/^\((.*)\)$/, '-$1');
  if (!s || /^(na|n\/a|null|-|--)$/i.test(s)) return NaN;
  const mult = /[kmb]$/i.test(s) ? ({ k: 1e3, m: 1e6, b: 1e9 } as Record<string, number>)[s.slice(-1).toLowerCase()] : 1;
  const v = parseFloat(mult === 1 ? s : s.slice(0, -1));
  return Number.isFinite(v) ? v * mult : NaN;
}
export function parseDate(raw: unknown): number {
  if (raw instanceof Date) return raw.getTime();
  const s = String(raw ?? '').trim();
  if (!s) return NaN;
  // Excel serial date
  if (/^\d{5}(\.\d+)?$/.test(s)) { const n = parseFloat(s); if (n > 20000 && n < 80000) return Date.UTC(1899, 11, 30) + n * 86400000; }
  let t = Date.parse(s);
  if (Number.isFinite(t)) return t;
  const m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})/);
  if (m) { const y = m[3].length === 2 ? 2000 + +m[3] : +m[3]; t = Date.UTC(y, +m[2] - 1, +m[1]); if (Number.isFinite(t)) return t; }
  return NaN;
}
export const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

export function sniffDelimiter(text: string): string {
  const first = text.split(/\r?\n/).filter(l => l.trim()).slice(0, 5).join('\n');
  const counts = [',', ';', '\t', '|'].map(d => [d, first.split(d).length - 1] as const);
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 0 ? counts[0][0] : ',';
}
export function parseDelimited(text: string, source: string): RawTable {
  const delim = sniffDelimiter(text);
  const lines = text.split(/\r?\n/).filter(l => l.trim().length);
  if (lines.length < 2) throw new Error('Not enough rows found. A header row plus data rows are needed.');
  const split = (line: string) => {
    const out: string[] = []; let cur = '', q = false;
    for (let i = 0; i < line.length; i++) { const c = line[i];
      if (c === '"') { if (q && line[i+1] === '"') { cur += '"'; i++; } else q = !q; }
      else if (c === delim && !q) { out.push(cur.trim()); cur = ''; } else cur += c; }
    out.push(cur.trim()); return out;
  };
  let headers = split(lines[0]).map((h, i) => h || `col_${i+1}`);
  let start = 1;
  // header detection: if first row is mostly numeric/date, synthesise headers
  const numericish = headers.filter(h => Number.isFinite(parseNumber(h)) || Number.isFinite(parseDate(h))).length;
  if (numericish >= Math.max(2, headers.length - 1)) { headers = headers.map((_, i) => ['date','open','high','low','close','volume'][i] || `col_${i+1}`); start = 0; }
  const rows = lines.slice(start).map(l => { const cells = split(l); const r: Record<string,string> = {}; headers.forEach((h, i) => r[h] = cells[i] ?? ''); return r; });
  return { headers, rows, source, warnings: delim !== ',' ? [`Delimiter detected: ${delim === '\t' ? 'tab' : delim}`] : [] };
}
export function parseJsonTable(text: string, source: string): RawTable {
  const data = JSON.parse(text);
  const arr = Array.isArray(data) ? data : (data.data || data.results || data.bars || data.history || null);
  if (!Array.isArray(arr) || !arr.length) throw new Error('JSON must be an array of objects (or contain data/results/bars array).');
  const flat = arr.map((o: any) => { const r: Record<string,string> = {}; if (o && typeof o === 'object') for (const [k,v] of Object.entries(o)) r[k] = v && typeof v === 'object' ? JSON.stringify(v) : String(v ?? ''); return r; });
  const headers = [...new Set(flat.flatMap(r => Object.keys(r)))];
  return { headers, rows: flat, source, warnings: [] };
}
export function parseJsonLines(text: string, source: string): RawTable {
  const rows = text.split(/\r?\n/).filter(l => l.trim()).map(l => JSON.parse(l));
  return parseJsonTable(JSON.stringify(rows), source);
}
// Extract a table from free text (PDF/OCR): lines with a date plus numbers.
export function tableFromText(text: string, source: string): RawTable {
  const rows: Record<string,string>[] = [];
  for (const line of text.split(/\r?\n/)) {
    const dm = line.match(/(\d{4}-\d{2}-\d{2}|\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{2,4})/);
    if (!dm) continue;
    const nums = (line.slice((dm.index||0) + dm[0].length).match(/-?\$?[\d,]+\.?\d*/g) || []).map(s => s.replace(/[$,]/g,''));
    if (nums.length < 1) continue;
    const r: Record<string,string> = { date: dm[1] };
    ['open','high','low','close','volume'].forEach((k,i) => { if (nums[i] !== undefined) r[k] = nums[i]; });
    if (nums.length === 1) { r.close = nums[0]; delete r.open; }
    rows.push(r);
  }
  if (rows.length < 5) throw new Error(`Only ${rows.length} dated numeric rows could be extracted from the text. Try a clearer file or CSV export.`);
  const headers = [...new Set(rows.flatMap(r => Object.keys(r)))];
  return { headers, rows, source, warnings: ['Table reconstructed from extracted text - verify columns before training.'] };
}
export function autoMap(headers: string[]): ColumnMap {
  const find = (...names: string[]) => headers.find(h => names.includes(h.toLowerCase().trim())) || headers.find(h => names.some(n => h.toLowerCase().includes(n))) || '';
  const close = find('close','adj close','adjclose','price','value','last');
  return { date: find('date','time','timestamp','day'), open: find('open'), high: find('high'), low: find('low'), close, volume: find('volume','vol','qty','quantity') };
}
export function rowsToBars(table: RawTable, map: ColumnMap): Bar[] {
  return table.rows.map(r => {
    const t = parseDate(r[map.date]);
    const close = parseNumber(r[map.close]);
    const open = map.open ? parseNumber(r[map.open]) : close;
    const high = map.high ? parseNumber(r[map.high]) : Math.max(open, close);
    const low = map.low ? parseNumber(r[map.low]) : Math.min(open, close);
    const volume = map.volume ? parseNumber(r[map.volume]) : NaN;
    return { date: Number.isFinite(t) ? isoDay(t) : String(r[map.date] ?? ''), t, open, high, low, close, volume };
  });
}
export function auditBars(bars: Bar[]): AuditResult {
  const issues: AuditIssue[] = [];
  const valid = bars.filter(b => Number.isFinite(b.t));
  const missing = bars.filter(b => !Number.isFinite(b.t) || !Number.isFinite(b.close)).length;
  const seen = new Map<number, number>(); valid.forEach(b => seen.set(b.t, (seen.get(b.t)||0)+1));
  const duplicates = [...seen.values()].filter(v => v > 1).reduce((s,v) => s+v-1, 0);
  const ohlcBad = valid.filter(b => [b.open,b.high,b.low,b.close].every(Number.isFinite) && (b.high < b.low || b.high < Math.max(b.open,b.close) - 1e-9 || b.low > Math.min(b.open,b.close) + 1e-9)).length;
  const nonPositive = valid.filter(b => b.close <= 0 || b.open <= 0).length;
  const sorted = [...valid].sort((a,b) => a.t-b.t);
  let gaps = 0; for (let i=1;i<sorted.length;i++) if (sorted[i].t - sorted[i-1].t > 4*86400000) gaps++;
  const unsorted = bars.some((b,i) => i>0 && Number.isFinite(b.t) && Number.isFinite(bars[i-1].t) && b.t < bars[i-1].t);
  const noVol = valid.filter(b => !Number.isFinite(b.volume)).length;
  const jumps = valid.filter((b,i) => i>0 && valid[i-1].close>0 && Math.abs(b.close/valid[i-1].close-1) > 0.35).length;
  if (missing) issues.push({ id:'missing', label:'Missing date or close', count:missing, detail:'Rows that cannot be placed on the time axis or have no close price.', fix:'Drop unusable rows; interpolate short close gaps only if you approve.' });
  if (duplicates) issues.push({ id:'dupes', label:'Duplicate dates', count:duplicates, detail:'Same trading date appears more than once.', fix:'Keep the last bar for each date.' });
  if (ohlcBad) issues.push({ id:'ohlc', label:'OHLC inconsistencies', count:ohlcBad, detail:'High/low do not bracket open and close.', fix:'Repair high = max(OHLC), low = min(OHLC).' });
  if (nonPositive) issues.push({ id:'nonpos', label:'Non-positive prices', count:nonPositive, detail:'Zero or negative prices are not valid for returns/log features.', fix:'Drop those bars.' });
  if (unsorted) issues.push({ id:'unsorted', label:'Rows not sorted by date', count:1, detail:'Time order matters for indicators and backtests.', fix:'Sort ascending by date.' });
  if (gaps) issues.push({ id:'gaps', label:'Calendar gaps over 4 days', count:gaps, detail:'May be weekends/holidays or missing data. Gaps are reported, not filled by default.', fix:'Keep as-is (trading calendar) unless you choose interpolation.' });
  if (noVol) issues.push({ id:'novol', label:'Missing volume', count:noVol, detail:'Volume indicators (OBV, VWAP) will use available bars only.', fix:'Fill missing volume with 0 and flag in report.' });
  if (jumps) issues.push({ id:'jumps', label:'Extreme one-bar jumps over 35%', count:jumps, detail:'Possible splits, bad ticks or real crashes. Review before training.', fix:'Keep but flag; optional winsorise returns in features.' });
  return { issues, rows: bars.length, gaps, duplicates, missing, ohlcBad, nonPositive };
}
export function cleanBars(bars: Bar[], approved: Set<string>): { bars: Bar[]; diff: CleanDiff } {
  const notes: string[] = []; let repaired = 0;
  let out = bars.filter(b => Number.isFinite(b.t) && Number.isFinite(b.close));
  if (approved.has('nonpos')) { const n0 = out.length; out = out.filter(b => b.close > 0 && (b.open > 0 || !Number.isFinite(b.open))); notes.push(`Dropped ${n0-out.length} non-positive price bar(s).`); }
  out = out.map(b => ({ ...b, open: Number.isFinite(b.open) ? b.open : b.close, high: Number.isFinite(b.high) ? b.high : Math.max(b.open||b.close,b.close), low: Number.isFinite(b.low) ? b.low : Math.min(b.open||b.close,b.close), volume: Number.isFinite(b.volume) ? b.volume : 0 }));
  if (approved.has('ohlc')) out = out.map(b => { const hi = Math.max(b.open,b.high,b.low,b.close), lo = Math.min(b.open,b.high,b.low,b.close); if (hi!==b.high||lo!==b.low) repaired++; return { ...b, high: hi, low: lo }; });
  out.sort((a,b) => a.t-b.t);
  if (approved.has('dupes')) { const m = new Map<number,Bar>(); out.forEach(b => m.set(b.t,b)); const n0=out.length; out=[...m.values()].sort((a,b)=>a.t-b.t); notes.push(`Removed ${n0-out.length} duplicate date bar(s), kept last.`); }
  if (approved.has('missing')) notes.push('Unusable rows dropped; no prices were invented.');
  if (approved.has('novol')) notes.push('Missing volume filled with 0.');
  if (repaired) notes.push(`Repaired OHLC brackets on ${repaired} bar(s).`);
  notes.push('Sorted ascending by date.');
  return { bars: out, diff: { before: bars.length, after: out.length, removed: bars.length-out.length, repaired, notes } };
}

// ---------- Technical indicators (past-only) ----------
export const sma = (v: number[], p: number) => v.map((_,i) => i < p-1 ? null : mean(v.slice(i-p+1,i+1)));
export function ema(v: number[], p: number): (number|null)[] { const k=2/(p+1); const out:(number|null)[]=[]; let e: number|null=null;
  for (let i=0;i<v.length;i++){ e = e===null ? v[i] : v[i]*k+e*(1-k); out.push(i<p-1?null:e); } return out; }
export function rsi(close: number[], p=14): (number|null)[] { const out:(number|null)[]=Array(close.length).fill(null); let g=0,l=0;
  for (let i=1;i<close.length;i++){ const d=close[i]-close[i-1]; const up=Math.max(d,0), dn=Math.max(-d,0);
    if (i<=p){ g+=up/p; l+=dn/p; if(i===p) out[i]= l===0?100:100-100/(1+g/l); }
    else { g=(g*(p-1)+up)/p; l=(l*(p-1)+dn)/p; out[i]= l===0?100:100-100/(1+g/l); } } return out; }
export function macd(close: number[]) { const e12=ema(close,12), e26=ema(close,26);
  const line=close.map((_,i)=> e12[i]!==null&&e26[i]!==null ? (e12[i] as number)-(e26[i] as number) : null);
  const vals=line.map(v=>v??0); const sigRaw=ema(vals,9);
  const signal=line.map((v,i)=> v===null?null:sigRaw[i]); const hist=line.map((v,i)=> v===null||signal[i]===null?null:v-(signal[i] as number));
  return { line, signal, hist }; }
export function bollinger(close: number[], p=20, k=2) { const mid=sma(close,p);
  const upper=close.map((_,i)=> mid[i]===null?null:(mid[i] as number)+k*std(close.slice(i-p+1,i+1)));
  const lower=close.map((_,i)=> mid[i]===null?null:(mid[i] as number)-k*std(close.slice(i-p+1,i+1)));
  return { mid, upper, lower }; }
export function stochastic(bars: Bar[], p=14) { const k:(number|null)[]=[], d:(number|null)[]=[];
  for (let i=0;i<bars.length;i++){ if(i<p-1){k.push(null);continue;} const w=bars.slice(i-p+1,i+1);
    const hi=Math.max(...w.map(b=>b.high)), lo=Math.min(...w.map(b=>b.low));
    k.push(hi===lo?50:100*(bars[i].close-lo)/(hi-lo)); }
  for (let i=0;i<bars.length;i++){ const w=k.slice(Math.max(0,i-2),i+1).filter((x):x is number=>x!==null); d.push(i< p+1||w.length<3?null:mean(w)); }
  return { k, d }; }
export function atr(bars: Bar[], p=14): (number|null)[] { const tr=bars.map((b,i)=> i===0? b.high-b.low : Math.max(b.high-b.low, Math.abs(b.high-bars[i-1].close), Math.abs(b.low-bars[i-1].close)));
  const out:(number|null)[]=[]; let a: number|null=null;
  for (let i=0;i<tr.length;i++){ if(i<p-1){out.push(null);continue;} a = a===null? mean(tr.slice(0,p)) : (a*(p-1)+tr[i])/p; out.push(a); } return out; }
export function obv(bars: Bar[]) { let s=0; return bars.map((b,i)=>{ if(i>0) s += b.close>bars[i-1].close? b.volume : b.close<bars[i-1].close? -b.volume:0; return s; }); }
export function vwap(bars: Bar[], p=20): (number|null)[] { return bars.map((_,i)=>{ if(i<p-1) return null; const w=bars.slice(i-p+1,i+1);
  const vol=w.reduce((s,b)=>s+(b.volume||0),0); if(!vol) return null;
  return w.reduce((s,b)=>s+((b.high+b.low+b.close)/3)*(b.volume||0),0)/vol; }); }
export const returnsOf = (close: number[]) => close.map((c,i)=> i===0||close[i-1]<=0?0:c/close[i-1]-1);
export const logReturnsOf = (close: number[]) => close.map((c,i)=> i===0||close[i-1]<=0||c<=0?0:Math.log(c/close[i-1]));
export function rollingVol(close: number[], p=20) { const r=logReturnsOf(close);
  return close.map((_,i)=> i<p? null : std(r.slice(i-p+1,i+1))*Math.sqrt(252)*100); }
export function drawdown(close: number[]) { let peak=-Infinity; return close.map(c=>{ peak=Math.max(peak,c); return peak? (c/peak-1)*100:0; }); }
export function supportResistance(bars: Bar[], look=5) { const sup:number[]=[], res:number[]=[];
  for (let i=look;i<bars.length-look;i++){ const w=bars.slice(i-look,i+look+1);
    if (bars[i].low===Math.min(...w.map(b=>b.low))) sup.push(bars[i].low);
    if (bars[i].high===Math.max(...w.map(b=>b.high))) res.push(bars[i].high); }
  const cluster=(a:number[])=>{ const s=[...a].sort((x,y)=>x-y); const out:number[]=[];
    for(const v of s){ if(!out.length||Math.abs(v-out[out.length-1])/out[out.length-1]>0.01) out.push(v); } return out; };
  const last=bars[bars.length-1]?.close||0;
  return { support: cluster(sup).filter(v=>v<last).slice(-3), resistance: cluster(res).filter(v=>v>last).slice(0,3) }; }
export interface Indicators { sma20:(number|null)[]; sma50:(number|null)[]; ema12:(number|null)[]; ema26:(number|null)[];
  rsi:(number|null)[]; macd:ReturnType<typeof macd>; boll:ReturnType<typeof bollinger>; stoch:ReturnType<typeof stochastic>;
  atr:(number|null)[]; obv:number[]; vwap:(number|null)[]; returns:number[]; vol:(number|null)[]; dd:number[]; }
export function computeIndicators(bars: Bar[]): Indicators { const close=bars.map(b=>b.close);
  return { sma20:sma(close,20), sma50:sma(close,50), ema12:ema(close,12), ema26:ema(close,26), rsi:rsi(close),
    macd:macd(close), boll:bollinger(close), stoch:stochastic(bars), atr:atr(bars), obv:obv(bars), vwap:vwap(bars),
    returns:returnsOf(close), vol:rollingVol(close), dd:drawdown(close) }; }
export function trendLabel(bars: Bar[], ind: Indicators): string { const i=bars.length-1; if(i<0) return '-';
  const s20=ind.sma20[i], s50=ind.sma50[i], c=bars[i].close;
  if(s20===null||s50===null) return 'Not enough history';
  if(c>s20&&s20>s50) return 'Uptrend';
  if(c<s20&&s20<s50) return 'Downtrend';
  return 'Sideways / mixed'; }

// ---------- Feature engineering + models ----------
export const FEATURE_NAMES = ['ret1','ret5','ret10','ret20','logret1','rsi14','macdHist','bbPos','stochK','atrPct','vol20','distSma20','distSma50','rangePct','gapPct','volChange','dow','month'];
export function featureMatrix(bars: Bar[], ind: Indicators): (number[]|null)[] {
  const close=bars.map(b=>b.close);
  return bars.map((b,i)=>{
    if (i<50) return null;
    const r=(k:number)=> close[i-k]>0? close[i]/close[i-k]-1:0;
    const bbU=ind.boll.upper[i], bbL=ind.boll.lower[i];
    const d=new Date(b.t);
    const f=[r(1),r(5),r(10),r(20), i>0&&close[i-1]>0?Math.log(close[i]/close[i-1]):0,
      (ind.rsi[i]??50)/100, (ind.macd.hist[i]??0)/(close[i]||1),
      bbU!==null&&bbL!==null&&bbU>bbL? (close[i]-bbL)/(bbU-bbL):0.5,
      (ind.stoch.k[i]??50)/100, (ind.atr[i]??0)/(close[i]||1), (ind.vol[i]??0)/100,
      ind.sma20[i]? close[i]/(ind.sma20[i] as number)-1:0, ind.sma50[i]? close[i]/(ind.sma50[i] as number)-1:0,
      close[i]? (b.high-b.low)/close[i]:0, i>0&&close[i-1]? b.open/close[i-1]-1:0,
      i>0&&bars[i-1].volume? Math.log1p(b.volume)-Math.log1p(bars[i-1].volume):0,
      d.getUTCDay()/6, d.getUTCMonth()/11];
    return f.every(Number.isFinite)? f:null;
  });
}
function solveRidge(X:number[][], y:number[], lambda:number){ const k=X[0].length;
  const A=Array.from({length:k},()=>Array(k).fill(0)), b=Array(k).fill(0);
  X.forEach((row,i)=>{ for(let a=0;a<k;a++){ b[a]+=row[a]*y[i]; for(let c=0;c<k;c++) A[a][c]+=row[a]*row[c]; }});
  for(let a=0;a<k;a++) A[a][a]+= a===0?1e-8:lambda;
  for(let col=0;col<k;col++){ let piv=col; for(let r=col+1;r<k;r++) if(Math.abs(A[r][col])>Math.abs(A[piv][col])) piv=r;
    [A[col],A[piv]]=[A[piv],A[col]]; [b[col],b[piv]]=[b[piv],b[col]];
    const d=A[col][col]||1e-12; for(let j=col;j<k;j++) A[col][j]/=d; b[col]/=d;
    for(let r=0;r<k;r++) if(r!==col){ const f=A[r][col]; for(let j=col;j<k;j++) A[r][j]-=f*A[col][j]; b[r]-=f*b[col]; } }
  return b; }
interface TreeNode { feat:number; thr:number; left:TreeNode|null; right:TreeNode|null; value:number; }
function buildTree(X:number[][], y:number[], idx:number[], depth:number, maxDepth:number, minLeaf:number, rng:()=>number, colsample:number): TreeNode {
  const value=mean(idx.map(i=>y[i]));
  if(depth>=maxDepth||idx.length<minLeaf*2) return {feat:-1,thr:0,left:null,right:null,value};
  const k=X[0].length; const feats=[...Array(k).keys()].filter(()=>rng()<colsample);
  if(!feats.length) feats.push(Math.floor(rng()*k));
  let best:{feat:number;thr:number;score:number;left:number[];right:number[]}|null=null;
  const totalVar=idx.reduce((s,i)=>s+(y[i]-value)**2,0);
  for(const f of feats){ const vals=[...new Set(idx.map(i=>X[i][f]))].sort((a,b)=>a-b);
    const cand=vals.length>24? Array.from({length:24},(_,q)=>vals[Math.floor((q+1)*vals.length/25)]):vals.slice(0,-1);
    for(const thr of cand){ const L=idx.filter(i=>X[i][f]<=thr), R=idx.filter(i=>X[i][f]>thr);
      if(L.length<minLeaf||R.length<minLeaf) continue;
      const ml=mean(L.map(i=>y[i])), mr=mean(R.map(i=>y[i]));
      const sse=L.reduce((s,i)=>s+(y[i]-ml)**2,0)+R.reduce((s,i)=>s+(y[i]-mr)**2,0);
      if(!best||sse<best.score) best={feat:f,thr,score:sse,left:L,right:R}; } }
  if(!best||best.score>=totalVar-1e-12) return {feat:-1,thr:0,left:null,right:null,value};
  return { feat:best.feat, thr:best.thr, value,
    left:buildTree(X,y,best.left,depth+1,maxDepth,minLeaf,rng,colsample),
    right:buildTree(X,y,best.right,depth+1,maxDepth,minLeaf,rng,colsample) };
}
const treePredict=(n:TreeNode,x:number[]):number=> n.feat<0||!n.left||!n.right? n.value : treePredict(x[n.feat]<=n.thr?n.left:n.right,x);
export interface ModelParams { trees:number; depth:number; lr:number; lambda:number; subsample:number; }
export const DEFAULT_PARAMS: ModelParams = { trees:160, depth:3, lr:0.06, lambda:1.0, subsample:0.8 };
type Fitted = { kind:string; predict:(x:number[])=>number; params?:ModelParams };
function fitModel(kind:string, X:number[][], y:number[], params:ModelParams, seed=7): Fitted {
  const rng=mulberry32(seed);
  // standardise using train window only (leakage-safe)
  const k=X[0].length, mu=Array(k).fill(0), sd=Array(k).fill(1);
  for(let j=0;j<k;j++){ mu[j]=mean(X.map(r=>r[j])); sd[j]=std(X.map(r=>r[j]))||1; }
  const Z=X.map(r=>r.map((v,j)=>(v-mu[j])/sd[j]));
  const z=(x:number[])=>x.map((v,j)=>(v-mu[j])/sd[j]);
  if(kind==='ridge'){ const beta=solveRidge(Z.map(r=>[1,...r]),y,params.lambda);
    return {kind,params,predict:x=>beta[0]+z(x).reduce((s,v,j)=>s+v*beta[j+1],0)}; }
  if(kind==='forest'){ const trees:TreeNode[]=[];
    for(let t=0;t<Math.min(params.trees,120);t++){ const idx=Array.from({length:Z.length},()=>Math.floor(rng()*Z.length));
      trees.push(buildTree(Z,y,idx,0,params.depth+3,5,rng,0.6)); }
    return {kind,params,predict:x=>mean(trees.map(tr=>treePredict(tr,z(x))))}; }
  // gradient boosting on residuals (histogram-free exact splits, capped candidates)
  const base=mean(y); let pred=Array(Z.length).fill(base); const trees:TreeNode[]=[];
  for(let t=0;t<params.trees;t++){ const resid=y.map((v,i)=>v-pred[i]);
    const idx=Z.map((_,i)=>i).filter(()=>rng()<params.subsample);
    const tree=buildTree(Z,resid,idx.length>40?idx:Z.map((_,i)=>i),0,params.depth,10,rng,0.85);
    trees.push(tree); pred=pred.map((p,i)=>p+params.lr*treePredict(tree,Z[i])); }
  return {kind,params,predict:x=>base+params.lr*trees.reduce((s,tr)=>s+treePredict(tr,z(x)),0)};
}
export interface BacktestRow { date:string; actual:number; predicted:number; actualRet:number; predRet:number; }
export interface ModelResult { model:string; label:string; rmse:number; mae:number; mape:number; dirAcc:number;
  forecast:number[]; lower:number[]; upper:number[]; backtest:BacktestRow[]; params:ModelParams; nextRet:number; upProb:number; }
export interface PredictConfig { horizon:number; models:string[]; tune:boolean; trials:number; params:ModelParams; }
export const MODEL_LABELS: Record<string,string> = { naive:'Naive (last close)', drift:'Drift', ridge:'Ridge AR + indicators',
  gboost:'Gradient Boosting', forest:'Random Forest', holt:'Holt trend (generic)' };
export function runPrediction(bars:Bar[], cfg:PredictConfig, onProgress?:(msg:string,pct:number)=>void): ModelResult[] {
  const ind=computeIndicators(bars); const feats=featureMatrix(bars,ind); const close=bars.map(b=>b.close);
  const usable:number[]=[]; feats.forEach((f,i)=>{ if(f&&i+1<bars.length) usable.push(i); });
  if(usable.length<80) throw new Error('Need at least about 130 bars for indicator features plus walk-forward backtest. Load more history.');
  const X=usable.map(i=>feats[i] as number[]); const yRet=usable.map(i=>close[i+1]/close[i]-1);
  const results:ModelResult[]=[];
  const folds=5; const testStart=Math.floor(usable.length*0.55);
  const foldSize=Math.max(10,Math.floor((usable.length-testStart)/folds));
  const evalModel=(kind:string,params:ModelParams)=>{
    const rows:BacktestRow[]=[];
    for(let f=0;f<folds;f++){ const cut=testStart+f*foldSize; const end=Math.min(usable.length,cut+foldSize);
      if(cut<60||end<=cut) continue;
      let predictRet:(x:number[],i:number)=>number;
      if(kind==='naive') predictRet=()=>0;
      else if(kind==='drift'){ const d=mean(yRet.slice(0,cut)); predictRet=()=>d; }
      else if(kind==='holt'){ predictRet=(_x,i)=>{ const w=close.slice(Math.max(0,usable[i]-20),usable[i]+1);
          return w.length>1? Math.pow(w[w.length-1]/w[0],1/(w.length-1))-1:0; }; }
      else { const m=fitModel(kind,X.slice(0,cut),yRet.slice(0,cut),params,11+f); predictRet=x=>m.predict(x); }
      for(let j=cut;j<end;j++){ const i=usable[j]; const pr=predictRet(X[j],j);
        rows.push({date:bars[i+1].date,actual:close[i+1],predicted:close[i]*(1+pr),actualRet:yRet[j],predRet:pr}); } }
    const errs=rows.map(r=>r.predicted-r.actual);
    const rmse=Math.sqrt(mean(errs.map(e=>e*e))), mae=mean(errs.map(Math.abs));
    const mape=mean(rows.map(r=>Math.abs((r.predicted-r.actual)/r.actual)))*100;
    const dirAcc=rows.length? rows.filter(r=>Math.sign(r.predRet)===Math.sign(r.actualRet)||r.predRet===0).length/rows.length*100:0;
    return {rows,rmse,mae,mape,dirAcc};
  };
  cfg.models.forEach((kind,mi)=>{
    onProgress?.(`Backtesting ${MODEL_LABELS[kind]||kind}`, Math.round(mi/Math.max(1,cfg.models.length)*80));
    let params={...cfg.params};
    if(cfg.tune && (kind==='gboost'||kind==='forest'||kind==='ridge')){
      const rng=mulberry32(99); let bestScore=Infinity;
      for(let t=0;t<Math.max(3,cfg.trials);t++){ const cand:ModelParams={ trees:60+Math.floor(rng()*220), depth:2+Math.floor(rng()*4),
          lr:0.02+rng()*0.12, lambda:Math.pow(10,-2+rng()*3), subsample:0.6+rng()*0.4 };
        const ev=evalModel(kind,cand); const score=ev.rmse - ev.dirAcc*0.001;
        if(score<bestScore){bestScore=score;params=cand;} }
    }
    const ev=evalModel(kind,params);
    // final fit on all usable data, recursive multi-step via return persistence with decay
    let nextRet=0;
    const lastFeat=feats[bars.length-1]||feats[usable[usable.length-1]] as number[];
    if(kind==='naive') nextRet=0;
    else if(kind==='drift') nextRet=mean(yRet);
    else if(kind==='holt'){ const w=close.slice(-21); nextRet=Math.pow(w[w.length-1]/w[0],1/(w.length-1))-1; }
    else nextRet=fitModel(kind,X,yRet,params,123).predict(lastFeat as number[]);
    const residStd=std(ev.rows.map(r=>r.actualRet-r.predRet))||0.01;
    const forecast:number[]=[],lower:number[]=[],upper:number[]=[]; let price=close[close.length-1];
    for(let h=1;h<=cfg.horizon;h++){ const r=nextRet*Math.pow(0.92,h-1); price*=1+r; forecast.push(price);
      const band=1.96*residStd*Math.sqrt(h)*price; lower.push(Math.max(0,price-band)); upper.push(price+band); }
    const upProb=1/(1+Math.exp(-(nextRet/(residStd||0.01))*1.2));
    results.push({model:kind,label:MODEL_LABELS[kind]||kind,rmse:ev.rmse,mae:ev.mae,mape:ev.mape,dirAcc:ev.dirAcc,
      forecast,lower,upper,backtest:ev.rows,params,nextRet,upProb});
  });
  onProgress?.('Done',100);
  return results.sort((a,b)=>a.rmse-b.rmse);
}
// ---------- Strategy backtest ----------
export interface Trade { entryDate:string; exitDate:string; entry:number; exit:number; retPct:number; bars:number; }
export interface StrategyResult { equity:{date:string;value:number;bh:number}[]; trades:Trade[]; totalRet:number; bhRet:number;
  sharpe:number; maxDd:number; winRate:number; exposure:number; }
export function runStrategy(bars:Bar[], rule:string, threshold:number, costBps:number, slippageBps:number,
    predByDate?:Map<string,number>): StrategyResult {
  const ind=computeIndicators(bars); const close=bars.map(b=>b.close);
  const cost=(costBps+slippageBps)/10000;
  let cash=100000, shares=0, entryIdx=-1, entryPrice=0; const trades:Trade[]=[]; const equity:{date:string;value:number;bh:number}[]=[];
  const bhShares=100000/(close[50]||close[0]);
  let investedBars=0;
  for(let i=50;i<bars.length;i++){
    let want=false;
    if(rule==='ma') want=(ind.sma20[i]??0)>(ind.sma50[i]??0);
    else if(rule==='rsi') want=(ind.rsi[i]??50)<threshold;
    else if(rule==='macd') want=(ind.macd.hist[i]??0)>0;
    else if(rule==='pred'){ const pr=predByDate?.get(bars[i].date); want=pr!==undefined&&pr>threshold/100; }
    else want=true;
    // execute at next bar open to avoid lookahead
    if(i+1<bars.length){ const px=bars[i+1].open||bars[i+1].close;
      if(want&&shares===0){ shares=cash*(1-cost)/px; entryIdx=i+1; entryPrice=px; cash=0; }
      else if(!want&&shares>0){ cash=shares*px*(1-cost);
        trades.push({entryDate:bars[entryIdx].date,exitDate:bars[i+1].date,entry:entryPrice,exit:px,
          retPct:(px*(1-cost)/(entryPrice/(1-cost))-1)*100,bars:i+1-entryIdx}); shares=0; } }
    if(shares>0) investedBars++;
    equity.push({date:bars[i].date,value:cash+shares*close[i],bh:bhShares*close[i]});
  }
  if(shares>0){ const i=bars.length-1; trades.push({entryDate:bars[entryIdx].date,exitDate:bars[i].date,entry:entryPrice,
    exit:close[i],retPct:(close[i]/entryPrice-1)*100,bars:i-entryIdx}); }
  const vals=equity.map(e=>e.value); const rets=vals.map((v,i)=>i?v/vals[i-1]-1:0).slice(1);
  const sharpe=std(rets)? mean(rets)/std(rets)*Math.sqrt(252):0;
  const dd=drawdown(vals);
  return { equity, trades, totalRet: vals.length?(vals[vals.length-1]/100000-1)*100:0,
    bhRet: equity.length?(equity[equity.length-1].bh/100000-1)*100:0, sharpe,
    maxDd: dd.length?Math.min(...dd):0, winRate: trades.length?trades.filter(t=>t.retPct>0).length/trades.length*100:0,
    exposure: equity.length?investedBars/equity.length*100:0 };
}
// ---------- Anomaly / regime ----------
export interface AnomalyPoint { index:number; date:string; close:number; retPct:number; z:number; flagged:boolean; }
export function returnAnomalies(bars:Bar[], threshold=3): AnomalyPoint[] {
  const close=bars.map(b=>b.close); const r=logReturnsOf(close);
  return bars.map((b,i)=>{ const w=r.slice(Math.max(0,i-60),i); const m=mean(w), s=std(w)||1e-9;
    const z=i<20?0:(r[i]-m)/s; return {index:i,date:b.date,close:b.close,retPct:r[i]*100,z,flagged:Math.abs(z)>=threshold}; })
    .filter(a=>a.flagged);
}
export function volRegime(bars:Bar[]): string { const ind=computeIndicators(bars); const v=ind.vol[ind.vol.length-1];
  if(v===null) return 'Not enough history';
  return v<15?'Low volatility regime':v<30?'Normal volatility regime':v<50?'High volatility regime':'Extreme volatility regime'; }
export function priceChangepoints(bars:Bar[]) { return changepoints(bars.map(b=>Math.log(Math.max(b.close,1e-9))), bars.map(b=>b.date), 25, 1.7); }
export function futureDates(bars:Bar[], horizon:number): string[] { const out:string[]=[]; let t=bars[bars.length-1]?.t||Date.now();
  while(out.length<horizon){ t+=86400000; const d=new Date(t).getUTCDay(); if(d!==0&&d!==6) out.push(isoDay(t)); } return out; }
export { quantile };
