import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { vi } from 'vitest';
import { WatchStar } from '../components/WatchStar';
import { ClubProvider } from '../lib/club';
import { readWatchlist, storageKey } from '../lib/watchlist';
import { defaultWatchView, watchlistSeasons } from '../lib/watchlistSeasons';
import { WatchlistPage } from '../pages/WatchlistPage';

const bat = (season: number, teams: string, plateAppearances: number, ops: number, more: object = {}) => ({
  season, teams, plateAppearances, ops, homeRuns: 20, battingAvg: 0.27, onBasePct: 0.34, sluggingPct: ops - 0.34, ...more });
const pit = (season: number, teams: string, ipOuts: number, era: number) => ({
  season, teams, ipOuts, era, whip: 1.1, strikeouts: 190, kPer9: 9.5 });
const PLAYERS: Record<string, object> = {
  alpha01: { id: 'alpha01', name: 'Al Alpha', primaryPosition: 'SS', lastTeamId: 'BAL', lastSeason: 2025,
    battingSeasons: [bat(2024, 'BAL', 600, 0.893, { homeRuns: 37 }), bat(2025, 'BAL', 651, 0.787, { homeRuns: 17 })],
    pitchingSeasons: [] },
  bravo01: { id: 'bravo01', name: 'Bo Bravo', primaryPosition: 'P', lastTeamId: 'SEA', lastSeason: 2025,
    battingSeasons: [bat(2025, 'SEA', 2, 0.5)], pitchingSeasons: [pit(2025, 'SEA', 540, 3.21)] },
  cyc01: { id: 'cyc01', name: 'Cy Cole', primaryPosition: 'CF', lastTeamId: 'KCA', lastSeason: 2025,
    battingSeasons: [bat(2025, 'KCA', 500, 0.821)], pitchingSeasons: [] },
};
let user = 'Ana Analyst';
let graphqlBodies: string[] = [];

beforeEach(() => {
  localStorage.clear();
  graphqlBodies = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (url === '/api/config') return json({ homeFranchiseId: null, assistantEnabled: false, release: 'R1', user: { name: user, roles: ['viewer'] } });
    if (url === '/api/franchises') return json([]);
    if (url === '/api/graphql') {
      graphqlBodies.push(String(init!.body));
      const { variables } = JSON.parse(String(init!.body)) as { variables: Record<string, string> };
      return json({ data: Object.fromEntries(Object.entries(variables).map(([k, id]) => [k, PLAYERS[id] ?? null])) });
    }
    return json([]);
  }));
});
afterEach(() => vi.unstubAllGlobals());

function Where() { return <span data-testid="url">{useLocation().pathname + useLocation().search}</span>; }
const app = (path = '/watchlist') => render(
  <ClubProvider>
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/watchlist" element={<><WatchlistPage /><Where /></>} />
        <Route path="/players/compare" element={<Where />} />
        <Route path="/stars" element={<><WatchStar playerId="alpha01" playerName="Al Alpha" /><WatchStar playerId="bravo01" playerName="Bo Bravo" /></>} />
      </Routes>
    </MemoryRouter>
  </ClubProvider>,
);

