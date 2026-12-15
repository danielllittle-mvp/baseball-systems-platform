import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { vi } from 'vitest';
import { ComparePage } from '../pages/ComparePage';

const season = (year: number, over: object = {}) => ({
  season: year, teams: 'AAA', plateAppearances: 600, walks: 60, strikeouts: 120, homeRuns: 20, stolenBases: 10,
  battingAvg: 0.27, onBasePct: 0.34, sluggingPct: 0.45, ops: 0.79, ...over,
});
const players: Record<string, { name: string; pos: string; batting: object[]; pitching: object[] }> = {
  alpha01: { name: 'Al Alpha', pos: 'SS', batting: [season(2024), season(2025, { ops: 0.787 })], pitching: [] },
  bravo01: { name: 'Bo Bravo', pos: 'SS', batting: [season(2024), season(2025, { ops: 0.852, strikeouts: null })], pitching: [] },
  early01: { name: 'Ed Early', pos: 'CF', batting: [season(2024)], pitching: [] },
  pitch01: { name: 'Pat Pitch', pos: 'P', batting: [season(2025, { plateAppearances: 0 })], pitching: [{ season: 2025, teams: 'BBB', ipOuts: 300 }] },
};
const profile = (id: string) => players[id]
  ? { id, name: players[id].name, primaryPosition: players[id].pos, bats: 'R', throws: 'R', birthDate: '2001-01-01' } : null;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (url === '/api/graphql') {
      const { variables: v } = JSON.parse(String(init!.body));
      return json({ data: { a: profile(v.a), b: profile(v.b) } });
    }
    const seasons = /players\/(\w+)\/seasons/.exec(url);
    if (seasons) return json(players[seasons[1]!] ?? { batting: [], pitching: [] });
    const rows = Object.entries(players).map(([playerId, p]) => ({ playerId, playerName: p.name, primaryPosition: p.pos, lastSeason: 2025 }));
    return json({ rows, total: rows.length, limit: 20, offset: 0 });
  }));
});
afterEach(() => vi.unstubAllGlobals());

function Where() { return <span data-testid="url">{useLocation().search}</span>; }
const open = (search: string) => render(
  <MemoryRouter initialEntries={[`/players/compare${search}`]}>
    <Routes><Route path="/players/compare" element={<><ComparePage /><Where /></>} /></Routes>
  </MemoryRouter>,
);
const row = async (label: string) => within((await screen.findByRole('rowheader', { name: label })).closest('tr')!).getAllByRole('cell');

test('shows the latest common season, marks the favorable value and shows missing values as a dash', async () => {
  open('?a=alpha01&b=bravo01');
  expect(await screen.findByText('2025 batting')).toBeInTheDocument();
  const [a, b] = await row('OPS');
  expect(a).toHaveTextContent('.787');
  expect(within(a!).queryByLabelText('Favorable')).toBeNull();
  expect(within(b!).getByLabelText('Favorable')).toBeInTheDocument();
  const [ka, kb] = await row('K%');
  expect(ka).toHaveTextContent('20.0%');
  expect(kb).toHaveTextContent('—');
  expect(within(ka!).queryByLabelText('Favorable')).toBeNull(); // nothing to compare it with
});

test('a second player can be searched for, and the first cannot be selected twice', async () => {
  open('?a=alpha01');
  fireEvent.change(screen.getByLabelText('Second player'), { target: { value: 'a' } });
  fireEvent.change(screen.getByLabelText('Second player'), { target: { value: 'al' } });
  expect(await screen.findByRole('button', { name: /Al Alpha.*Already selected/ })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: /Bo Bravo/ }));
  expect(await screen.findByText('2025 batting')).toBeInTheDocument();
  expect(screen.getByTestId('url')).toHaveTextContent('?a=alpha01&b=bravo01');
});

test('replacing a player falls back to a season both played, and says so', async () => {
  open('?a=alpha01&b=bravo01&season=2025');
  fireEvent.click(await screen.findByRole('button', { name: 'Replace Bo Bravo' }));
  fireEvent.change(screen.getByLabelText('Second player'), { target: { value: 'early' } });
  fireEvent.click(await screen.findByRole('button', { name: /Ed Early/ }));
  expect(await screen.findByText('2024 batting')).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('2025 is not a batting season for both players');
});

test('sides can be swapped', async () => {
  open('?a=alpha01&b=bravo01');
  fireEvent.click(await screen.findByRole('button', { name: 'Swap sides' }));
  await waitFor(async () => expect((await row('OPS'))[0]).toHaveTextContent('.852'));
});

test('players with nothing in common, unknown ids and the same player twice are explained', async () => {
  const { unmount } = open('?a=alpha01&b=pitch01');
  expect(await screen.findByText(/no batting season in common/)).toBeInTheDocument();
  unmount();
  const first = open('?a=alpha01&b=bravo01&view=pitching');
  expect(await screen.findByText(/no pitching season in common.*Switch to batting/)).toBeInTheDocument();
  first.unmount();
  const second = open('?a=alpha01&b=nobody99');
  expect(await screen.findByText('No player with id nobody99')).toBeInTheDocument();
  second.unmount();
  open('?a=alpha01&b=alpha01');
  expect(await screen.findByLabelText('Second player')).toBeInTheDocument();
});
