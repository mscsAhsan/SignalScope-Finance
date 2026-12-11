import { runPrediction, type Bar, type PredictConfig } from '../lib/finance';

self.onmessage = (e: MessageEvent) => {
  const { bars, config } = e.data as { bars: Bar[]; config: PredictConfig };
  try {
    const results = runPrediction(bars, config, (label, pct) => {
      (self as unknown as Worker).postMessage({ type: 'progress', pct, label });
    });
    (self as unknown as Worker).postMessage({ type: 'result', results });
  } catch (err) {
    (self as unknown as Worker).postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
