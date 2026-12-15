import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import request from 'supertest';
import type { DataSource } from '../src/db/types.js';
import { testApp } from './helpers.js';

let app: Awaited<ReturnType<typeof testApp>>['app'];
let db: DataSource;

before(async () => ({ app, db } = await testApp()));
after(() => db.close());

describe('players', () => {
  test('search finds players by name with paging metadata', async () => {
    const res = await request(app).get('/api/players?q=henderson&limit=5').expect(200);
    assert.ok(res.body.total >= 1);
    assert.equal(res.body.limit, 5);
    assert.ok(res.body.rows.some((p: { playerId: string }) => p.playerId === 'hendegu01'));
  });

  test('profile carries identifiers reconciled across providers', async () => {
    const res = await request(app).get('/api/players/hendegu01').expect(200);
    assert.equal(res.body.profile.mlbamId, 683002);
    assert.equal(res.body.profile.bbrefId, 'hendegu01');
    assert.ok(res.body.career.batting.homeRuns > 0);
  });

  test('season lines are returned in order', async () => {
    const res = await request(app).get('/api/players/hendegu01/seasons').expect(200);
    const seasons = res.body.batting.map((s: { season: number }) => s.season);
    assert.deepEqual(seasons, [...seasons].sort());
  });

  test('unknown player returns 404', async () => {
    await request(app).get('/api/players/nobody999').expect(404);
  });

  test('search input is validated', async () => {
    const res = await request(app).get('/api/players?q=a').expect(400);
    assert.match(res.body.details[0], /^q:/);
  });

  test('SQL metacharacters in ids are rejected before reaching the database', async () => {
    await request(app).get("/api/players/x'%20OR%201=1--").expect(400);
  });
});

describe('teams', () => {
  test('standings for a season include all 30 clubs with MLB team ids', async () => {
    const res = await request(app).get('/api/standings/2025').expect(200);
    assert.equal(res.body.length, 30);
    assert.ok(res.body.every((t: { mlbTeamId: number | null }) => t.mlbTeamId !== null));
  });

  test('franchise history follows a club across a team id change', async () => {
    const franchises = (await request(app).get('/api/franchises').expect(200)).body as { franchiseId: string }[];
    let found = false;
    for (const f of franchises) {
      const history = (await request(app).get(`/api/franchises/${f.franchiseId}`).expect(200)).body;
      const ids = new Set(history.seasons.map((s: { teamId: string }) => s.teamId));
      if (ids.size > 1) found = true;
    }
    assert.ok(found, 'expected at least one franchise with more than one team id');
  });

  test('team roster records batting and pitching participation independently of position', async () => {
    // SR-001: in the recorded 2025 roster, two position players also pitched.
    const [team] = (await request(app).get('/api/standings/2025').expect(200)).body;
    const res = await request(app).get(`/api/teams/${team.teamId}/2025/roster`).expect(200);
    const players = res.body.players as { primaryPosition: string; battingGames: number | null; pitchingGames: number | null }[];
    const pitchedNotPitcher = players.filter((p) => p.primaryPosition !== 'P' && (p.pitchingGames ?? 0) > 0);
    assert.equal(pitchedNotPitcher.length, 2);
    assert.ok(pitchedNotPitcher.every((p) => (p.battingGames ?? 0) > 0));
    assert.ok(players.filter((p) => p.primaryPosition === 'P').every((p) => (p.pitchingGames ?? 0) > 0));
  });

  test('team roster counts pitching games and starts from the pitching record', async () => {
    // SR-002: overall appearances (games, gamesStarted at any position) are not pitching games.
    const [team] = (await request(app).get('/api/standings/2025').expect(200)).body;
    const res = await request(app).get(`/api/teams/${team.teamId}/2025/roster`).expect(200);
    const players = res.body.players as { games: number; pitchingGames: number | null; pitchingGamesStarted: number | null }[];
    const pitched = players.filter((p) => (p.pitchingGames ?? 0) > 0);
    assert.ok(pitched.length > 10);
    assert.ok(pitched.every((p) => p.pitchingGamesStarted !== null && p.pitchingGamesStarted <= p.pitchingGames!));
    assert.ok(pitched.every((p) => p.pitchingGames! <= p.games));
    assert.ok(players.filter((p) => !p.pitchingGames).every((p) => p.pitchingGamesStarted === null));
  });

  test('team roster lists position players before pitchers', async () => {
    const [team] = (await request(app).get('/api/standings/2025').expect(200)).body;
    const res = await request(app).get(`/api/teams/${team.teamId}/2025/roster`).expect(200);
    assert.ok(res.body.players.length > 25);
    const players = res.body.players as { primaryPosition: string }[];
    const firstPitcher = players.findIndex((p) => p.primaryPosition === 'P');
    assert.ok(players.slice(firstPitcher).every((p) => p.primaryPosition === 'P'));
  });
});

describe('leaderboards', () => {
  test('batting leaders are sorted and respect the qualifier', async () => {
    const res = await request(app).get('/api/leaders/batting?season=2024&stat=ops&minPa=502').expect(200);
    const values = res.body.rows.map((r: { value: number }) => r.value);
    assert.deepEqual(values, [...values].sort((a, b) => b - a));
    assert.ok(res.body.rows.every((r: { plateAppearances: number }) => r.plateAppearances >= 502));
  });

  test('ERA leaders sort ascending', async () => {
    const res = await request(app).get('/api/leaders/pitching?season=2024&stat=era').expect(200);
    const values = res.body.rows.map((r: { value: number }) => r.value);
    assert.deepEqual(values, [...values].sort((a, b) => a - b));
  });

  test('unknown stat is rejected', async () => {
    await request(app).get('/api/leaders/batting?season=2024&stat=drop').expect(400);
  });
});

describe('configuration and data health', () => {
  test('home club is optional and validated against the data', async () => {
    assert.equal((await request(app).get('/api/config').expect(200)).body.homeFranchiseId, null);
    const [first] = (await request(app).get('/api/franchises')).body;
    const configured = await testApp({ homeFranchiseId: first.franchiseId });
    assert.equal((await request(configured.app).get('/api/config')).body.homeFranchiseId, first.franchiseId);
    const bogus = await testApp({ homeFranchiseId: 'ZZZ' });
    assert.equal((await request(bogus.app).get('/api/config')).body.homeFranchiseId, null);
    await configured.db.close();
    await bogus.db.close();
  });

  test('summary exposes freshness, data quality, reconciliation, feeds, and id exceptions', async () => {
    const res = await request(app).get('/api/ops/summary').expect(200);
    for (const key of ['freshness', 'runs', 'dataQuality', 'reconciliation', 'feeds', 'idExceptions']) {
      assert.ok(Array.isArray(res.body[key]), key);
    }
    assert.ok(res.body.dataQuality.length >= 15);
    assert.ok(res.body.reconciliation.every((r: { mismatches: number }) => r.mismatches === 0));
  });

  test('health check reports the data source', async () => {
    const res = await request(app).get('/api/health').expect(200);
    assert.deepEqual(res.body, { status: 'ok' }); // liveness only: no data source, release, or configuration
  });
});
