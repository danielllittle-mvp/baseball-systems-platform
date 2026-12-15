import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { vi } from 'vitest';
import { OverviewPage } from '../pages/OverviewPage';

const team = (teamId: string, teamName: string, wins: number, over: object = {}) => ({
  teamId, season: 2025, franchiseId: teamId, teamName, leagueId: 'AL', divisionId: 'E', divisionRank: 1, wins, losses: 162 - wins,
  winPct: wins / 162, runsScored: 700, runsAllowed: 650, runDifferential: 50, pythagWins: 87.6, attendance: 2000000,
  parkName: 'Example Park', wonWorldSeries: false, ...over,
});

function stub(failing: RegExp) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (failing.test(url)) return json({ error: 'Internal server error' }, 500);
    if (url.startsWith('/api/seasons')) return json([2025, 2024]);
    if (url.startsWith('/api/standings/2025')) return json([team('AAA', 'Alpha Club', 94, { wonWorldSeries: true }), team('BBB', 'Bravo Club', 80)]);
    if (url.startsWith('/api/leaders/batting')) return json({ season: 2025, stat: 'hr', label: 'Home runs', rows: [{ playerId: 'p1', playerName: 'Big Bat', teams: 'AAA', value: 51 }] });
    return json([]);
  }));
}
afterEach(() => vi.unstubAllGlobals());
const page = () => render(<MemoryRouter><OverviewPage /></MemoryRouter>);

test('a failed section is shown in that section; the rest of the overview still loads', async () => {
  stub(/\/api\/leaders\//);
  page();
  expect(await screen.findByRole('heading', { name: '2025 season overview' })).toBeInTheDocument();
  expect(await screen.findByText('World Series champion')).toBeInTheDocument();
  expect(screen.getAllByText('Alpha Club').length).toBeGreaterThan(0);          // champion and best record, from the standings
  const leaders = screen.getByRole('heading', { name: 'Home run leaders, 2025' }).closest('section')!;
  expect(await within(leaders).findByRole('alert')).toHaveTextContent('Internal server error');
  expect(screen.getAllByRole('alert')).toHaveLength(1);                         // only that section
  expect(screen.getByText('Not available')).toBeInTheDocument();                // the summary says the leader is unknown
});

test('the standings failing leaves the home run leaders in place', async () => {
  stub(/\/api\/standings\//);
  page();
  expect(await screen.findByRole('link', { name: 'Big Bat' })).toBeInTheDocument();
  expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);
});

test('without the season list nothing can be shown, and the page says so', async () => {
  stub(/\/api\/seasons/);
  page();
  expect(await screen.findByRole('alert')).toHaveTextContent('Internal server error');
  expect(screen.queryByRole('heading', { name: /season overview/ })).toBeNull();
});
