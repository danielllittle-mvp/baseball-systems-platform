/**
 * The season-aware watchlist: every player on the list shown for the same season, with the
 * same comparable metrics, so a shortlist compares like with like.
 */
import type { WatchlistPlayer } from './api';
import { SMALL_SAMPLE } from './changes';
import { fixed, innings, int, rate } from './format';

export type WatchView = 'batting' | 'pitching';
export type WatchBatting = WatchlistPlayer['battingSeasons'][number];
export type WatchPitching = WatchlistPlayer['pitchingSeasons'][number];

export interface WatchMetric<S> {
  key: string;
  label: string;
  title: string;
  value: (s: S) => number | null;
  format: (v: number | null) => string;
}

export const WATCH_BATTING: WatchMetric<WatchBatting>[] = [
  { key: 'pa', label: 'PA', title: 'Plate appearances', value: (s) => s.plateAppearances, format: int },
  { key: 'avg', label: 'AVG', title: 'Batting average: H ÷ AB', value: (s) => s.battingAvg, format: rate },
  { key: 'obp', label: 'OBP', title: 'On-base percentage', value: (s) => s.onBasePct, format: rate },
  { key: 'slg', label: 'SLG', title: 'Slugging percentage: total bases ÷ AB', value: (s) => s.sluggingPct, format: rate },
  { key: 'ops', label: 'OPS', title: 'On-base plus slugging', value: (s) => s.ops, format: rate },
  { key: 'hr', label: 'HR', title: 'Home runs', value: (s) => s.homeRuns, format: int },
];

export const WATCH_PITCHING: WatchMetric<WatchPitching>[] = [
  { key: 'ip', label: 'IP', title: 'Innings pitched; .1 and .2 are outs', value: (s) => s.ipOuts, format: (v) => innings(v) },
  { key: 'era', label: 'ERA', title: 'Earned run average: 27 × ER ÷ outs recorded', value: (s) => s.era, format: (v) => fixed(v) },
  { key: 'whip', label: 'WHIP', title: 'Walks plus hits per inning', value: (s) => s.whip, format: (v) => fixed(v) },
  { key: 'so', label: 'SO', title: 'Strikeouts', value: (s) => s.strikeouts, format: int },
  { key: 'k9', label: 'K/9', title: 'Strikeouts per nine innings', value: (s) => s.kPer9, format: (v) => fixed(v, 1) },
];

const played = (view: WatchView) => (s: WatchBatting | WatchPitching) =>
  view === 'batting' ? ((s as WatchBatting).plateAppearances ?? 0) > 0 : ((s as WatchPitching).ipOuts ?? 0) > 0;

/** The player's line for a season and view, or null when he did not bat or pitch that season. */
export function seasonLine(p: WatchlistPlayer, season: number, view: 'batting'): WatchBatting | null;
export function seasonLine(p: WatchlistPlayer, season: number, view: 'pitching'): WatchPitching | null;
export function seasonLine(p: WatchlistPlayer, season: number, view: WatchView): WatchBatting | WatchPitching | null;
export function seasonLine(p: WatchlistPlayer, season: number, view: WatchView) {
  const rows: (WatchBatting | WatchPitching)[] = view === 'batting' ? p.battingSeasons : p.pitchingSeasons;
  return rows.find((s) => s.season === season && played(view)(s)) ?? null;
}

/**
 * True when a season line is below the small-sample workload (fewer than 100 PA, or fewer than
 * 60 outs recorded), so its rate statistics should be read with care.
 */
export function isSmallSample(line: WatchBatting | WatchPitching, view: WatchView): boolean {
  return view === 'batting'
    ? ((line as WatchBatting).plateAppearances ?? 0) < SMALL_SAMPLE.plateAppearances
    : ((line as WatchPitching).ipOuts ?? 0) < SMALL_SAMPLE.ipOuts;
}

/** The small-sample explanation shown with the flag. */
export const smallSampleTitle = (view: WatchView) => (view === 'batting'
  ? `Fewer than ${SMALL_SAMPLE.plateAppearances} plate appearances: rate statistics can swing widely.`
  : `Fewer than ${SMALL_SAMPLE.ipOuts / 3} innings: rate statistics can swing widely.`);

/** Seasons in which at least one listed player batted (or pitched), newest first. */
export function watchlistSeasons(players: (WatchlistPlayer | null)[], view: WatchView): number[] {
  const seasons = new Set<number>();
  for (const p of players) {
    if (!p) continue;
    const rows: (WatchBatting | WatchPitching)[] = view === 'batting' ? p.battingSeasons : p.pitchingSeasons;
    for (const s of rows) if (played(view)(s)) seasons.add(s.season);
  }
  return [...seasons].sort((a, b) => b - a);
}

/** Pitching when most of the listed players are pitchers; otherwise batting. */
export function defaultWatchView(players: (WatchlistPlayer | null)[]): WatchView {
  const loaded = players.filter((p): p is WatchlistPlayer => p !== null);
  const pitchers = loaded.filter((p) => p.primaryPosition === 'P').length;
  return loaded.length > 0 && pitchers * 2 > loaded.length ? 'pitching' : 'batting';
}
