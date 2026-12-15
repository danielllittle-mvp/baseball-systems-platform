// SR-004: statistics the source did not record are null, and a null statistic never prevents
// an otherwise valid player from being returned.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createCache } from '../src/cache.js';
import type { DataSource, Row } from '../src/db/types.js';

// An early-era player: RBI, strikeouts and walks were not recorded in his seasons.
const PROFILE = { playerId: 'early01', playerName: 'Early Player', primaryPosition: 'SS', idMatchMethod: 'bbref' };
const BATTING = [
  { playerId: 'early01', season: 1880, teams: 'XX1', plateAppearances: null, hits: 90, homeRuns: 1, rbi: null, ops: null },
  { playerId: 'early01', season: 1881, teams: 'XX1', plateAppearances: 330, hits: 95, homeRuns: 2, rbi: 41, ops: 0.71 },
];
const PITCHING = [
  { playerId: 'early01', season: 1880, teams: 'XX1', wins: 1, losses: 0, saves: null, ipOuts: 27, inningsPitched: 9,
    strikeouts: null, era: 2.0, whip: null, kPer9: null },
];

const source: DataSource = {
  name: 'early-era',
  async query<T = Row>(sql: string): Promise<T[]> {
    let rows: Row[] = [];
    if (/FROM GOLD\.DIM_PLAYER/.test(sql)) rows = [PROFILE];
    else if (/FROM GOLD\.PLAYER_SEASON_BATTING/.test(sql)) rows = BATTING;
    else if (/FROM GOLD\.PLAYER_SEASON_PITCHING/.test(sql)) rows = PITCHING;
    else if (/FROM GOLD\.PLAYER_CAREER_BATTING/.test(sql)) {
      rows = [{ playerId: 'early01', seasons: 2, games: null, hits: 185, homeRuns: 3, rbi: 41, battingAvg: 0.29, sluggingPct: null }];
    } else if (/FROM GOLD\.PLAYER_CAREER_PITCHING/.test(sql)) {
      rows = [{ playerId: 'early01', seasons: 1, wins: 1, losses: 0, saves: null, ipOuts: 27, inningsPitched: 9, strikeouts: null }];
    }
    return rows as T[];
  },
  async close() {},
};

const app = createApp({ db: source, cache: createCache({ ttlMs: 0 }), logger: {},
  auth: { config: { mode: 'none', roleClaim: 'roles', roleMap: {} } } });
const gql = (query: string) => request(app).post('/api/graphql').send({ query }).expect(200);

test('a season with unrecorded RBI returns the player, with null for what was not recorded', async () => {
  const res = await gql(`{ player(id: "early01") { name
    battingSeasons { season teams plateAppearances hits homeRuns rbi ops }
    pitchingSeasons { season wins saves ipOuts strikeouts era }
    careerBatting { seasons games hits rbi }
    careerPitching { seasons wins saves strikeouts } } }`);
  assert.equal(res.body.errors, undefined);
  const p = res.body.data.player;
  assert.equal(p.name, 'Early Player');
  assert.deepEqual(p.battingSeasons[0], { season: 1880, teams: 'XX1', plateAppearances: null, hits: 90, homeRuns: 1, rbi: null, ops: null });
  assert.equal(p.battingSeasons[1].rbi, 41);
  assert.deepEqual(p.pitchingSeasons[0], { season: 1880, wins: 1, saves: null, ipOuts: 27, strikeouts: null, era: 2 });
  assert.deepEqual(p.careerBatting, { seasons: 2, games: null, hits: 185, rbi: 41 });
  assert.deepEqual(p.careerPitching, { seasons: 1, wins: 1, saves: null, strikeouts: null });
});

test('statistics are nullable in the schema; only keys and counts of seasons are guaranteed', async () => {
  const res = await gql(`{ __schema { types { name fields { name type { kind } } } } }`);
  const types = res.body.data.__schema.types as { name: string; fields: { name: string; type: { kind: string } }[] | null }[];
  // The only non-null fields the warehouse guarantees for these types (see the schema comment).
  const guaranteed: Record<string, string[]> = {
    BattingSeason: ['season', 'teams'],
    PitchingSeason: ['season', 'teams'],
    CareerBatting: ['seasons'],
    CareerPitching: ['seasons'],
    RosterEntry: ['player'],
  };
  for (const [name, allowed] of Object.entries(guaranteed)) {
    const type = types.find((t) => t.name === name);
    assert.ok(type?.fields, name);
    const nonNull = type.fields.filter((f) => f.type.kind === 'NON_NULL').map((f) => f.name);
    assert.deepEqual(nonNull, allowed, `${name}: only ${allowed.join(', ')} may be non-null`);
  }
});