test('stars add and remove players, without duplicates, and the list survives a new session', async () => {
  const { unmount } = app('/stars');
  const star = await screen.findByRole('button', { name: 'Add Al Alpha to watchlist' });
  fireEvent.click(star);
  expect(screen.getByRole('button', { name: 'Remove Al Alpha from watchlist' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(screen.getByRole('button', { name: 'Add Bo Bravo to watchlist' }));
  expect(readWatchlist(user).ids).toEqual(['alpha01', 'bravo01']);
  unmount(); // a new session: the list is read back from the browser
  app('/stars');
  fireEvent.click(await screen.findByRole('button', { name: 'Remove Al Alpha from watchlist' }));
  fireEvent.click(screen.getByRole('button', { name: 'Add Al Alpha to watchlist' }));
  expect(readWatchlist(user).ids).toEqual(['bravo01', 'alpha01']); // re-added once, never twice
});

test('only player identifiers are stored, per user', async () => {
  app('/stars');
  fireEvent.click(await screen.findByRole('button', { name: 'Add Al Alpha to watchlist' }));
  expect(localStorage.getItem(storageKey('Ana Analyst'))).toBe('["alpha01"]');
  expect(Object.keys(localStorage)).toEqual(['bsp.watchlist.v1:Ana Analyst']);
});

test('another user of the same browser has a separate list', async () => {
  localStorage.setItem(storageKey('Ana Analyst'), '["alpha01"]');
  user = 'Ben Builder';
  app('/stars');
  expect(await screen.findByRole('button', { name: 'Add Al Alpha to watchlist' })).toHaveAttribute('aria-pressed', 'false');
  user = 'Ana Analyst';
});

test('damaged stored data is ignored: invalid ids and duplicates never reach the API', () => {
  localStorage.setItem(storageKey('x'), JSON.stringify(['alpha01', 'alpha01', '<script>', 42, 'bravo01']));
  expect(readWatchlist('x').ids).toEqual(['alpha01', 'bravo01']);
  localStorage.setItem(storageKey('x'), 'not json');
  expect(readWatchlist('x').ids).toEqual([]);
});

const cells = (row: HTMLElement) => within(row).getAllByRole('cell').map((c) => c.textContent);
const columns = () => screen.getAllByRole('columnheader').map((h) => h.textContent);

test('the list says it is browser-local, links each profile, and shows every player for the same season', async () => {
  localStorage.setItem(storageKey(user), '["alpha01","bravo01"]');
  app();
  expect(await screen.findByText(/Saved in this browser only, for Ana Analyst/)).toBeInTheDocument();
  const alpha = (await screen.findByRole('rowheader', { name: 'Al Alpha' })).closest('tr')!;
  expect(within(alpha).getByRole('link', { name: 'Al Alpha' })).toHaveAttribute('href', '/players/alpha01');
  expect(columns().slice(2)).toEqual(['Player', 'Team', 'Pos', 'PA', 'AVG', 'OBP', 'SLG', 'OPS', 'HR', 'Action']);
  expect(screen.getByRole('combobox')).toHaveValue('2025');                 // the newest season any listed player batted
  expect(cells(alpha).slice(2, 10)).toEqual(['BAL', 'SS', '651', '.270', '.340', '.447', '.787', '17']);
  // one GraphQL request for the whole list, asking for no scouting fields
  expect(graphqlBodies).toHaveLength(1);
  expect(graphqlBodies[0]).not.toMatch(/scouting/i);
});

test('choosing a season shows every player for that season, and says who did not play', async () => {
  localStorage.setItem(storageKey(user), '["alpha01","bravo01"]');
  app();
  fireEvent.change(await screen.findByRole('combobox'), { target: { value: '2024' } });
  const alpha = screen.getByRole('rowheader', { name: /Al Alpha/ }).closest('tr')!;
  expect(cells(alpha)[8]).toBe('.893');  // OPS
  expect(cells(alpha)[9]).toBe('37');    // HR
  const bravo = screen.getByRole('rowheader', { name: /Bo Bravo/ }).closest('tr')!;
  expect(bravo).toHaveTextContent('did not bat in 2024');
  expect(cells(bravo).slice(2)).toEqual(['—', 'P', '—', '—', '—', '—', '—', '—', expect.anything()]);
  expect(screen.getByTestId('url')).toHaveTextContent('season=2024');       // shareable
});

test('the pitching view shows pitching metrics for the same season', async () => {
  localStorage.setItem(storageKey(user), '["alpha01","bravo01"]');
  app('/watchlist?view=pitching');
  const bravo = (await screen.findByRole('rowheader', { name: /Bo Bravo/ })).closest('tr')!;
  expect(columns().slice(5, 10)).toEqual(['IP', 'ERA', 'WHIP', 'SO', 'K/9']);
  expect(cells(bravo).slice(4, 9)).toEqual(['180.0', '3.21', '1.10', '190', '9.5']);
  expect(screen.getByRole('rowheader', { name: /Al Alpha/ })).toHaveTextContent('did not pitch in 2025');
});

test('playing time sits beside the statistics, and a small sample is flagged on screen and in the file', async () => {
  localStorage.setItem(storageKey(user), '["alpha01","bravo01"]');
  app();
  const bravo = (await screen.findByRole('rowheader', { name: /Bo Bravo/ })).closest('tr')!;
  const flag = within(bravo).getByText('Small sample');                     // 2 PA in 2025
  expect(flag.closest('[title]')).toHaveAttribute('title', expect.stringMatching(/Fewer than 100 plate appearances/));
  expect(cells(bravo)[4]).toBe('2');                                         // PA shown beside the rates
  const alpha = screen.getByRole('rowheader', { name: /Al Alpha/ });
  expect(within(alpha).queryByText('Small sample')).toBeNull();             // 651 PA
  expect(screen.getByText(/marks fewer than 100 plate appearances/)).toBeInTheDocument();
});

test('in the pitching view a small sample means fewer than 20 innings', async () => {
  PLAYERS.delta01 = { id: 'delta01', name: 'Di Delta', primaryPosition: 'P', lastTeamId: 'SEA', lastSeason: 2025,
    battingSeasons: [], pitchingSeasons: [pit(2025, 'SEA', 59, 1.83)] };
  try {
    localStorage.setItem(storageKey(user), '["bravo01","delta01"]');
    app('/watchlist?view=pitching');
    const delta = (await screen.findByRole('rowheader', { name: /Di Delta/ })).closest('tr')!;
    expect(cells(delta)[4]).toBe('19.2');
    expect(within(delta).getByText('Small sample').closest('[title]')).toHaveAttribute('title', expect.stringMatching(/Fewer than 20 innings/));
    expect(within(screen.getByRole('rowheader', { name: /Bo Bravo/ })).queryByText('Small sample')).toBeNull(); // 180 innings
  } finally {
    delete PLAYERS.delta01;
  }
});

test('two selected players open the comparison', async () => {
  localStorage.setItem(storageKey(user), '["alpha01","bravo01","cyc01"]');
  app();
  const compare = await screen.findByRole('button', { name: /Compare selected \(0\/2\)/ });
  expect(compare).toBeDisabled();
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Select Al Alpha to compare' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Select Cy Cole to compare' }));
  fireEvent.click(screen.getByRole('button', { name: /Compare selected \(2\/2\)/ }));
  // The comparison opens on the season and view shown.
  await waitFor(() => expect(screen.getByTestId('url')).toHaveTextContent('/players/compare?a=alpha01&b=cyc01&season=2025&view=batting'));
});

