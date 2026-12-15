import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { vi } from 'vitest';
import { ClubProvider } from '../lib/club';
import { cleanSettings, viewsKey } from '../lib/savedViews';
import { LeadersPage } from '../pages/LeadersPage';
import { MoversPage } from '../pages/MoversPage';

let user = 'Ana Analyst';
beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (url === '/api/config') return json({ homeFranchiseId: null, assistantEnabled: false, release: 'R1', user: { name: user, roles: ['viewer'] } });
    if (url === '/api/franchises') return json([]);
    if (url.startsWith('/api/seasons')) return json([2025, 2024, 2023]);
    if (url.startsWith('/api/movers')) return json({ season: 2025, previousSeason: 2024, stat: 'ops', label: 'OPS', direction: 'improving', better: 'higher', rows: [] });
    if (url.startsWith('/api/leaders/pitching')) return json({ season: 2025, stat: 'era', label: 'ERA', rows: [] });
    return json({ season: 2025, stat: 'hr', label: 'HR', rows: [] });
  }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function Where() { return <span data-testid="url">{useLocation().pathname + useLocation().search}</span>; }
const app = (path: string) => render(
  <ClubProvider>
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/leaders" element={<><LeadersPage /><Where /></>} />
        <Route path="/movers" element={<><MoversPage /><Where /></>} />
      </Routes>
    </MemoryRouter>
  </ClubProvider>,
);
const saveAs = async (name: string) => {
  fireEvent.click(await screen.findByRole('button', { name: 'Save this view' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'View name' }), { target: { value: name } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
};
const stored = () => JSON.parse(localStorage.getItem(viewsKey(user)) ?? '[]') as unknown[];

test('a leaderboard configuration is saved by name, settings only, for this user', async () => {
  app('/leaders?season=2024&side=pitching&stat=whip&min=100&view=compact');
  await saveAs('  2024 WHIP,   100 IP ');
  expect(await screen.findByText('Saved "2024 WHIP, 100 IP".')).toBeInTheDocument();
  expect(stored()).toEqual([{ name: '2024 WHIP, 100 IP', page: 'leaders',
    settings: { season: '2024', side: 'pitching', stat: 'whip', min: '100', view: 'compact' } }]);
  expect(screen.getByRole('combobox', { name: 'Saved views' })).toHaveValue('2024 WHIP, 100 IP'); // the view on screen
});

test('the bare address saves what is on screen, and opening a saved view restores its settings', async () => {
  localStorage.setItem(viewsKey(user), JSON.stringify([{ name: 'Old ERA', page: 'leaders',
    settings: { season: '2023', side: 'pitching', stat: 'era', min: '162', view: 'expanded' } }]));
  app('/leaders');
  await saveAs('Default board');
  expect(stored()[1]).toEqual({ name: 'Default board', page: 'leaders',
    settings: { season: '2025', side: 'batting', stat: 'hr', min: '502', view: 'expanded' } });
  fireEvent.change(screen.getByRole('combobox', { name: 'Saved views' }), { target: { value: 'Old ERA' } });
  expect(screen.getByTestId('url')).toHaveTextContent('/leaders?season=2023&side=pitching&stat=era&min=162&view=expanded');
});

test('saving under an existing name replaces it; the open view can be deleted', async () => {
  app('/leaders?season=2025&side=batting&stat=ops&min=300&view=expanded');
  await saveAs('My board');
  fireEvent.click(await screen.findByRole('button', { name: 'pitching' }));
  await saveAs('My board');
  expect(await screen.findByText('Replaced "My board".')).toBeInTheDocument();
  expect(stored()).toHaveLength(1);
  expect((stored()[0] as { settings: { side: string } }).settings.side).toBe('pitching');
  fireEvent.click(screen.getByRole('button', { name: 'Delete saved view My board' }));
  expect(stored()).toEqual([]);
  expect(screen.getByRole('combobox', { name: 'Saved views' })).toBeDisabled();
});

test('movers views are kept apart from leaderboard views', async () => {
  localStorage.setItem(viewsKey(user), JSON.stringify([{ name: 'HR board', page: 'leaders', settings: { stat: 'hr' } }]));
  app('/movers?side=batting&season=2025&stat=obp&direction=declining&min=400');
  await saveAs('OBP fallers');
  expect(stored()[1]).toEqual({ name: 'OBP fallers', page: 'movers',
    settings: { side: 'batting', season: '2025', stat: 'obp', direction: 'declining', min: '400' } });
  const options = screen.getAllByRole('option').map((o) => o.textContent);
  expect(options).toContain('OBP fallers');
  expect(options).not.toContain('HR board');
});

test('another user of the same browser has separate views', async () => {
  localStorage.setItem(viewsKey('Ana Analyst'), JSON.stringify([{ name: 'Ana view', page: 'leaders', settings: {} }]));
  user = 'Ben Scout';
  try {
    app('/leaders');
    expect(await screen.findByRole('combobox', { name: 'Saved views' })).toBeDisabled();
    expect(screen.queryByText('Ana view')).toBeNull();
  } finally { user = 'Ana Analyst'; }
});

test('damaged or foreign stored data never reaches the address', () => {
  expect(cleanSettings('leaders', { season: '2025', stat: 'hr&x=1', min: 502, side: '<b>', extra: 'x', view: 'compact' }))
    .toEqual({ season: '2025', view: 'compact' });
});

test('a damaged stored list is ignored and the page still works', async () => {
  localStorage.setItem(viewsKey(user), '{not json');
  app('/leaders');
  expect(await screen.findByRole('combobox', { name: 'Saved views' })).toBeDisabled();
});

test('when the browser refuses storage, views last for the visit and the page says so', async () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
  app('/leaders');
  await saveAs('Visit only');
  expect(await screen.findByText(/saved views last for this visit only/)).toBeInTheDocument();
  expect(screen.getByRole('option', { name: 'Visit only' })).toBeInTheDocument();
});
