import { render, screen, within } from '@testing-library/react';
import { PerformanceChanges } from '../components/PerformanceChanges';
import type { BattingSeason, PitchingSeason } from '../lib/api';
import { compareBatting, comparePitching } from '../lib/changes';

const bat = (season: number, o: Partial<BattingSeason> = {}): BattingSeason => ({
  season, teams: 'BAL', plateAppearances: 650, atBats: 580, hits: 160, doubles: 30, triples: 3, homeRuns: 25,
  rbi: 80, stolenBases: 10, walks: 60, strikeouts: 140, battingAvg: 0.276, onBasePct: 0.35, sluggingPct: 0.47, ops: 0.82,
  ...o,
});
const pit = (season: number, o: Partial<PitchingSeason> = {}): PitchingSeason => ({
  season, teams: 'SEA', wins: 10, losses: 8, games: 30, gamesStarted: 30, saves: 0, ipOuts: 540, inningsPitched: 180,
  strikeouts: 190, walks: 50, era: 3.5, whip: 1.15, kPer9: 9.5, ...o,
});

// The product brief's illustration (2024 to 2025).
const y2024 = bat(2024, { plateAppearances: 719, battingAvg: 0.281, onBasePct: 0.364, sluggingPct: 0.529, ops: 0.893,
  homeRuns: 37, stolenBases: 21, strikeouts: 159, walks: 78 });
const y2025 = bat(2025, { plateAppearances: 651, battingAvg: 0.274, onBasePct: 0.349, sluggingPct: 0.438, ops: 0.787,
  homeRuns: 17, stolenBases: 30, strikeouts: 137, walks: 62 });
const byKey = (c: ReturnType<typeof compareBatting> | ReturnType<typeof comparePitching>) => {
  const found = new Map(c!.changes.map((x) => [x.key, x]));
  return (key: string) => found.get(key)!;
};

test('compares the two most recent seasons with signed, displayed-precision changes', () => {
  const c = compareBatting([bat(2022), y2024, bat(2023), y2025]);
  expect([c!.previousSeason, c!.currentSeason]).toEqual([2024, 2025]);
  const m = byKey(c);
  expect([m('avg').delta, m('avg').trend]).toEqual(['−.007', 'worse']);
  expect([m('obp').delta, m('slg').delta, m('ops').delta]).toEqual(['−.015', '−.091', '−.106']);
  expect([m('hr').delta, m('hr').trend]).toEqual(['−20', 'worse']);
  expect([m('sb').delta, m('sb').trend]).toEqual(['+9', 'better']);
});

test('a lower strikeout rate is better for a hitter, in percentage points', () => {
  const m = byKey(compareBatting([y2024, y2025]));
  expect([m('kpct').previous, m('kpct').current]).toEqual(['22.1%', '21.0%']);
  expect([m('kpct').delta, m('kpct').trend]).toEqual(['−1.1 pp', 'better']);
});

test('workload is context, never better or worse', () => {
  const m = byKey(compareBatting([y2024, y2025]));
  expect([m('pa').delta, m('pa').trend]).toEqual(['−68', 'down']);
});

test('lower ERA and WHIP are better for a pitcher; innings use baseball notation', () => {
  const c = comparePitching([pit(2024, { era: 3.85, whip: 1.22, ipOuts: 520 }), pit(2025, { era: 3.21, whip: 1.05, ipOuts: 584 })]);
  const m = byKey(c);
  expect([m('era').delta, m('era').trend]).toEqual(['−0.64', 'better']);
  expect([m('whip').delta, m('whip').trend]).toEqual(['−0.17', 'better']);
  expect([m('ip').previous, m('ip').current, m('ip').delta]).toEqual(['173.1', '194.2', '+21.1']);
});

test('a statistic that was not recorded produces no change, not a change from zero', () => {
  const m = byKey(compareBatting([bat(1910, { strikeouts: null as unknown as number }), bat(1911)]));
  expect([m('kpct').previous, m('kpct').delta, m('kpct').trend]).toEqual(['—', '—', 'unavailable']);
});

test('changes that round away are shown as no change', () => {
  const m = byKey(compareBatting([bat(2024, { battingAvg: 0.2804 }), bat(2025, { battingAvg: 0.2801 })]));
  expect([m('avg').delta, m('avg').trend]).toEqual(['No change', 'same']);
});

test('seasons without playing time are skipped and named; small samples are flagged', () => {
  const c = compareBatting([bat(2022), bat(2023, { plateAppearances: 0 }), bat(2024, { plateAppearances: 0 }), bat(2025, { plateAppearances: 80 })]);
  expect([c!.previousSeason, c!.currentSeason, c!.skippedSeasons, c!.smallSample]).toEqual([2022, 2025, [2023, 2024], true]);
  expect(compareBatting([bat(2025)])).toBeNull();
});

test('the section shows seasons, values and changes with arrows and words, not color alone', () => {
  render(<PerformanceChanges batting={[y2024, y2025]} pitching={[]} preferPitching={false} />);
  expect(screen.getByText('Performance changes, 2024 to 2025')).toBeInTheDocument();
  const row = screen.getByRole('row', { name: /SB/ });
  expect(within(row).getByText('+9')).toBeInTheDocument();
  expect(within(row).getByText('better')).toBeInTheDocument();
  expect(within(row).getByText('▲', { exact: false })).toBeInTheDocument();
  const k = screen.getByRole('row', { name: /K%/ });
  expect(within(k).getByText('better')).toBeInTheDocument();     // lower, and favorable
  expect(within(k).getByText('▼', { exact: false })).toBeInTheDocument();
});

test('a player with one season sees no section', () => {
  const { container } = render(<PerformanceChanges batting={[y2025]} pitching={[]} preferPitching={false} />);
  expect(container).toBeEmptyDOMElement();
});
