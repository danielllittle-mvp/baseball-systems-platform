// When Snowflake cannot be reached, the API says so (503 with a retry hint) instead of a
// generic 500, over REST and GraphQL; other failures stay masked.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createCache } from '../src/cache.js';
import { DataUnavailableError, isUnavailable, type DataSource } from '../src/db/types.js';

function appFailingWith(error: () => Error) {
  const db: DataSource = {
    name: 'down',
    query: async () => {
      throw error();
    },
    close: async () => {},
  };
  return createApp({ db, cache: createCache({ ttlMs: 0 }), logger: {}, auth: { config: { mode: 'none', roleClaim: 'roles', roleMap: {} } } });
}

test('an unreachable warehouse answers 503 with a meaningful message and a retry hint', async () => {
  const app = appFailingWith(() => new DataUnavailableError(new Error('connect ETIMEDOUT')));
  const res = await request(app).get('/api/standings/2025').expect(503);
  assert.match(res.body.error, /data warehouse is temporarily unavailable/);
  assert.equal(res.headers['retry-after'], '30');
  assert.doesNotMatch(JSON.stringify(res.body), /ETIMEDOUT/); // driver details stay in the server log
});

test('GraphQL reports the outage with a SERVICE_UNAVAILABLE code', async () => {
  const app = appFailingWith(() => new DataUnavailableError(new Error('network down')));
  const res = await request(app).post('/api/graphql').send({ query: '{ seasons }' }).expect(200);
  assert.equal(res.body.errors[0].extensions.code, 'SERVICE_UNAVAILABLE');
  assert.match(res.body.errors[0].message, /temporarily unavailable/);
});

test('other failures stay masked as internal errors', async () => {
  const app = appFailingWith(() => new Error('SQL compilation error: invalid identifier'));
  const rest = await request(app).get('/api/standings/2025').expect(500);
  assert.equal(rest.body.error, 'Internal server error');
  const gql = await request(app).post('/api/graphql').send({ query: '{ seasons }' }).expect(200);
  assert.doesNotMatch(gql.body.errors[0].message, /SQL compilation/);
});

test('driver failures before a connection, or network errors, count as unavailable', () => {
  assert.equal(isUnavailable(new Error('Incorrect username or password'), false), true);
  assert.equal(isUnavailable(Object.assign(new Error('socket hang up'), { name: 'NetworkError' }), true), true);
  assert.equal(isUnavailable(new Error('SQL compilation error'), true), false);
});
