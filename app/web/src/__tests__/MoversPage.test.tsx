import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { vi } from 'vitest';
import { signedChange, metricFor } from '../lib/movers';
import { MoversPage } from '../pages/MoversPage';

let requests: string[] = [];
beforeEach(() => {
  requests = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    requests.push(url);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (url.startsWith('/api/seasons')) return json([2025, 2024, 2023]);
    if (url.startsWith('/api/movers/batting')) {
      const declining = url.includes('direction=declining');
      return json({ season: 2025, previousSeason: 2024, stat: 'ops', label: 'OPS', direction: declining ? 'declining' : 'improving',
        better: 'higher', rows: declining ? [] : [
          { playerId: 'aa01', playerName: 'Al Able', teams: 'XYZ', prevTeams: 'XYZ', prevSeason: 2024,
            plateAppearances: 650, prevPlateAppearances: 600, previous: 0.72, current: 0.845, change: 0.125 },
          { playerId: 'bb01', playerName: 'Bo Baker', teams: 'XYZ', prevTeams: 'QRS', prevSeason: 2024,
            plateAppearances: 520, prevPlateAppearances: 480, previous: 0.75, current: 0.842, change: 0.092 }] });
    }
    if (url.startsWith('/api/movers/pitching')) {
      return json({ season: 2025, previousSeason: 2024, stat: 'era', label: 'ERA', direction: 'improving', better: 'lower', rows: [
        { playerId: 'pp01', playerName: 'Pat Arm', teams: 'XYZ', prevTeams: 'XYZ', prevSeason: 2024,
          inningsPitched: 195.1, prevInningsPitched: 192, previous: 2.39, current: 2.21, change: -0.18 }] });
    }
    return json([]);
  }));
});
afterEach(() => vi.unstubAllGlobals());

const open = (search = '') => render(
  <MemoryRouter initialEntries={[`/movers${search}`]}><Routes><Route path="/movers" element={<MoversPage />} /></Routes></MemoryRouter>);
const rowCells = (name: string) =>
  within(screen.getByRole('link', { name }).closest('tr')!).getAllByRole('cell').map((c) => c.textContent);

test('opens on the latest season against the one before, improving OPS, with 300 PA in both seasons', async () => {
  open();
  expect(await screen.findByRole('heading', { name: 'Most improved: OPS, 2024 to 2025' })).toBeInTheDocument();
  expect(requests).toContain('/api/movers/batting?season=2025&stat=ops&direction=improving&minPa=300');
  const headers = screen.getAllByRole('columnheader').map((h) => h.textContent!.replace(/ [▴▾]$/, ''));
  expect(headers).toEqual(['#', 'Player', 'Team', 'PA 2024', 'PA 2025', 'OPS 2024', 'OPS 2025', 'Change']);
  expect(rowCells('Al Able')).toEqual(['1', 'Al Able', 'XYZ', '600', '650', '.720', '.845', '▲ +.125']);
  expect(rowCells('Bo Baker')[2]).toBe('XYZ (QRS)');                         // moved teams: last season's in brackets
  const seasons = within(screen.getByRole('combobox', { name: /Season/ })).getAllByRole('option').map((o) => o.textContent);
  expect(seasons).toEqual(['2025 vs. 2024', '2024 vs. 2023']);                // the earliest season has nothing to compare with
});

test('pitching: lower ERA is better, so an improvement is a fall, with innings in both seasons', async () => {
  open('?side=pitching');
  expect(await screen.findByRole('link', { name: 'Pat Arm' })).toBeInTheDocument();
  expect(requests).toContain('/api/movers/pitching?season=2025&stat=era&direction=improving&minIp=50');
  expect(rowCells('Pat Arm').slice(3)).toEqual(['192.0', '195.1', '2.39', '2.21', '▼ −0.18']);
  expect(screen.getByText(/Lower ERA is better, so an improvement is a fall/)).toBeInTheDocument();
});

test('switching to declining asks for declines and says plainly when there are none', async () => {
  open();
  fireEvent.click(await screen.findByRole('button', { name: 'declining' }));
  expect(await screen.findByText(/No player with at least 300 PA in both seasons declined in OPS/)).toBeInTheDocument();
  expect(requests.at(-1)).toBe('/api/movers/batting?season=2025&stat=ops&direction=declining&minPa=300');
});

test('changes keep their sign with a true minus, in the metric\'s format', () => {
  expect(signedChange(metricFor('batting', 'ops'), 0.125)).toBe('+.125');
  expect(signedChange(metricFor('batting', 'ops'), -0.106)).toBe('−.106');
  expect(signedChange(metricFor('pitching', 'era'), -0.18)).toBe('−0.18');
  expect(signedChange(metricFor('pitching', 'k9'), 1.25)).toBe('+1.3');
});

test('before the movers tables are published, the page says when they will appear instead of showing an error', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.startsWith('/api/seasons')) return new Response(JSON.stringify([2025, 2024]), { status: 200 });
    return new Response(JSON.stringify({ error: 'This data will appear after the next data refresh.', code: 'not_published' }), { status: 503 });
  }));
  open();
  expect(await screen.findByText(/Movers will appear after the next data refresh/)).toBeInTheDocument();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('button', { name: /retry|try again/i })).toBeNull();
});

test('any other failure still shows the error with a retry', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.startsWith('/api/seasons')) return new Response(JSON.stringify([2025, 2024]), { status: 200 });
    return new Response(JSON.stringify({ error: 'Internal server error' }), { status: 500 });
  }));
  open();
  expect(await screen.findByText(/Internal server error/)).toBeInTheDocument();
  expect(screen.getByRole('alert')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  expect(screen.queryByText(/after the next data refresh/)).toBeNull();
});
