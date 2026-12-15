/**
 * Derived statistics and season age (BSP-105), defined once for the whole application.
 *
 * Every derived value is computed from counting statistics the season tables already carry.
 * A derived value is unavailable (null, shown as a dash) when an input was not recorded or
 * its denominator is zero: an unrecorded statistic is never treated as zero.
 *
 * Rounding, as elsewhere in the application: rates such as ISO to three decimals (.248);
 * percentages to one decimal (9.5%); per-nine rates to one decimal (3.1); ratios such as
 * K/BB to two decimals (3.52).
 */
import type { BattingSeason, PitchingSeason } from './api';
import { seasonAge } from './compare';
import { fixed, rate } from './format';

export { seasonAge }; // age on June 30 of the season (BSP-101's convention)

const present = (v: number | null | undefined): v is number => v !== null && v !== undefined && Number.isFinite(v);
const divide = (num: number | null | undefined, den: number | null | undefined) =>
  present(num) && present(den) && den !== 0 ? num / den : null;

export const percent = (v: number | null) => (v === null ? '—' : `${fixed(v * 100, 1)}%`);

export interface Derived<S> {
  key: string;
  label: string;
  /** Definition shown as a tooltip. */
  title: string;
  value: (s: S) => number | null;
  format: (v: number | null) => string;
}

export const BATTING_DERIVED: Derived<BattingSeason>[] = [
  { key: 'iso', label: 'ISO', title: 'Isolated power: SLG − AVG (extra bases per at bat)',
    value: (s) => (present(s.sluggingPct) && present(s.battingAvg) ? s.sluggingPct - s.battingAvg : null), format: (v) => rate(v) },
  { key: 'bbpct', label: 'BB%', title: 'Walk rate: BB ÷ PA', value: (s) => divide(s.walks, s.plateAppearances), format: percent },
  { key: 'kpct', label: 'K%', title: 'Strikeout rate: SO ÷ PA', value: (s) => divide(s.strikeouts, s.plateAppearances), format: percent },
  { key: 'hrpct', label: 'HR%', title: 'Home run rate: HR ÷ PA', value: (s) => divide(s.homeRuns, s.plateAppearances), format: percent },
];

export const PITCHING_DERIVED: Derived<PitchingSeason>[] = [
  { key: 'bb9', label: 'BB/9', title: 'Walks per nine innings: 27 × BB ÷ outs recorded',
    value: (s) => divide(present(s.walks) ? 27 * s.walks : null, s.ipOuts), format: (v) => fixed(v, 1) },
  { key: 'kbb', label: 'K/BB', title: 'Strikeouts per walk: SO ÷ BB (a dash when there were no walks)',
    value: (s) => divide(s.strikeouts, s.walks), format: (v) => fixed(v, 2) },
];

/** "Age 24 in the 2025 season", or a statement that the birth date is not on record. */
export function ageLine(birthDate: string | null, season: number | null): string | null {
  if (season === null) return null;
  const age = seasonAge(birthDate, season);
  return age === null ? 'Age unknown (no birth date on record)' : `Age ${age} in the ${season} season`;
}

export const AGE_TITLE = 'Age on June 30 of the season, the usual baseball convention';
