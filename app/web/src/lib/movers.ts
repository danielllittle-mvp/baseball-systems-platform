/**
 * Performance movers: the metrics offered, and how values and changes are shown.  Changes are
 * computed in GOLD from the rounded season values, so a change equals the difference of the
 * values displayed.
 */
import { fixed, rate } from './format';

export type MoverSide = 'batting' | 'pitching';

export interface MoverMetric { value: string; label: string; format: (v: number) => string }

export const MOVER_METRICS: Record<MoverSide, MoverMetric[]> = {
  batting: [
    { value: 'ops', label: 'OPS', format: (v) => rate(v) },
    { value: 'obp', label: 'OBP', format: (v) => rate(v) },
    { value: 'slg', label: 'SLG', format: (v) => rate(v) },
    { value: 'avg', label: 'AVG', format: (v) => rate(v) },
  ],
  pitching: [
    { value: 'era', label: 'ERA', format: (v) => fixed(v) },
    { value: 'whip', label: 'WHIP', format: (v) => fixed(v) },
    { value: 'k9', label: 'K/9', format: (v) => fixed(v, 1) },
  ],
};

/** Minimum playing time, required in both seasons. */
export const MOVER_MINIMUMS: Record<MoverSide, { options: number[]; standard: number; unit: string }> = {
  batting: { options: [100, 200, 300, 400, 502], standard: 300, unit: 'PA' },
  pitching: { options: [20, 50, 100, 162], standard: 50, unit: 'IP' },
};

export function metricFor(side: MoverSide, stat: string): MoverMetric {
  return MOVER_METRICS[side].find((m) => m.value === stat) ?? MOVER_METRICS[side][0]!;
}

/** A change with its sign and a true minus, in the metric's own format: +.125, −0.18. */
export function signedChange(metric: MoverMetric, change: number): string {
  const sign = change > 0 ? '+' : change < 0 ? '−' : '';
  return `${sign}${metric.format(Math.abs(change))}`;
}
