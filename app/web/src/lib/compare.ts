// Rules for the side-by-side player comparison (BSP-101), kept apart from the page so
// they can be tested directly: which seasons are comparable, and which value is favorable.
import type { BattingSeason, ComparisonProfile, PitchingSeason } from './api';
import { displayedValue, type CsvCell, type CsvTable } from './csv';
import { fixed, innings, int, rate } from './format';

export type View = 'batting' | 'pitching';

export interface ComparedPlayer {
  profile: ComparisonProfile;
  batting: BattingSeason[];
  pitching: PitchingSeason[];
}

export interface StatLine<S> {
  key: string;
  label: string;
  title: string;
  /** Comparable value; null when the source did not record it or it cannot be calculated. */
  value: (s: S) => number | null;
  format: (v: number, s: S) => string;
  /** Decimal places shown.  Values that look equal on screen are never marked as different. */
  digits: number;
  /** Which direction is favorable; null for playing time and context, which are not marked. */
  better: 'higher' | 'lower' | null;
}

const orNull = (v: number | null | undefined) => v ?? null;
const share = (part: number | null | undefined, whole: number | null | undefined) =>
  part === null || part === undefined || !whole ? null : (100 * part) / whole;
const percent = (v: number) => `${fixed(v, 1)}%`;

export const BATTING_LINES: StatLine<BattingSeason>[] = [
  { key: 'pa', label: 'PA', title: 'Plate appearances', value: (s) => orNull(s.plateAppearances), format: int, digits: 0, better: null },
  { key: 'avg', label: 'AVG', title: 'Batting average', value: (s) => orNull(s.battingAvg), format: (v) => rate(v), digits: 3, better: 'higher' },
  { key: 'obp', label: 'OBP', title: 'On-base percentage', value: (s) => orNull(s.onBasePct), format: (v) => rate(v), digits: 3, better: 'higher' },
  { key: 'slg', label: 'SLG', title: 'Slugging percentage', value: (s) => orNull(s.sluggingPct), format: (v) => rate(v), digits: 3, better: 'higher' },
  { key: 'ops', label: 'OPS', title: 'On-base plus slugging', value: (s) => orNull(s.ops), format: (v) => rate(v), digits: 3, better: 'higher' },
  { key: 'hr', label: 'HR', title: 'Home runs', value: (s) => orNull(s.homeRuns), format: int, digits: 0, better: 'higher' },
  { key: 'sb', label: 'SB', title: 'Stolen bases', value: (s) => orNull(s.stolenBases), format: int, digits: 0, better: 'higher' },
  { key: 'bbPct', label: 'BB%', title: 'Walks per plate appearance', value: (s) => share(s.walks, s.plateAppearances), format: percent, digits: 1, better: 'higher' },
  { key: 'kPct', label: 'K%', title: 'Strikeouts per plate appearance', value: (s) => share(s.strikeouts, s.plateAppearances), format: percent, digits: 1, better: 'lower' },
];

export const PITCHING_LINES: StatLine<PitchingSeason>[] = [
  { key: 'g', label: 'G', title: 'Games', value: (s) => orNull(s.games), format: int, digits: 0, better: null },
  { key: 'gs', label: 'GS', title: 'Games started', value: (s) => orNull(s.gamesStarted), format: int, digits: 0, better: null },
  // Innings are displayed from outs recorded, never from the baseball-notation decimal.
  { key: 'ip', label: 'IP', title: 'Innings pitched', value: (s) => orNull(s.ipOuts), format: (v) => innings(v), digits: 0, better: null },
  { key: 'wl', label: 'W–L', title: 'Wins and losses', value: (s) => orNull(s.wins), format: (v, s) => `${v}–${s.losses ?? '—'}`, digits: 0, better: null },
  { key: 'sv', label: 'SV', title: 'Saves', value: (s) => orNull(s.saves), format: int, digits: 0, better: null },
  { key: 'era', label: 'ERA', title: 'Earned run average', value: (s) => orNull(s.era), format: (v) => fixed(v), digits: 2, better: 'lower' },
  { key: 'whip', label: 'WHIP', title: 'Walks and hits per inning pitched', value: (s) => orNull(s.whip), format: (v) => fixed(v), digits: 2, better: 'lower' },
  { key: 'so', label: 'SO', title: 'Strikeouts', value: (s) => orNull(s.strikeouts), format: int, digits: 0, better: 'higher' },
  { key: 'k9', label: 'K/9', title: 'Strikeouts per nine innings', value: (s) => orNull(s.kPer9), format: (v) => fixed(v, 1), digits: 1, better: 'higher' },
  { key: 'kPct', label: 'K%', title: 'Strikeouts per batter faced', value: (s) => share(s.strikeouts, s.battersFaced), format: percent, digits: 1, better: 'higher' },
  { key: 'bbPct', label: 'BB%', title: 'Walks per batter faced', value: (s) => share(s.walks, s.battersFaced), format: percent, digits: 1, better: 'lower' },
];

