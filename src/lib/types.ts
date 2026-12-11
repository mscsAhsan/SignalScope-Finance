export interface Point { date: string; t: number; value: number; }
export interface RawRow { [k: string]: string; }
export type Resample = 'none' | 'daily' | 'weekly' | 'monthly';
export interface CleanOptions { resample: Resample; clipOutliers: boolean; logTransform: boolean; }
export interface CleanResult { points: Point[]; notes: string[]; }
export interface ForecastResult {
  model: string;
  forecast: number[];
  lower: number[];
  upper: number[];
  metrics: { mae: number; rmse: number; mape: number; smape: number };
  backtest: { origin: number; actual: number[]; predicted: number[] }[];
  params?: string;
}
export interface AnomalyRow { index: number; date: string; value: number; score: number; iso: number; z: number; iqr: number; flagged: boolean; }
export interface Changepoint { index: number; date: string; beforeMean: number; afterMean: number; statistic: number; }
