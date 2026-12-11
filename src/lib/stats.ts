import type { Point, CleanOptions, CleanResult, Changepoint } from './types';

export const mean = (a: number[]) => a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0;
export const std = (a: number[]) => { if (a.length < 2) return 0; const m = mean(a); return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / (a.length - 1)); };
export function quantile(sorted: number[], q: number) {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q, base = Math.floor(pos), rest = pos - base;
  return sorted[base + 1] !== undefined ? sorted[base] + rest * (sorted[base + 1] - sorted[base]) : sorted[base];
}
export function summary(values: number[]) {
  const s = [...values].sort((a, b) => a - b);
  const m = mean(values), sd = std(values);
  const skew = sd ? mean(values.map(v => ((v - m) / sd) ** 3)) : 0;
  const kurt = sd ? mean(values.map(v => ((v - m) / sd) ** 4)) - 3 : 0;
  let diffs = values.slice(1).map((v, i) => v - values[i]);
  return { n: values.length, mean: m, median: quantile(s, .5), std: sd, min: s[0] ?? 0, max: s[s.length - 1] ?? 0,
    q1: quantile(s, .25), q3: quantile(s, .75), iqr: quantile(s, .75) - quantile(s, .25),
    skew, kurtosis: kurt, cv: m ? sd / Math.abs(m) : 0,
    first: values[0] ?? 0, last: values[values.length - 1] ?? 0,
    totalChangePct: values[0] ? ((values[values.length - 1] - values[0]) / Math.abs(values[0])) * 100 : 0,
    meanAbsDiff: mean(diffs.map(Math.abs)) };
}
// Seeded PRNG (mulberry32) - deterministic randomness for the Isolation Forest
export function mulberry32(seed: number) {
  return function () { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
export function cleanSeries(raw: Point[], opts: CleanOptions): CleanResult {
  const notes: string[] = [];
  let pts = raw.filter(p => Number.isFinite(p.t)).sort((a, b) => a.t - b.t);
  // dedupe by timestamp (mean)
  const map = new Map<number, number[]>();
  pts.forEach(p => { const a = map.get(p.t) || []; a.push(p.value); map.set(p.t, a); });
  if (map.size < pts.length) notes.push(`Merged ${pts.length - map.size} duplicate timestamp(s) by mean.`);
  pts = [...map.entries()].map(([t, vs]) => ({ t, date: new Date(t).toISOString().slice(0, 10), value: mean(vs.filter(Number.isFinite)) }));
  // interpolate missing / non-finite
  let missing = pts.filter(p => !Number.isFinite(p.value)).length;
  if (missing) {
    notes.push(`Linearly interpolated ${missing} missing value(s); edges filled with nearest observed value.`);
    for (let i = 0; i < pts.length; i++) if (!Number.isFinite(pts[i].value)) {
      let j = i - 1; while (j >= 0 && !Number.isFinite(pts[j].value)) j--;
      let k = i + 1; while (k < pts.length && !Number.isFinite(pts[k].value)) k++;
      if (j >= 0 && k < pts.length) pts[i].value = pts[j].value + (pts[k].value - pts[j].value) * (i - j) / (k - j);
      else if (j >= 0) pts[i].value = pts[j].value; else if (k < pts.length) pts[i].value = pts[k].value; else pts[i].value = 0;
    }
  }
  // resample
  if (opts.resample !== 'none' && pts.length) {
    const buckets = new Map<string, { t: number; vs: number[] }>();
    for (const p of pts) {
      const d = new Date(p.t); let key: string, bt: number;
      if (opts.resample === 'daily') { bt = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); }
      else if (opts.resample === 'weekly') { const day = (d.getUTCDay() + 6) % 7; bt = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day); }
      else { bt = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1); }
      key = String(bt); const b = buckets.get(key) || { t: bt, vs: [] }; b.vs.push(p.value); buckets.set(key, b);
    }
    pts = [...buckets.values()].sort((a, b) => a.t - b.t).map(b => ({ t: b.t, date: new Date(b.t).toISOString().slice(0, 10), value: mean(b.vs) }));
    notes.push(`Resampled to ${opts.resample} means (${pts.length} points).`);
  }
  if (opts.clipOutliers && pts.length > 8) {
    const s = pts.map(p => p.value).sort((a, b) => a - b);
    const q1 = quantile(s, .25), q3 = quantile(s, .75), iqr = q3 - q1, lo = q1 - 1.5 * iqr, hi = q3 + 1.5 * iqr;
    let c = 0; pts = pts.map(p => { const v = Math.min(hi, Math.max(lo, p.value)); if (v !== p.value) c++; return { ...p, value: v }; });
    notes.push(`Outlier clipping (1.5 x IQR winsorise): clipped ${c} point(s) to [${lo.toFixed(2)}, ${hi.toFixed(2)}].`);
  }
  if (opts.logTransform) {
    const min = Math.min(...pts.map(p => p.value));
    const shift = min <= 0 ? Math.abs(min) + 1 : 0;
    pts = pts.map(p => ({ ...p, value: Math.log(p.value + shift) }));
    notes.push(shift ? `Log transform applied as log(value + ${shift.toFixed(2)}) because the series contains non-positive values. Forecasts are on the log scale.` : 'Log transform applied: log(value). Forecasts are on the log scale.');
  }
  return { points: pts, notes };
}
export function rolling(values: number[], window: number) {
  const m: (number | null)[] = [], s: (number | null)[] = [];
  for (let i = 0; i < values.length; i++) {
    if (i < window - 1) { m.push(null); s.push(null); continue; }
    const w = values.slice(i - window + 1, i + 1); m.push(mean(w)); s.push(std(w));
  }
  return { mean: m, std: s };
}
export function acf(values: number[], maxLag: number) {
  const m = mean(values), denom = values.reduce((s, v) => s + (v - m) ** 2, 0) || 1;
  const out: { lag: number; r: number }[] = [];
  for (let lag = 1; lag <= Math.min(maxLag, values.length - 2); lag++) {
    let num = 0; for (let i = lag; i < values.length; i++) num += (values[i] - m) * (values[i - lag] - m);
    out.push({ lag, r: num / denom });
  }
  return out;
}
// Iterative radix-2 FFT periodogram (zero-padded, detrended, Hann window)
export function periodogram(values: number[]) {
  const n0 = Math.min(values.length, 4096);
  const v = values.slice(-n0);
  // linear detrend
  const n = v.length, xs = v.map((_, i) => i), mx = mean(xs), my = mean(v);
  const slope = xs.reduce((s, x, i) => s + (x - mx) * (v[i] - my), 0) / (xs.reduce((s, x) => s + (x - mx) ** 2, 0) || 1);
  let size = 1; while (size < n) size *= 2;
  const re = new Float64Array(size), im = new Float64Array(size);
  for (let i = 0; i < n; i++) { const hann = 0.5 * (1 - Math.cos(2 * Math.PI * i / (n - 1))); re[i] = (v[i] - (my + slope * (i - mx))) * hann; }
  // bit reversal
  for (let i = 1, j = 0; i < size; i++) { let bit = size >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let len = 2; len <= size; len <<= 1) {
    const ang = -2 * Math.PI / len;
    for (let i = 0; i < size; i += len) for (let k = 0; k < len / 2; k++) {
      const wr = Math.cos(ang * k), wi = Math.sin(ang * k);
      const ur = re[i + k], ui = im[i + k];
      const vr = re[i + k + len / 2] * wr - im[i + k + len / 2] * wi;
      const vi = re[i + k + len / 2] * wi + im[i + k + len / 2] * wr;
      re[i + k] = ur + vr; im[i + k] = ui + vi; re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
    }
  }
  const bins: { freq: number; period: number; power: number }[] = [];
  for (let k = 1; k < size / 2; k++) {
    const period = size / k; if (period < 2 || period > n) continue;
    bins.push({ freq: k / size, period, power: re[k] ** 2 + im[k] ** 2 });
  }
  const peaks = [...bins].sort((a, b) => b.power - a.power);
  const dominant: typeof bins = [];
  for (const p of peaks) { if (dominant.every(d => Math.abs(Math.log(d.period / p.period)) > 0.25)) dominant.push(p); if (dominant.length >= 5) break; }
  return { bins, dominant, capped: values.length > 4096 };
}
export function decompose(values: number[], period: number) {
  const n = values.length, p = Math.max(2, Math.min(period, Math.floor(n / 2)));
  const trend: (number | null)[] = Array(n).fill(null);
  const half = Math.floor(p / 2);
  for (let i = half; i < n - half; i++) {
    if (p % 2 === 0) { // 2 x p moving average
      let s = 0.5 * values[i - half] + 0.5 * values[i + half];
      for (let k = i - half + 1; k < i + half; k++) s += values[k];
      trend[i] = s / p;
    } else trend[i] = mean(values.slice(i - half, i + half + 1));
  }
  const seasonalIdx = Array(p).fill(0), counts = Array(p).fill(0);
  for (let i = 0; i < n; i++) if (trend[i] !== null) { seasonalIdx[i % p] += values[i] - (trend[i] as number); counts[i % p]++; }
  for (let k = 0; k < p; k++) seasonalIdx[k] = counts[k] ? seasonalIdx[k] / counts[k] : 0;
  const adj = mean(seasonalIdx); for (let k = 0; k < p; k++) seasonalIdx[k] -= adj;
  const seasonal = values.map((_, i) => seasonalIdx[i % p]);
  const residual: (number | null)[] = values.map((v, i) => trend[i] === null ? null : v - (trend[i] as number) - seasonal[i]);
  const resVals = residual.filter((x): x is number => x !== null);
  const detrended = values.map((v, i) => trend[i] === null ? null : v - (trend[i] as number)).filter((x): x is number => x !== null);
  const varRes = std(resVals) ** 2, varDet = std(detrended) ** 2;
  const seasonalStrength = varDet > 0 ? Math.max(0, 1 - varRes / varDet) : 0;
  const trendVals = trend.filter((x): x is number => x !== null);
  const trendStrength = (() => { const seasAdj = values.map((v, i) => v - seasonal[i]); const idx = trend.map((t, i) => t === null ? -1 : i).filter(i => i >= 0); const sa = idx.map(i => seasAdj[i]); const vSA = std(sa) ** 2; return vSA > 0 ? Math.max(0, 1 - varRes / vSA) : 0; })();
  void trendVals;
  return { trend, seasonal, seasonalIdx, residual, seasonalStrength, trendStrength, period: p };
}
// OLS via normal equations with Gaussian elimination
export function ols(X: number[][], y: number[], ridge = 1e-8) {
  const k = X[0].length;
  const A: number[][] = Array.from({ length: k }, () => Array(k).fill(0));
  const b: number[] = Array(k).fill(0);
  for (let i = 0; i < X.length; i++) for (let a = 0; a < k; a++) { b[a] += X[i][a] * y[i]; for (let c = 0; c < k; c++) A[a][c] += X[i][a] * X[i][c]; }
  for (let a = 0; a < k; a++) A[a][a] += ridge;
  // augment with identity to also get inverse
  const M = A.map((row, i) => [...row, b[i], ...Array.from({ length: k }, (_, j) => i === j ? 1 : 0)]);
  for (let col = 0; col < k; col++) {
    let piv = col; for (let r = col + 1; r < k; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    [M[col], M[piv]] = [M[piv], M[col]];
    const d = M[col][col] || 1e-12;
    for (let j = 0; j < M[col].length; j++) M[col][j] /= d;
    for (let r = 0; r < k; r++) if (r !== col) { const f = M[r][col]; for (let j = 0; j < M[r].length; j++) M[r][j] -= f * M[col][j]; }
  }
  const beta = M.map(r => r[k]);
  const inv = M.map(r => r.slice(k + 1));
  const fitted = X.map(row => row.reduce((s, x, i) => s + x * beta[i], 0));
  const resid = y.map((v, i) => v - fitted[i]);
  const dof = Math.max(1, y.length - k);
  const sigma2 = resid.reduce((s, r) => s + r * r, 0) / dof;
  const se = beta.map((_, i) => Math.sqrt(Math.max(0, sigma2 * inv[i][i])));
  return { beta, se, resid, fitted, sigma: Math.sqrt(sigma2) };
}
// Simplified ADF-style test: dy_t = a + b*t + gamma*y_{t-1} + delta*dy_{t-1} + e
export function adfStyle(values: number[]) {
  const X: number[][] = [], y: number[] = [];
  for (let i = 2; i < values.length; i++) { X.push([1, i, values[i - 1], values[i - 1] - values[i - 2]]); y.push(values[i] - values[i - 1]); }
  if (X.length < 20) return null;
  const { beta, se } = ols(X, y);
  const stat = se[2] ? beta[2] / se[2] : 0;
  // MacKinnon-style critical values, constant + trend case (large-n case)
  const crit = { '1%': -3.96, '5%': -3.41, '10%': -3.12 };
  return { statistic: stat, gamma: beta[2], crit, reject5: stat < crit['5%'],
    verdict: stat < crit['5%'] ? 'Reject unit-root null at 5% - series is consistent with (trend-)stationarity in this simplified test.'
      : 'Cannot reject unit-root null at 5% - series behaves like a non-stationary / unit-root process in this simplified test. Differencing or detrending is advisable before AR modelling.' };
}
export function linearTrend(values: number[]) {
  const X = values.map((_, i) => [1, i]); const { beta, se } = ols(X, values);
  return { intercept: beta[0], slopePerStep: beta[1], slopeSE: se[1], tStat: se[1] ? beta[1] / se[1] : 0 };
}
// Binary segmentation on mean shifts (CUSUM statistic)
export function changepoints(values: number[], dates: string[], minSeg = 20, threshold = 1.6): Changepoint[] {
  const out: Changepoint[] = [];
  const segStd = std(values) || 1;
  function search(lo: number, hi: number, depth: number) {
    if (hi - lo < 2 * minSeg || depth > 6) return;
    const seg = values.slice(lo, hi), m = mean(seg);
    let cusum = 0, best = 0, bestIdx = -1;
    for (let i = 0; i < seg.length - 1; i++) { cusum += seg[i] - m; if (i >= minSeg - 1 && i < seg.length - minSeg && Math.abs(cusum) > Math.abs(best)) { best = cusum; bestIdx = i; } }
    if (bestIdx < 0) return;
    const stat = Math.abs(best) / (segStd * Math.sqrt(seg.length));
    if (stat < threshold) return;
    const cp = lo + bestIdx + 1;
    out.push({ index: cp, date: dates[cp] || String(cp), beforeMean: mean(values.slice(lo, cp)), afterMean: mean(values.slice(cp, hi)), statistic: stat });
    search(lo, cp, depth + 1); search(cp, hi, depth + 1);
  }
  search(0, values.length, 0);
  return out.sort((a, b) => a.index - b.index);
}
export const fmt = (v: number, d = 2) => Number.isFinite(v) ? v.toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d }) : '-';
