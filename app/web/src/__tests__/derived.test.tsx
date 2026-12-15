import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { vi } from 'vitest';
import type { BattingSeason, PitchingSeason } from '../lib/api';
import { ageLine, BATTING_DERIVED, PITCHING_DERIVED, seasonAge } from '../lib/derived';
import { PlayerPage } from '../pages/PlayerPage';

const bat = (o: Partial<BattingSeason>): BattingSeason => ({
  season: 2025, teams: 'BAL', plateAppearances: 651, atBats: 580, hits: 159, doubles: 30, triples: 3, homeRuns: 17, rbi: 70,
  stolenBases: 30, walks: 62, strikeouts: 137, battingAvg: 0.274, onBasePct: 0.349, sluggingPct: 0.438, ops: 0.787, ...o,
});
const pit = (o: Partial<PitchingSeason>): PitchingSeason => ({
  season: 2025, teams: 'SEA', wins: 16, losses: 6, games: 31, gamesStarted: 31, saves: 0, ipOuts: 584, inningsPitched: 194.2,
  strikeouts: 221, walks: 45, era: 2.21, whip: 0.94, kPer9: 10.2, ...o,
});
const value = <S,>(defs: { key: string; value: (s: S) => number | null; format: (v: number | null) => string }[], key: string, s: S) => {
  const d = defs.find((x) => x.key === key)!;
  return d.format(d.value(s));
};

test('hitter rates: ISO, BB%, K% and HR% at the application rounding', () => {
  const s = bat({});
  expect(value(BATTING_DERIVED, 'iso', s)).toBe('.164');    // .438 − .274
  expect(value(BATTING_DERIVED, 'bbpct', s)).toBe('9.5%');  // 62 ÷ 651
  expect(value(BATTING_DERIVED, 'kpct', s)).toBe('21.0%');  // 137 ÷ 651
  expect(value(BATTING_DERIVED, 'hrpct', s)).toBe('2.6%');  // 17 ÷ 651
});

test('pitcher rates: BB/9 from outs recorded, and K/BB', () => {
  const s = pit({});
  expect(value(PITCHING_DERIVED, 'bb9', s)).toBe('2.1');    // 27 × 45 ÷ 584
  expect(value(PITCHING_DERIVED, 'kbb', s)).toBe('4.91');   // 221 ÷ 45
});

test('zero denominators and unrecorded statistics give a dash, never zero', () => {
  expect(value(BATTING_DERIVED, 'kpct', bat({ plateAppearances: 0 }))).toBe('—');
  expect(value(BATTING_DERIVED, 'kpct', bat({ strikeouts: null as unknown as number }))).toBe('—');
  expect(value(BATTING_DERIVED, 'iso', bat({ sluggingPct: null }))).toBe('—');
  expect(value(PITCHING_DERIVED, 'kbb', pit({ walks: 0 }))).toBe('—');
  expect(value(PITCHING_DERIVED, 'bb9', pit({ ipOuts: 0 }))).toBe('—');
  expect(value(PITCHING_DERIVED, 'bb9', pit({ walks: null as unknown as number }))).toBe('—');
});

test('season age is the age on June 30, and a missing birth date is said, not guessed', () => {
  expect(seasonAge('2001-06-30', 2025)).toBe(24);
  expect(seasonAge('2001-07-01', 2025)).toBe(23);
  expect(seasonAge(null, 2025)).toBeNull();
  expect(ageLine('2001-01-15', 2025)).toBe('Age 24 in the 2025 season');
  expect(ageLine(null, 2025)).toBe('Age unknown (no birth date on record)');
  expect(ageLine('2001-01-15', null)).toBeNull();
});

describe('player page', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      if (url.endsWith('/seasons')) {
        return json({ batting: [bat({ season: 2024, plateAppearances: 719 }), bat({}), bat({ season: 2023, strikeouts: null as unknown as number })], pitching: [] });
      }
      return json({ profile: { playerId: 'examppl01', playerName: 'Example Player', primaryPosition: 'SS', bats: 'L', throws: 'R',
        birthDate: '2001-07-04', lastSeason: 2025, lastTeamId: 'BAL', heightIn: 74, weightLb: 210, mlbamId: null, bbrefId: null, retroId: null, fangraphsId: null, idMatchMethod: 'not_matched', idBirthYearAgrees: null },
      career: { batting: null, pitching: null } });
    }));
  });
  afterEach(() => vi.unstubAllGlobals());

  test('shows the season age in the header and an Age column, with derived columns and their definitions', async () => {
    render(<MemoryRouter initialEntries={['/players/examppl01']}><Routes><Route path="/players/:playerId" element={<PlayerPage />} /></Routes></MemoryRouter>);
    expect(await screen.findByText('Age 23 in the 2025 season')).toBeInTheDocument(); // born July 4: 23 on June 30, 2025
    // A batter with no pitching seasons gets no batting/pitching toggle (product review).
    expect(screen.queryByRole('button', { name: 'pitching' })).toBeNull();
    const table = screen.getAllByRole('table').at(-1)!;
    const headers = within(table).getAllByRole('columnheader').map((h) => h.textContent?.replace(/ [▴▾]$/, ''));
    expect(headers.slice(0, 3)).toEqual(['Year', 'Age', 'Team']);
    expect(headers.slice(-4)).toEqual(['ISO', 'BB%', 'K%', 'HR%']);
    expect(within(table).getByRole('columnheader', { name: 'ISO' })).toHaveAttribute('title', expect.stringContaining('SLG − AVG'));
    const early = within(table).getByRole('cell', { name: '2023' }).closest('tr')!;
    const cells = within(early).getAllByRole('cell').map((c) => c.textContent);
    expect(cells[1]).toBe('21');           // age on June 30, 2023
    expect(cells.at(-2)).toBe('—');        // K%: strikeouts not recorded, so no rate (not 0.0%)
    expect(cells.at(-1)).toBe('2.6%');     // HR% is unaffected
  });
});