/** The side with the favorable value, or null when equal as displayed, unknown, or not judged. */
export function favorable<S>(line: StatLine<S>, a: S, b: S): 'a' | 'b' | null {
  const [va, vb] = [line.value(a), line.value(b)];
  if (!line.better || va === null || vb === null) return null;
  const [ra, rb] = [Number(va.toFixed(line.digits)), Number(vb.toFixed(line.digits))];
  if (ra === rb) return null;
  return ra > rb === (line.better === 'higher') ? 'a' : 'b';
}

/** Seasons both players actually batted (or pitched) in, newest first. */
export function commonSeasons(a: ComparedPlayer, b: ComparedPlayer, view: View): number[] {
  // Pitchers have batting rows with no plate appearances; those are not seasons to compare.
  const played = (p: ComparedPlayer) =>
    view === 'batting'
      ? p.batting.filter((s) => (s.plateAppearances ?? 0) > 0).map((s) => s.season)
      : p.pitching.filter((s) => (s.ipOuts ?? 0) > 0 || (s.battersFaced ?? 0) > 0).map((s) => s.season);
  const other = new Set(played(b));
  return played(a).filter((s) => other.has(s)).sort((x, y) => y - x);
}

/** Pitching for two pitchers, otherwise batting; the other view when only it has common seasons. */
export function defaultView(a: ComparedPlayer, b: ComparedPlayer): View {
  const preferred: View = a.profile.primaryPosition === 'P' && b.profile.primaryPosition === 'P' ? 'pitching' : 'batting';
  const alternate: View = preferred === 'batting' ? 'pitching' : 'batting';
  return commonSeasons(a, b, preferred).length === 0 && commonSeasons(a, b, alternate).length > 0 ? alternate : preferred;
}

/** Baseball age: age on June 30 of the season.  Dates are compared as text to avoid time zones. */
export function seasonAge(birthDate: string | null, season: number): number | null {
  const match = /^(\d{4})-(\d{2}-\d{2})/.exec(birthDate ?? '');
  if (!match) return null;
  return season - Number(match[1]) - (match[2]! > '06-30' ? 1 : 0);
}

/**
 * The comparison as a CSV table (BSP-106): one row per player for the season and view shown,
 * with the context rows and every statistic as displayed.  W–L is split into W and L.
 */
export function comparisonCsv(a: ComparedPlayer, b: ComparedPlayer, season: number, view: View): CsvTable {
  const hand = view === 'batting' ? 'Bats' : 'Throws';
  const statHeaders = (view === 'batting' ? BATTING_LINES : PITCHING_LINES)
    .flatMap((l) => (l.key === 'wl' ? ['W', 'L'] : [l.label]));
  const row = (p: ComparedPlayer): CsvCell[] => {
    const s = (view === 'batting' ? p.batting : p.pitching).find((x) => x.season === season);
    const stats = view === 'batting'
      ? BATTING_LINES.map((l) => shown(l, s as BattingSeason | undefined))
      : PITCHING_LINES.flatMap((l) => {
          const ps = s as PitchingSeason | undefined;
          return l.key === 'wl' ? [ps?.wins ?? null, ps?.losses ?? null] : [shown(l, ps)];
        });
    return [p.profile.id, p.profile.name, season, s?.teams ?? null, seasonAge(p.profile.birthDate, season),
      p.profile.primaryPosition, view === 'batting' ? p.profile.bats : p.profile.throws, ...stats];
  };
  return {
    headers: ['Player ID', 'Player', 'Season', 'Team', 'Age', 'Position', hand, ...statHeaders],
    rows: [row(a), row(b)],
  };
}

function shown<S>(line: StatLine<S>, s: S | undefined): CsvCell {
  if (!s) return null;
  const v = line.value(s);
  return v === null ? null : displayedValue(line.format(v, s));
}
