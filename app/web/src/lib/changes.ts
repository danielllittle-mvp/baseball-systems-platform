/**
 * Year-over-year performance changes (BSP-102).
 *
 * Compares a player's two most recent seasons with playing time.  Changes are computed
 * from the values as displayed (rounded the same way), so a change never contradicts the
 * two numbers beside it.  A value the source did not record stays unavailable: no change
 * is computed against a missing value, and nothing is treated as zero.
 */
import type { BattingSeason, PitchingSeason } from './api';
import { innings, rate } from './format';

/** Which direction is favorable.  Workload metrics (PA, IP) are context, never good or bad. */
export type Better = 'higher' | 'lower' | 'neutral';
export type Kind = 'rate' | 'count' | 'percent' | 'fixed2' | 'fixed1' | 'outs';
export type Trend = 'better' | 'worse' | 'up' | 'down' | 'same' | 'unavailable';

export interface MetricDef<T> {
  key: string;
  label: string;
  title: string; // definition shown as a tooltip
  kind: Kind;
  better: Better;
  value: (season: T) => number | null | undefined;
}

export interface MetricChange {
  key: string;
  label: string;
  title: string;
  previous: string;
  current: string;
  delta: string; // signed, e.g. "−.007", "+9", "−1.1 pp"; "—" when unavailable
  trend: Trend;
}

export interface SeasonComparison {
  previousSeason: number;
  currentSeason: number;
  /** Seasons between the two without playing time (an injury year, time in the minors). */
  skippedSeasons: number[];
  smallSample: boolean;
  changes: MetricChange[];
}

const MINUS = '−'; // a true minus sign, aligned with the plus sign in tabular figures

const ratio = (num: number | null | undefined, den: number | null | undefined) =>
  num === null || num === undefined || !den ? null : num / den;

export const BATTING_METRICS: MetricDef<BattingSeason>[] = [
  { key: 'pa', label: 'PA', title: 'Plate appearances (workload)', kind: 'count', better: 'neutral', value: (s) => s.plateAppearances },
  { key: 'avg', label: 'AVG', title: 'Batting average: H ÷ AB', kind: 'rate', better: 'higher', value: (s) => s.battingAvg },
  { key: 'obp', label: 'OBP', title: 'On-base percentage', kind: 'rate', better: 'higher', value: (s) => s.onBasePct },
  { key: 'slg', label: 'SLG', title: 'Slugging percentage: total bases ÷ AB', kind: 'rate', better: 'higher', value: (s) => s.sluggingPct },
  { key: 'ops', label: 'OPS', title: 'On-base plus slugging', kind: 'rate', better: 'higher', value: (s) => s.ops },
  { key: 'hr', label: 'HR', title: 'Home runs', kind: 'count', better: 'higher', value: (s) => s.homeRuns },
  { key: 'sb', label: 'SB', title: 'Stolen bases', kind: 'count', better: 'higher', value: (s) => s.stolenBases },
  { key: 'bbpct', label: 'BB%', title: 'Walk rate: BB ÷ PA', kind: 'percent', better: 'higher', value: (s) => ratio(s.walks, s.plateAppearances) },
  { key: 'kpct', label: 'K%', title: 'Strikeout rate: SO ÷ PA (lower is better for hitters)', kind: 'percent', better: 'lower', value: (s) => ratio(s.strikeouts, s.plateAppearances) },
];

export const PITCHING_METRICS: MetricDef<PitchingSeason>[] = [
  { key: 'ip', label: 'IP', title: 'Innings pitched (workload); .1 and .2 are outs', kind: 'outs', better: 'neutral', value: (s) => s.ipOuts },
  { key: 'era', label: 'ERA', title: 'Earned run average: 27 × ER ÷ outs recorded (lower is better)', kind: 'fixed2', better: 'lower', value: (s) => s.era },
  { key: 'whip', label: 'WHIP', title: 'Walks plus hits per inning (lower is better)', kind: 'fixed2', better: 'lower', value: (s) => s.whip },
  { key: 'k9', label: 'K/9', title: 'Strikeouts per nine innings', kind: 'fixed1', better: 'higher', value: (s) => s.kPer9 },
  { key: 'so', label: 'SO', title: 'Strikeouts', kind: 'count', better: 'higher', value: (s) => s.strikeouts },
  { key: 'w', label: 'W', title: 'Wins', kind: 'count', better: 'higher', value: (s) => s.wins },
  { key: 'sv', label: 'SV', title: 'Saves', kind: 'count', better: 'higher', value: (s) => s.saves },
];

