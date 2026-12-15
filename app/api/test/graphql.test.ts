import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import request from 'supertest';
import type { DataSource } from '../src/db/types.js';
import { testApp } from './helpers.js';

let app: Awaited<ReturnType<typeof testApp>>['app'];
let db: DataSource;
let queries = 0;

before(async () => {
  ({ app, db } = await testApp());
  const original = db.query.bind(db);
  db.query = ((sql: string, binds?: (string | number)[]) => {
    queries += 1;
    return original(sql, binds);
  }) as DataSource['query'];
});
after(() => db.close());

const gql = (query: string, variables: Record<string, unknown> = {}) =>
  request(app).post('/api/graphql').send({ query, variables }).expect(200);

test('player query returns reconciled ids and nested season lines', async () => {
  const res = await gql(`query ($id: ID!) { player(id: $id) { name ids { mlbam bbref matchMethod }
    battingSeasons { season homeRuns ops } } }`, { id: 'hendegu01' });
  assert.equal(res.body.errors, undefined);
  assert.equal(res.body.data.player.ids.mlbam, 683002);
  assert.ok(res.body.data.player.battingSeasons.length >= 2);
});

test('a whole roster resolves its players with one batched lookup (no N+1)', async () => {
  const standings = await gql('{ standings(season: 2025) { teamId } }');
  const teamId = standings.body.data.standings[0].teamId;
  queries = 0;
  const res = await gql(`query ($t: ID!) { teamSeason(teamId: $t, season: 2025) { teamName
    roster { games player { name ids { mlbam } } } } }`, { t: teamId });
  assert.equal(res.body.errors, undefined);
  const roster = res.body.data.teamSeason.roster;
  assert.ok(roster.length > 25);
  // standings (1) + roster (team, players, leaders: 3) + one batched player lookup = 5, regardless of roster size
  assert.ok(queries <= 6, `expected a constant number of queries, got ${queries}`);
});

test('leaderboard arguments are validated', async () => {
  const res = await gql('{ battingLeaders(season: 2024, stat: "drop") { value } }');
  assert.ok(res.body.errors?.length);
});

test('the player comparison query returns profiles without reading scouting reports (BSP-101)', async () => {
  const events: { event: string }[] = [];
  const { app: audited } = await testApp({ audit: (e) => { events.push(e as { event: string }); } });
  // The web app sends this query; keep the two in step (app/web/src/lib/api.ts).
  const res = await request(audited).post('/api/graphql').send({
    query: `query Compare($a: ID!, $b: ID!) { a: player(id: $a) { ...Side } b: player(id: $b) { ...Side } }
            fragment Side on Player { id name primaryPosition bats throws birthDate }`,
    variables: { a: 'hendegu01', b: 'hendegu01' },
  }).expect(200);
  assert.equal(res.body.errors, undefined);
  assert.deepEqual(res.body.data.a, {
    id: 'hendegu01', name: 'Gunnar Henderson', primaryPosition: 'SS', bats: 'L', throws: 'R', birthDate: '2001-06-29',
  });
  assert.equal(events.filter((e) => e.event === 'scouting_read').length, 0);
});
