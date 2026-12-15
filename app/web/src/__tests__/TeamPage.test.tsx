import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { vi } from 'vitest';
import { TeamPage } from '../pages/TeamPage';

const player = (playerId: string, playerName: string, primaryPosition: string, battingGames: number | null,
  pitchingGames: number | null, over: object = {}) => ({
  playerId, playerName, primaryPosition, battingGames, pitchingGames, pitchingGamesStarted: pitchingGames,
  games: 150, gamesStarted: 140, bats: 'L', throws: 'R',
  atBats: 500, hits: 140, homeRuns: 30, rbi: 90, battingAvg: 0.28, ipOuts: pitchingGames ? 141 : null,
  inningsPitched: null, era: pitchingGames ? 2.87 : null, pitchingStrikeouts: pitchingGames ? 62 : null, saves: 0,
  mlbamId: null, ...over,
});
const PLAYERS = [
  player('twoway01', 'Two Way', 'DH', 158, 14, { games: 158, gamesStarted: 172 }), // two-way: starts at any position ≠ pitching starts
  player('catcher01', 'Back Stop', 'C', 120, 1, { pitchingGamesStarted: 0 }), // position player who pitched once, in relief
  player('runner01', 'Pinch Runner', 'LF', 0, null, { atBats: 0, hits: 0, homeRuns: 0, rbi: 0, battingAvg: null }), // appeared without batting or pitching
  player('starter01', 'Starting Arm', 'P', 0, 31, { atBats: 0, hits: 0, homeRuns: 0, rbi: 0, battingAvg: null }), // DH-era pitcher who never batted
  player('oldarm01', 'Old Arm', 'P', 35, 35),             // pitcher who also batted (pre-DH era)
  player('reliever01', 'Relief Arm', 'P', 1, 48, { atBats: 0, hits: 0, homeRuns: 0, rbi: 0, battingAvg: null }), // credited with a game batted, never batted
];

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.includes('/roster')) {
      return new Response(JSON.stringify({
        team: { teamId: 'XYZ', season: 2025, teamName: 'Example Club', franchiseId: 'XYZ', wins: 90, losses: 72 },
        players: PLAYERS, hrLeaders: [],
      }), { status: 200 });
    }
    return new Response('{}', { status: 503 });
  }));
});
afterEach(() => vi.unstubAllGlobals());

test('roster tables follow participation: a two-way player is in both, position decides neither', async () => {
  render(<MemoryRouter initialEntries={['/teams/XYZ/2025']}>
    <Routes><Route path="/teams/:teamId/:season" element={<TeamPage />} /></Routes></MemoryRouter>);
  const [batting, pitching] = await Promise.all([screen.findByText('Batting (4)'), screen.findByText('Pitching (5)')]);
  const names = (title: HTMLElement) => {
    let card: HTMLElement = title;
    while (!card.querySelector('table')) card = card.parentElement!;
    return within(card).getAllByRole('link').map((l) => l.textContent);
  };
  expect(names(batting).sort()).toEqual(['Back Stop', 'Old Arm', 'Pinch Runner', 'Two Way']);
  expect(names(pitching).sort()).toEqual(['Back Stop', 'Old Arm', 'Relief Arm', 'Starting Arm', 'Two Way']);
});

test('each table counts games within its own domain, not overall appearances', async () => {
  render(<MemoryRouter initialEntries={['/teams/XYZ/2025']}>
    <Routes><Route path="/teams/:teamId/:season" element={<TeamPage />} /></Routes></MemoryRouter>);
  const row = async (title: string, name: string) => {
    let card: HTMLElement = await screen.findByText(title);
    while (!card.querySelector('table')) card = card.parentElement!;
    const cells = within(within(card).getByRole('link', { name }).closest('tr')!).getAllByRole('cell');
    const heads = within(card).getAllByRole('columnheader').map((h) => h.textContent!.replace(/ [▴▾]$/, ''));
    return (h: string) => cells[heads.indexOf(h)]!.textContent;
  };
  const pitching = await row('Pitching (5)', 'Two Way');
  expect([pitching('G'), pitching('GS')]).toEqual(['14', '14']);   // not 158 games and 172 starts at any position
  const relief = await row('Pitching (5)', 'Back Stop');
  expect([relief('G'), relief('GS')]).toEqual(['1', '0']);
  const batting = await row('Batting (4)', 'Two Way');
  expect(batting('G')).toBe('158');
  expect(screen.getAllByRole('columnheader', { name: /^GS/ })[0]).toHaveAttribute('title', 'Games started as pitcher');
});
