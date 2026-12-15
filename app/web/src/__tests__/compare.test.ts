import type { BattingSeason, PitchingSeason } from '../lib/api';
import { BATTING_LINES, PITCHING_LINES, commonSeasons, defaultView, favorable, seasonAge, type ComparedPlayer } from '../lib/compare';

const bat = (over: Partial<BattingSeason> = {}): BattingSeason => ({
  season: 2025, teams: 'AAA', plateAppearances: 600, atBats: 540, hits: 150, doubles: 30, triples: 2, homeRuns: 20, rbi: 70,
  stolenBases: 10, walks: 50, strikeouts: 120, battingAvg: 0.278, onBasePct: 0.34, sluggingPct: 0.45, ops: 0.79, ...over,
});
const pitch = (over: Partial<PitchingSeason> = {}): PitchingSeason => ({
  season: 2025, teams: 'AAA', wins: 10, losses: 8, games: 30, gamesStarted: 30, saves: 0, ipOuts: 540, inningsPitched: 180,
  strikeouts: 180, walks: 50, era: 3.5, whip: 1.2, kPer9: 9, battersFaced: 740, ...over,
});
const player = (position: string, batting: BattingSeason[], pitching: PitchingSeason[] = []): ComparedPlayer => ({
  profile: { id: 'x', name: 'X', primaryPosition: position, bats: 'R', throws: 'R', birthDate: null }, batting, pitching,
});
const batting = (key: string) => BATTING_LINES.find((l) => l.key === key)!;
const pitching = (key: string) => PITCHING_LINES.find((l) => l.key === key)!;

test('higher is favorable for production, lower for strikeout rate, ERA and WHIP', () => {
  expect(favorable(batting('ops'), bat({ ops: 0.9 }), bat({ ops: 0.8 }))).toBe('a');
  expect(favorable(batting('kPct'), bat({ strikeouts: 150 }), bat({ strikeouts: 90 }))).toBe('b');
  expect(favorable(pitching('era'), pitch({ era: 2.5 }), pitch({ era: 3.1 }))).toBe('a');
  expect(favorable(pitching('kPct'), pitch({ strikeouts: 150 }), pitch({ strikeouts: 200 }))).toBe('b');
  expect(favorable(pitching('bbPct'), pitch({ walks: 30 }), pitch({ walks: 60 }))).toBe('a');
});

test('ties as displayed, missing values and playing time are not marked', () => {
  // 50/600 and 50/601 both show as 8.3%
  expect(favorable(batting('bbPct'), bat(), bat({ plateAppearances: 601 }))).toBeNull();
  expect(favorable(batting('ops'), bat({ ops: null }), bat())).toBeNull();
  expect(favorable(batting('pa'), bat({ plateAppearances: 700 }), bat())).toBeNull();
  expect(favorable(pitching('ip'), pitch({ ipOuts: 600 }), pitch())).toBeNull();
});

test('rates are unknown, not zero, when an input was not recorded', () => {
  expect(batting('kPct').value(bat({ strikeouts: null as unknown as number }))).toBeNull();
  expect(pitching('kPct').value(pitch({ battersFaced: null }))).toBeNull();
  expect(batting('kPct').value(bat({ strikeouts: 0 }))).toBe(0);
});

test('innings are shown in baseball notation from outs', () => {
  expect(pitching('ip').format(542, pitch())).toBe('180.2');
});

test('common seasons are newest first and leave out seasons without playing time', () => {
  const a = player('SS', [bat({ season: 2023 }), bat({ season: 2024 }), bat({ season: 2025 })]);
  const b = player('P', [bat({ season: 2023 }), bat({ season: 2024, plateAppearances: 0 }), bat({ season: 2025 })], [pitch()]);
  expect(commonSeasons(a, b, 'batting')).toEqual([2025, 2023]);
  expect(commonSeasons(a, b, 'pitching')).toEqual([]);
});

test('the default view follows the players, then whatever they have in common', () => {
  const hitter = player('SS', [bat()]);
  const pitcher = player('P', [], [pitch()]);
  expect(defaultView(hitter, hitter)).toBe('batting');
  expect(defaultView(pitcher, pitcher)).toBe('pitching');
  expect(defaultView(player('DH', [bat()], [pitch()]), pitcher)).toBe('pitching'); // a two-way player and a pitcher
});

test('age is as of June 30 of the season', () => {
  expect(seasonAge('2001-06-30', 2025)).toBe(24);
  expect(seasonAge('2001-07-01', 2025)).toBe(23);
  expect(seasonAge(null, 2025)).toBeNull();
});
