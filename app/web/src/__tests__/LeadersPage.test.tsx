import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { vi } from 'vitest';
import { leagueRanks } from '../lib/leaders';
import { LeadersPage } from '../pages/LeadersPage';

const hitter = (playerId: string, playerName: string, ops: number, over: object = {}) => ({
  playerId, playerName, teams: 'NYA', plateAppearances: 680, battingAvg: 0.3, onBasePct: 0.4, sluggingPct: ops - 0.4, ops,
  hits: 170, homeRuns: 40, rbi: 110, stolenBases: 12, value: ops, ...over,
});
const BATTING = [hitter('aa01', 'Al Able', 1.144, { homeRuns: 53 }), hitter('bb01', 'Bo Baker', 1.014, { homeRuns: 55 }),
  hitter('cc01', 'Cy Cole', 1.014, { homeRuns: 20 }), hitter('dd01', 'Di Dunn', 0.95, { homeRuns: 31 })];
const PITCHING = [{ playerId: 'pp01', playerName: 'Pat Arm', teams: 'SEA', inningsPitched: 194.2, wins: 16, era: 2.21,
  whip: 0.94, kPer9: 10.2, strikeouts: 221, saves: 0, value: 2.21 }];
let requests: string[] = [];

beforeEach(() => {
  requests = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    requests.push(url);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (url.startsWith('/api/seasons')) return json([2025, 2024]);
    if (url.startsWith('/api/leaders/pitching')) return json({ season: 2025, stat: 'era', label: 'ERA', rows: PITCHING });
    return json({ season: 2025, stat: 'ops', label: 'OPS', rows: BATTING });
  }));
});
afterEach(() => vi.unstubAllGlobals());

const open = (search: string) => render(
  <MemoryRouter initialEntries={[`/leaders${search}`]}><Routes><Route path="/leaders" element={<LeadersPage />} /></Routes></MemoryRouter>,
);
const headers = () => screen.getAllByRole('columnheader').map((h) => h.textContent);
const firstColumn = () => screen.getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[1]!.textContent);

test('league ranks share ties (1, 2, 2, 4)', () => {
  expect([...leagueRanks(BATTING as never).values()]).toEqual([1, 2, 2, 4]);
});

test('the expanded batting view shows every returned statistic and marks the ranking one', async () => {
  open('?season=2025&side=batting&stat=ops&min=502');
  await screen.findByText('Al Able');
  expect(headers()).toEqual(['#', 'Player', 'Team', 'PA', 'AVG', 'OBP', 'SLG', 'OPS ★', 'H', 'HR', 'RBI', 'SB']);
  expect(screen.getByRole('columnheader', { name: /OPS ★/ })).toHaveClass('font-semibold');
  expect(screen.getByText(/league rank by OPS, among players with at least 502 plate appearances/)).toBeInTheDocument();
  expect(requests.some((u) => u.includes('minPa=502') || u.includes('min=502'))).toBe(true); // qualification kept
});

test('the compact view keeps the original columns', async () => {
  open('?season=2025&side=batting&stat=ops&min=502&view=compact');
  await screen.findByText('Al Able');
  expect(headers()).toEqual(['#', 'Player', 'Team', 'PA', 'OPS']);
});

test('sorting a column reorders the players shown without changing their league rank', async () => {
  open('?season=2025&side=batting&stat=ops&min=502');
  await screen.findByText('Al Able');
  fireEvent.click(screen.getByRole('button', { name: 'HR' }));
  expect(firstColumn()).toEqual(['Bo Baker', 'Al Able', 'Di Dunn', 'Cy Cole']); // by HR, descending
  const ranks = screen.getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[0]!.textContent);
  expect(ranks).toEqual(['2', '1', '4', '2']); // league ranks by OPS travel with their players
  expect(screen.getByText(/does not\s+rerank the league/)).toBeInTheDocument();
});

test('the expanded pitching view shows W, ERA, WHIP, K/9, SO and SV with innings in baseball notation', async () => {
  open('?season=2025&side=pitching&stat=era&min=162');
  await screen.findByText('Pat Arm');
  expect(headers()).toEqual(['#', 'Player', 'Team', 'IP', 'W', 'ERA ★', 'WHIP', 'K/9', 'SO', 'SV']);
  const cells = within(screen.getAllByRole('row')[1]!).getAllByRole('cell').map((c) => c.textContent);
  expect(cells).toEqual(['1', 'Pat Arm', 'SEA', '194.2', '16', '2.21', '0.94', '10.2', '221', '0']);
});

test('the rank and player columns stay in view while the table scrolls sideways', async () => {
  open('?season=2025&side=batting&stat=ops&min=502');
  await screen.findByText('Al Able');
  const [rank, player] = screen.getAllByRole('columnheader');
  expect(rank).toHaveClass('sticky');
  expect(player).toHaveClass('sticky');
  expect(player!.style.left).toBe('2.5rem');
});

function Where() { return <span data-testid="url">{useLocation().pathname + useLocation().search}</span>; }

test('two ticked leaders open the comparison on the same season and view; a third replaces the oldest', async () => {
  render(
    <MemoryRouter initialEntries={['/leaders?season=2025&side=batting&stat=ops']}>
      <Routes>
        <Route path="/leaders" element={<LeadersPage />} />
        <Route path="/players/compare" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
  const button = await screen.findByRole('button', { name: /Compare selected \(0\/2\)/ });
  expect(button).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Select Al Able to compare' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Select Bo Baker to compare' }));
  expect(screen.getByRole('checkbox', { name: 'Select Al Able to compare' })).toBeChecked();
  const third = BATTING[2]!.playerName;
  fireEvent.click(screen.getByRole('checkbox', { name: `Select ${third} to compare` }));
  expect(screen.getByRole('checkbox', { name: 'Select Al Able to compare' })).not.toBeChecked(); // only two at a time
  fireEvent.click(screen.getByRole('button', { name: /Compare selected \(2\/2\)/ }));
  expect(await screen.findByTestId('url')).toHaveTextContent(
    `/players/compare?a=bb01&b=${BATTING[2]!.playerId}&season=2025&view=batting`);
});

test('changing the statistic clears the players ticked for comparison', async () => {
  open('?season=2025&side=batting&stat=ops');
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Select Al Able to compare' }));
  expect(screen.getByRole('button', { name: /Compare selected \(1\/2\)/ })).toBeInTheDocument();
  fireEvent.change(screen.getByRole('combobox', { name: /Rank by/ }), { target: { value: 'hr' } });
  expect(await screen.findByRole('button', { name: /Compare selected \(0\/2\)/ })).toBeDisabled();
});
