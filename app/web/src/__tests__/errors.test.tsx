import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { vi } from 'vitest';
import { ErrorState } from '../components/ui';
import { useAsync } from '../lib/hooks';
import { PlayerPage } from '../pages/PlayerPage';

afterEach(() => vi.unstubAllGlobals());

test('"Try again" repeats a failed load, and the result replaces the error', async () => {
  let calls = 0;
  function Loader() {
    const state = useAsync(async () => {
      calls += 1;
      if (calls === 1) throw new Error('Internal server error');
      return 'loaded';
    }, []);
    if (state.error) return <ErrorState error={state.error} onRetry={state.reload} />;
    return <p>{state.data ?? 'loading'}</p>;
  }
  render(<Loader />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load data: Internal server error');
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('loaded')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(calls).toBe(2);
});

test('an error without a way to retry shows no button', () => {
  render(<ErrorState error={new Error('Not allowed')} />);
  expect(screen.queryByRole('button')).toBeNull();
});

test('an unknown player id says so and offers a search for it', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.startsWith('/api/players/nobody999/seasons')) return new Response(JSON.stringify({ batting: [], pitching: [] }), { status: 200 });
    return new Response(JSON.stringify({ error: 'Player not found' }), { status: 404 });
  }));
  render(<MemoryRouter initialEntries={['/players/nobody999']}><Routes><Route path="/players/:playerId" element={<PlayerPage />} /></Routes></MemoryRouter>);
  expect(await screen.findByRole('heading', { name: 'Player not found' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: /Search players for .nobody999./ })).toHaveAttribute('href', '/players?q=nobody999');
  expect(screen.getByRole('link', { name: 'Go to the overview' })).toHaveAttribute('href', '/');
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull(); // retrying cannot find a player that does not exist
});

test('a player with only pitching seasons opens on them, with no toggle', async () => {
  const profile = { playerId: 'arm01', playerName: 'Only Arm', primaryPosition: 'RF', bats: 'R', throws: 'R', birthDate: null,
    lastSeason: 2025, lastTeamId: 'XYZ', heightIn: 74, weightLb: 200, mlbamId: null, bbrefId: null, retroId: null, fangraphsId: null,
    idMatchMethod: 'not_matched', idBirthYearAgrees: null };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (url.endsWith('/seasons')) {
      return json({ batting: [], pitching: [{ season: 2025, teams: 'XYZ', wins: 3, losses: 1, games: 20, gamesStarted: 0, saves: 1,
        ipOuts: 90, inningsPitched: 30, strikeouts: 31, walks: 9, era: 2.7, whip: 1.1, kPer9: 9.3 }] });
    }
    return json({ profile, career: { batting: null, pitching: null } });
  }));
  render(<MemoryRouter initialEntries={['/players/arm01']}><Routes><Route path="/players/:playerId" element={<PlayerPage />} /></Routes></MemoryRouter>);
  expect(await screen.findByRole('heading', { name: /Only Arm/ })).toBeInTheDocument();
  expect(screen.getAllByRole('columnheader', { name: /^ERA/ }).length).toBeGreaterThan(0); // the pitching table is shown
  expect(screen.queryByRole('button', { name: 'batting' })).toBeNull();
});
