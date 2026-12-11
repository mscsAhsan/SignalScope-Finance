import React, { useMemo, useRef, useState } from 'react';
import type { Bar } from '../lib/finance';
import { fmt$, fmtPct, fmtVol } from '../lib/finance';

const W = 980, PADL = 64, PADR = 16, PADT = 14;
function ticks(min: number, max: number, n = 5) {
  if (!Number.isFinite(min) || !Number.isFinite(max) || min === max) { min -= 1; max += 1; }
  const step = (max - min) / n; return Array.from({ length: n + 1 }, (_, i) => min + step * i);
}
export interface Overlay { name: string; color: string; values: (number | null)[]; dash?: boolean; }
export function CandleChart({ bars, overlays, anomalies, changepoints, forecast, forecastDates, lower, upper, height = 420, dark }:
  { bars: Bar[]; overlays: Overlay[]; anomalies?: Set<number>; changepoints?: Set<number>;
    forecast?: number[]; forecastDates?: string[]; lower?: number[]; upper?: number[]; height?: number; dark?: boolean }) {
  const [hover, setHover] = useState<number | null>(null);
  const ref = useRef<SVGSVGElement>(null);
  const volH = 64, priceH = height - volH - 34;
  const total = bars.length + (forecast?.length || 0);
  const { min, max, vmax } = useMemo(() => {
    const vals = bars.flatMap(b => [b.high, b.low]).concat(forecast || [], upper || [], lower || []).filter(Number.isFinite);
    let lo = Math.min(...vals), hi = Math.max(...vals); const pad = (hi - lo) * 0.06 || 1;
    return { min: lo - pad, max: hi + pad, vmax: Math.max(...bars.map(b => b.volume || 0), 1) };
  }, [bars, forecast, upper, lower]);
  const x = (i: number) => PADL + (total <= 1 ? 0 : i / (total - 1)) * (W - PADL - PADR);
  const y = (v: number) => PADT + (1 - (v - min) / (max - min)) * priceH;
  const bw = Math.max(1, Math.min(9, (W - PADL - PADR) / Math.max(total, 1) * 0.65));
  const grid = dark ? '#1e293b' : '#e2e8f0', txt = dark ? '#94a3b8' : '#64748b';
  const onMove = (e: React.MouseEvent) => {
    const r = ref.current?.getBoundingClientRect(); if (!r) return;
    const px = (e.clientX - r.left) / r.width * W;
    const i = Math.round((px - PADL) / (W - PADL - PADR) * (total - 1));
    setHover(Math.max(0, Math.min(total - 1, i)));
  };
  const hb = hover !== null && hover < bars.length ? bars[hover] : null;
  const hf = hover !== null && forecast && hover >= bars.length ? forecast[hover - bars.length] : null;
  const line = (vals: (number | null)[], offset = 0) => vals.map((v, i) => v === null || !Number.isFinite(v) ? '' : `${i === 0 || vals[i-1] === null ? 'M' : 'L'}${x(i + offset).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  return (
    <div>
      <div className="mb-1 flex min-h-[22px] flex-wrap gap-x-4 gap-y-1 text-xs font-semibold" style={{ color: txt }}>
        {hb ? <span>{hb.date} &nbsp; O {fmt$(hb.open)} &nbsp; H {fmt$(hb.high)} &nbsp; L {fmt$(hb.low)} &nbsp; C {fmt$(hb.close)} &nbsp; Vol {fmtVol(hb.volume)}
          {hover !== null && hover > 0 && bars[hover-1].close ? <span style={{ color: hb.close >= bars[hover-1].close ? '#0d9488' : '#e11d48' }}> &nbsp;{fmtPct((hb.close/bars[hover-1].close-1)*100)}</span> : null}</span>
          : hf !== null ? <span>{forecastDates?.[hover! - bars.length] || ''} forecast {fmt$(hf)} (model estimate, not a market price)</span>
          : <span>Hover for OHLCV readout</span>}
      </div>
      <svg ref={ref} viewBox={`0 0 ${W} ${height}`} className="w-full" role="img" aria-label="Candlestick chart"
        onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
        {ticks(min, max).map((t, i) => <g key={i}><line x1={PADL} x2={W-PADR} y1={y(t)} y2={y(t)} stroke={grid} />
          <text x={PADL-8} y={y(t)+4} textAnchor="end" fontSize="11" fill={txt}>{fmt$(t, t > 1000 ? 0 : 2)}</text></g>)}
        {bars.map((b, i) => { const up = b.close >= b.open, col = up ? '#0d9488' : '#e11d48';
          return <g key={i}>
            <line x1={x(i)} x2={x(i)} y1={y(b.high)} y2={y(b.low)} stroke={col} strokeWidth="1" />
            <rect x={x(i)-bw/2} y={y(Math.max(b.open,b.close))} width={bw} height={Math.max(1, Math.abs(y(b.open)-y(b.close)))} fill={col} />
            <rect x={x(i)-bw/2} y={PADT+priceH+8+(volH-14)*(1-(b.volume||0)/vmax)} width={bw} height={Math.max(0,(volH-14)*(b.volume||0)/vmax)} fill={col} opacity="0.45" />
            {anomalies?.has(i) && <circle cx={x(i)} cy={y(b.high)-7} r="4" fill="#f59e0b" stroke="#fff" />}
            {changepoints?.has(i) && <line x1={x(i)} x2={x(i)} y1={PADT} y2={PADT+priceH} stroke="#8b5cf6" strokeDasharray="4 4" />}
          </g>; })}
        {overlays.map(o => <path key={o.name} d={line(o.values)} fill="none" stroke={o.color} strokeWidth="1.8" strokeDasharray={o.dash ? '6 4' : undefined} />)}
        {forecast && forecast.length > 0 && <>
          {lower && upper && <path d={`${line([bars[bars.length-1].close, ...upper], bars.length-1)} ${[...lower].reverse().map((v,i)=>`L${x(total-1-i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')} Z`} fill="#6366f1" opacity="0.14" />}
          <path d={line([bars[bars.length-1].close, ...forecast], bars.length-1)} fill="none" stroke="#6366f1" strokeWidth="2.4" strokeDasharray="7 4" />
          <line x1={x(bars.length-1)} x2={x(bars.length-1)} y1={PADT} y2={PADT+priceH} stroke="#6366f1" strokeDasharray="3 4" opacity="0.6" />
        </>}
        {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={PADT} y2={height-26} stroke={txt} strokeDasharray="3 3" />}
        {[0, 0.25, 0.5, 0.75, 1].map((f, i) => { const idx = Math.min(total-1, Math.round(f*(total-1)));
          const label = idx < bars.length ? bars[idx].date : (forecastDates?.[idx-bars.length] || '');
          return <text key={i} x={x(idx)} y={height-6} textAnchor="middle" fontSize="11" fill={txt}>{label}</text>; })}
        <text x={PADL-8} y={PADT+priceH+22} textAnchor="end" fontSize="10" fill={txt}>Vol</text>
      </svg>
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs" style={{ color: txt }}>
        <span><i className="mr-1 inline-block h-2 w-3 rounded-sm" style={{ background:'#0d9488' }} />Up bar</span>
        <span><i className="mr-1 inline-block h-2 w-3 rounded-sm" style={{ background:'#e11d48' }} />Down bar</span>
        {overlays.map(o => <span key={o.name}><i className="mr-1 inline-block h-[3px] w-4 align-middle" style={{ background:o.color }} />{o.name}</span>)}
        {forecast && <span><i className="mr-1 inline-block h-[3px] w-4 align-middle" style={{ background:'#6366f1' }} />Forecast + 95% interval</span>}
        {anomalies && anomalies.size > 0 && <span>Amber dot = return anomaly</span>}
        {changepoints && changepoints.size > 0 && <span>Violet dashed = changepoint</span>}
      </div>
    </div>
  );
}

