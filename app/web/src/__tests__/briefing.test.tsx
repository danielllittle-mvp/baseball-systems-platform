import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { vi } from 'vitest';
import { stamp } from '../components/PlayerBriefing';
import { ClubProvider } from '../lib/club';
import { PlayerPage } from '../pages/PlayerPage';

const bat = (season: number, plateAppearances: number, ops: number, homeRuns: number, teams = 'BAL') => ({
  season, teams, plateAppearances, atBats: plateAppearances - 60, hits: 150, doubles: 30, triples: 2, homeRuns, rbi: 90,
  stolenBases: 10, walks: 55, strikeouts: 120, battingAvg: 0.27, onBasePct: 0.34, sluggingPct: Number((ops - 0.34).toFixed(3)), ops });
const PROFILE = { playerId: 'examppl01', playerName: 'Example Player', primaryPosition: 'SS', bats: 'L', throws: 'R',
  birthDate: '2001-07-04', birthCity: 'Springfield', birthCountry: 'USA', debutDate: '2022-04-08', lastSeason: 2025,
  lastTeamId: 'BAL', heightIn: 74, weightLb: 210, mlbamId: 123456, bbrefId: 'exampl01', retroId: 'exapl001', fangraphsId: null,
  idMatchMethod: 'EXACT', idBirthYearAgrees: true };

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (url === '/api/config') return json({ homeFranchiseId: null, assistantEnabled: false, release: 'R-2026-12-01', user: { name: 'Ana', roles: ['viewer', 'scouting'] } });
    if (url === '/api/franchises') return json([]);
    if (url.endsWith('/seasons')) return json({ batting: [bat(2023, 420, 0.701, 12), bat(2024, 600, 0.893, 37), bat(2025, 651, 0.787, 17)], pitching: [] });
    // A user with the scouting role receives a report with the profile: it must never reach the summary.
    return json({ profile: PROFILE,
      career: { batting: { firstSeason: 2022, lastSeason: 2025, seasons: 4, games: 480, plateAppearances: 1900, hits: 470,
        homeRuns: 70, rbi: 260, stolenBases: 31, battingAvg: 0.271, sluggingPct: 0.462 }, pitching: null },
      scouting: { reportDate: '2025-08-01', reportType: 'PRO', scoutId: 'SC-SECRET', role: 'POS', hitGrade: 60, powerGrade: 70,
        runGrade: 50, fieldGrade: 55, armGrade: 60, fastballGrade: null, commandGrade: null, futureValue: 65, reportsOnFile: 3, isSynthetic: true } });
  }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const open = () => render(
  <ClubProvider><MemoryRouter initialEntries={['/players/examppl01']}>
    <Routes><Route path="/players/:playerId" element={<PlayerPage />} /></Routes>
  </MemoryRouter></ClubProvider>);

/** Click the button and capture the summary as it stands when the print dialog opens. */
async function printSummary() {
  let printed: HTMLElement | null = null;
  vi.spyOn(window, 'print').mockImplementation(() => {
    printed = screen.getByRole('article', { name: 'Player summary: Example Player' }).cloneNode(true) as HTMLElement;
  });
  fireEvent.click(await screen.findByRole('button', { name: 'Print / save summary' }));
  expect(window.print).toHaveBeenCalledTimes(1);
  return printed! as HTMLElement;
}

test('the summary carries the generation date, reporting season, release and source', async () => {
  open();
  await screen.findByText('Latest scouting report');                        // the page itself shows scouting to this user
  const s = await printSummary();
  expect(within(s).getByRole('heading', { level: 1 })).toHaveTextContent('Player summary: Example Player');
  expect(s).toHaveTextContent(/Generated \d{4}-\d{2}-\d{2} \d{2}:\d{2} · Reporting season 2025 · Data release R-2026-12-01/);
  expect(s).toHaveTextContent('Source: Lahman Baseball Database and Chadwick Bureau register (public).');
  expect(s).toHaveTextContent(/SS · Age 23 in the 2025 season · Bats L \/ Throws R · 6'2", 210 lb · Born .*Springfield, USA/);
  expect(within(s).getByText('123456').textContent).toBe('123456');           // identifiers across providers
});

test('current and previous season lines, their change, and the career summary', async () => {
  open();
  const s = await printSummary();
  const lines = within(s).getByRole('table', { name: 'Batting: current and previous season' });
  const rows = within(lines).getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell').map((c) => c.textContent));
  expect(rows.map((r) => r[0])).toEqual(['2025', '2024']);                 // newest first, only the last two seasons
  expect(rows[0]!.slice(2, 8)).toEqual(['651', '.270', '.340', '.447', '.787', '17']);
  const change = within(s).getByRole('table', { name: 'Performance change, 2024 to 2025' });
  const ops = within(change).getByRole('cell', { name: 'OPS' }).closest('tr')!;
  expect(within(ops).getAllByRole('cell').map((c) => c.textContent)).toEqual(['OPS', '.893', '.787', '−.106']);
  expect(s).toHaveTextContent('Batting, 2022–2025 (4 seasons): 1,900 PA, 470 H, 70 HR, 260 RBI, 31 SB, .271 AVG, .462 SLG.');
});

test('scouting information never appears on the summary, even for a user who can see it', async () => {
  open();
  await screen.findByText('Latest scouting report');
  const s = await printSummary();
  expect(s).toHaveTextContent('Scouting information is not included.');
  expect(s.textContent).not.toMatch(/SC-SECRET|FV|future value|scouting report/i);
});

test('the summary is mounted only while printing, including from the browser\'s own Print command', async () => {
  open();
  await screen.findByRole('button', { name: 'Print / save summary' });
  expect(screen.queryByRole('article')).toBeNull();
  fireEvent(window, new Event('beforeprint'));
  expect(screen.getByRole('article', { name: 'Player summary: Example Player' })).toBeInTheDocument();
  fireEvent(window, new Event('afterprint'));
  expect(screen.queryByRole('article')).toBeNull();
});

test('the generation stamp is unambiguous on paper', () => {
  expect(stamp(new Date(2026, 0, 5, 9, 7))).toBe('2026-01-05 09:07');
});