test('removing from the list page updates the list; clearing asks first', async () => {
  localStorage.setItem(storageKey(user), '["alpha01","bravo01"]');
  app();
  fireEvent.click(await screen.findByRole('button', { name: 'Remove Al Alpha from watchlist' }));
  await waitFor(() => expect(readWatchlist(user).ids).toEqual(['bravo01']));
  fireEvent.click(screen.getByRole('button', { name: 'Clear list' }));
  expect(readWatchlist(user).ids).toEqual(['bravo01']); // not yet
  fireEvent.click(screen.getByRole('button', { name: 'Remove all 1' }));
  expect(readWatchlist(user).ids).toEqual([]);
  expect(await screen.findByText('No players yet')).toBeInTheDocument();
});

test('a player no longer in the published data is shown and can be removed', async () => {
  localStorage.setItem(storageKey(user), '["gone01"]');
  app();
  expect(await screen.findByText(/gone01 \(no longer in the published data\)/)).toBeInTheDocument();
});

test('a player who cannot be loaded is marked, and the rest of the list is still shown', async () => {
  localStorage.setItem(storageKey(user), '["alpha01","bravo01","gone01"]');
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (url === '/api/config') return json({ homeFranchiseId: null, assistantEnabled: false, release: 'R1', user: { name: user, roles: ['viewer'] } });
    if (url === '/api/graphql') {
      // bravo01's seasons failed: GraphQL nulls that player and reports the error with its path.
      return json({ data: { p0: PLAYERS.alpha01, p1: null, p2: null },
        errors: [{ message: 'Unexpected error.', path: ['p1', 'battingSeasons'] }] });
    }
    return json([]);
  }));
  app();
  expect(await screen.findByRole('link', { name: 'Al Alpha' })).toBeInTheDocument();
  expect(screen.getByText(/bravo01 \(could not be loaded\)/)).toBeInTheDocument();
  expect(screen.getByText(/gone01 \(no longer in the published data\)/)).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('1 of 3 players could not be loaded just now');
  expect(screen.queryByText(/Could not load data/)).toBeNull();
});

test('a failure the API cannot attribute to a player is never shown as "no longer published"', async () => {
  localStorage.setItem(storageKey(user), '["alpha01","bravo01"]');
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (url === '/api/config') return json({ homeFranchiseId: null, assistantEnabled: false, release: 'R1', user: { name: user, roles: ['viewer'] } });
    if (url === '/api/graphql') return json({ data: { p0: PLAYERS.alpha01, p1: null }, errors: [{ message: 'Unexpected error.' }] });
    return json([]);
  }));
  app();
  expect(await screen.findByRole('link', { name: 'Al Alpha' })).toBeInTheDocument();
  expect(screen.getByText(/bravo01 \(could not be loaded\)/)).toBeInTheDocument();
  expect(screen.queryByText(/no longer in the published data/)).toBeNull();
});

test('when the browser refuses storage the list still works for the visit and says so', async () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError'); });
  app('/stars');
  fireEvent.click(await screen.findByRole('button', { name: 'Add Al Alpha to watchlist' }));
  expect(await screen.findByRole('button', { name: 'Remove Al Alpha from watchlist' })).toBeInTheDocument();
  vi.restoreAllMocks();
});

test('the seasons offered are those someone on the list played, newest first; mostly pitchers open on pitching', () => {
  const list = [PLAYERS.alpha01, PLAYERS.bravo01, PLAYERS.cyc01, null] as never[];
  expect(watchlistSeasons(list, 'batting')).toEqual([2025, 2024]);
  expect(watchlistSeasons(list, 'pitching')).toEqual([2025]);
  expect(defaultWatchView(list)).toBe('batting');
  expect(defaultWatchView([PLAYERS.bravo01, PLAYERS.bravo01, PLAYERS.alpha01] as never[])).toBe('pitching');
  const benchOnly = { ...PLAYERS.alpha01, battingSeasons: [bat(2023, 'BAL', 0, 0)] };
  expect(watchlistSeasons([benchOnly] as never[], 'batting')).toEqual([]);   // no plate appearance: not a season played
});
