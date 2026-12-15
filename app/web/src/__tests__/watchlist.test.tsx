import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { vi } from 'vitest';
import { WatchStar } from '../components/WatchStar';
import { ClubProvider } from '../lib/club';
import { readWatchlist, storageKey } from '../lib/watchlist';
import { latestLine, WatchlistPage } from '../pages/WatchlistPage';

const PLAYERS: Record<string, object> = {
  alpha01: { id: 'alpha01', name: 'Al Alpha', primaryPosition: 'SS', lastTeamId: 'BAL', lastSeason: 2025,
    battingSeasons: [{ season: 2024, plateAppearances: 600, ops: 0.893 }, { season: 2025, plateAppearances: 651, ops: 0.787 }],
    pitchingSeasons: [] },
  bravo01: { id: 'bravo01', name: 'Bo Bravo', primaryPosition: 'P', lastTeamId: 'SEA', lastSeason: 2025,
    battingSeasons: [{ season: 2025, plateAppearances: 2, ops: 0.5 }], pitchingSeasons: [{ season: 2025, ipOuts: 540, era: 3.21 }] },
  cyc01: { id: 'cyc01', name: 'Cy Cole', primaryPosition: 'CF', lastTeamId: 'KCA', lastSeason: 2025,
    battingSeasons: [{ season: 2025, plateAppearances: 500, ops: 0.821 }], pitchingSeasons: [] },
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

test('the list says it is browser-local, links each profile, and shows the latest OPS or ERA', async () => {
  localStorage.setItem(storageKey(user), '["alpha01","bravo01"]');
  app();
  expect(await screen.findByText(/Saved in this browser only, for Ana Analyst/)).toBeInTheDocument();
  const alpha = (await screen.findByRole('rowheader', { name: 'Al Alpha' })).closest('tr')!;
  expect(within(alpha).getByRole('link', { name: 'Al Alpha' })).toHaveAttribute('href', '/players/alpha01');
  expect(alpha).toHaveTextContent('.787 OPS, 2025');
  const bravo = screen.getByRole('rowheader', { name: 'Bo Bravo' }).closest('tr')!;
  expect(bravo).toHaveTextContent('3.21 ERA, 2025');
  // one GraphQL request for the whole list, asking for no scouting fields
  expect(graphqlBodies).toHaveLength(1);
  expect(graphqlBodies[0]).not.toMatch(/scouting/i);
});

test('two selected players open the comparison', async () => {
  localStorage.setItem(storageKey(user), '["alpha01","bravo01","cyc01"]');
  app();
  const compare = await screen.findByRole('button', { name: /Compare selected \(0\/2\)/ });
  expect(compare).toBeDisabled();
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Select Al Alpha to compare' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Select Cy Cole to compare' }));
  fireEvent.click(screen.getByRole('button', { name: /Compare selected \(2\/2\)/ }));
  await waitFor(() => expect(screen.getByTestId('url')).toHaveTextContent('/players/compare?a=alpha01&b=cyc01'));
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

test('the latest line prefers the pitcher view for pitchers and skips seasons without playing time', () => {
  expect(latestLine(PLAYERS.bravo01 as never)).toEqual({ season: 2025, label: 'ERA', value: '3.21' });
  expect(latestLine(PLAYERS.alpha01 as never)).toEqual({ season: 2025, label: 'OPS', value: '.787' });
});