/** Round as displayed: rates to .001, percentages to 0.1 point, ERA to 0.01, K/9 to 0.1. */
function rounded(kind: Kind, v: number): number {
  switch (kind) {
    case 'rate': return Math.round(v * 1000) / 1000;
    case 'percent': return Math.round(v * 1000) / 10; // percentage points, one decimal
    case 'fixed2': return Math.round(v * 100) / 100;
    case 'fixed1': return Math.round(v * 10) / 10;
    default: return v;
  }
}

function show(kind: Kind, v: number | null | undefined): string {
  if (v === null || v === undefined) return '—';
  switch (kind) {
    case 'rate': return rate(v);
    case 'percent': return `${rounded('percent', v).toFixed(1)}%`;
    case 'fixed2': return v.toFixed(2);
    case 'fixed1': return v.toFixed(1);
    case 'outs': return innings(v);
    default: return v.toLocaleString();
  }
}

function showDelta(kind: Kind, d: number): string {
  const sign = d > 0 ? '+' : d < 0 ? MINUS : '';
  const a = Math.abs(d);
  switch (kind) {
    case 'rate': return `${sign}${rate(a)}`;
    case 'percent': return `${sign}${a.toFixed(1)} pp`;
    case 'fixed2': return `${sign}${a.toFixed(2)}`;
    case 'fixed1': return `${sign}${a.toFixed(1)}`;
    case 'outs': return `${sign}${innings(a)}`;
    default: return `${sign}${a.toLocaleString()}`;
  }
}

export function metricChange<T>(def: MetricDef<T>, previous: T, current: T): MetricChange {
  const p = def.value(previous);
  const c = def.value(current);
  const base = { key: def.key, label: def.label, title: def.title, previous: show(def.kind, p), current: show(def.kind, c) };
  if (p === null || p === undefined || c === null || c === undefined) {
    return { ...base, delta: '—', trend: 'unavailable' };
  }
  const digits = def.kind === 'rate' ? 3 : def.kind === 'fixed2' ? 2 : def.kind === 'percent' || def.kind === 'fixed1' ? 1 : 0;
  const d = Number((rounded(def.kind, c) - rounded(def.kind, p)).toFixed(digits));
  if (d === 0) return { ...base, delta: 'No change', trend: 'same' };
  const up = d > 0;
  const trend: Trend = def.better === 'neutral' ? (up ? 'up' : 'down') : up === (def.better === 'higher') ? 'better' : 'worse';
  return { ...base, delta: showDelta(def.kind, d), trend };
}

/**
 * Below these workloads a season is a small sample, where large swings are expected and say
 * little: 100 plate appearances, or 60 outs recorded (20 innings).  Shared by the season
 * comparison and the watchlist.
 */
export const SMALL_SAMPLE = { plateAppearances: 100, ipOuts: 60 } as const;

/**
 * Compare the two most recent seasons with playing time.  Returns null with fewer than two.
 * smallSample flags a comparison where either season is below the workload threshold
 * (100 PA, or 20 innings), where large swings are expected and say little.
 */
export function compareSeasons<T extends { season: number }>(
  seasons: T[],
  metrics: MetricDef<T>[],
  workload: (s: T) => number | null | undefined,
  smallSampleBelow: number,
): SeasonComparison | null {
  const played = [...seasons].filter((s) => (workload(s) ?? 0) > 0).sort((a, b) => a.season - b.season);
  if (played.length < 2) return null;
  const [previous, current] = played.slice(-2) as [T, T];
  const skippedSeasons: number[] = [];
  for (let y = previous.season + 1; y < current.season; y += 1) skippedSeasons.push(y);
  return {
    previousSeason: previous.season,
    currentSeason: current.season,
    skippedSeasons,
    smallSample: (workload(previous) ?? 0) < smallSampleBelow || (workload(current) ?? 0) < smallSampleBelow,
    changes: metrics.map((m) => metricChange(m, previous, current)),
  };
}

export const compareBatting = (seasons: BattingSeason[]) =>
  compareSeasons(seasons, BATTING_METRICS, (s) => s.plateAppearances, SMALL_SAMPLE.plateAppearances);

export const comparePitching = (seasons: PitchingSeason[]) =>
  compareSeasons(seasons, PITCHING_METRICS, (s) => s.ipOuts, SMALL_SAMPLE.ipOuts);