export interface SeriesDef { name: string; color: string; values: (number | null)[]; type?: 'line' | 'bar'; dash?: boolean; }
export function PanelChart({ title, dates, series, height = 340, dark, bounds, unit = '', zeroLine }:
  { title: string; dates: string[]; series: SeriesDef[]; height?: number; dark?: boolean; bounds?: [number, number]; unit?: string; zeroLine?: boolean }) {
  const [hover, setHover] = useState<number | null>(null);
  const ref = useRef<SVGSVGElement>(null);
  const all = series.flatMap(s => s.values).filter((v): v is number => v !== null && Number.isFinite(v));
  let min = bounds ? bounds[0] : Math.min(...all, zeroLine ? 0 : Infinity);
  let max = bounds ? bounds[1] : Math.max(...all, zeroLine ? 0 : -Infinity);
  if (!Number.isFinite(min)) min = 0; if (!Number.isFinite(max)) max = 1;
  const pad = (max-min)*0.08 || 1; if (!bounds) { min -= pad; max += pad; }
  const plotH = height - 44;
  const x = (i: number) => PADL + (dates.length <= 1 ? 0 : i/(dates.length-1)) * (W-PADL-PADR);
  const y = (v: number) => PADT + (1-(v-min)/(max-min)) * plotH;
  const grid = dark ? '#1e293b' : '#e2e8f0', txt = dark ? '#94a3b8' : '#64748b';
  const onMove = (e: React.MouseEvent) => { const r = ref.current?.getBoundingClientRect(); if (!r) return;
    const px = (e.clientX-r.left)/r.width*W;
    setHover(Math.max(0, Math.min(dates.length-1, Math.round((px-PADL)/(W-PADL-PADR)*(dates.length-1))))); };
  return (
    <div>
      <div className="mb-1 flex min-h-[22px] flex-wrap gap-x-4 text-xs font-semibold" style={{ color: txt }}>
        <span>{title}</span>
        {hover !== null && <span>{dates[hover]} {series.map(s => `${s.name} ${s.values[hover] === null || s.values[hover] === undefined ? '-' : fmt$(s.values[hover] as number)}${unit}`).join('  ')}</span>}
      </div>
      <svg ref={ref} viewBox={`0 0 ${W} ${height}`} className="w-full" role="img" aria-label={title}
        onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
        {ticks(min, max).map((t,i) => <g key={i}><line x1={PADL} x2={W-PADR} y1={y(t)} y2={y(t)} stroke={grid} />
          <text x={PADL-8} y={y(t)+4} textAnchor="end" fontSize="11" fill={txt}>{fmt$(t, Math.abs(t) >= 1000 ? 0 : 2)}{unit}</text></g>)}
        {zeroLine && min < 0 && max > 0 && <line x1={PADL} x2={W-PADR} y1={y(0)} y2={y(0)} stroke="#e11d48" strokeDasharray="5 4" />}
        {series.map(s => s.type === 'bar'
          ? <g key={s.name}>{s.values.map((v,i) => v === null ? null :
              <rect key={i} x={x(i)-Math.max(1,(W-PADL-PADR)/dates.length*0.35)} y={y(Math.max(v,0))} width={Math.max(1.5,(W-PADL-PADR)/dates.length*0.7)}
                height={Math.abs(y(v)-y(0))} fill={v >= 0 ? '#0d9488' : '#e11d48'} opacity="0.75" />)}</g>
          : <path key={s.name} d={s.values.map((v,i)=> v===null||!Number.isFinite(v)?'':`${i===0||s.values[i-1]===null?'M':'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')}
              fill="none" stroke={s.color} strokeWidth="2" strokeDasharray={s.dash ? '6 4' : undefined} />)}
        {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={PADT} y2={height-26} stroke={txt} strokeDasharray="3 3" />}
        {[0,0.5,1].map((f,i) => { const idx=Math.min(dates.length-1,Math.round(f*(dates.length-1)));
          return <text key={i} x={x(idx)} y={height-6} textAnchor="middle" fontSize="11" fill={txt}>{dates[idx]}</text>; })}
      </svg>
      <div className="mt-1 flex flex-wrap gap-x-4 text-xs" style={{ color: txt }}>
        {series.map(s => <span key={s.name}><i className="mr-1 inline-block h-[3px] w-4 align-middle" style={{ background:s.color }} />{s.name}</span>)}
      </div>
    </div>
  );
}
