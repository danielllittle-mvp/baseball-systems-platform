// Authentication, role-based access, and audit logging, with tokens signed by locally
// generated keys standing in for the organization's identity provider.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type JWK } from 'jose';
import request from 'supertest';
import { toolsFor } from '../src/assistant/tools.js';
import type { AuditEvent } from '../src/audit.js';
import { createTokenVerifier, rolesFromClaims, validateAuthConfig, type AuthConfig, type Role } from '../src/auth.js';
import type { DataSource } from '../src/db/types.js';
import { testApp } from './helpers.js';

const ISSUER = 'https://login.example.test/tenant-id/v2.0';
const AUDIENCE = 'api://baseball-systems';
const cfg: AuthConfig = {
  mode: 'oidc',
  issuer: ISSUER,
  audience: AUDIENCE,
  jwksUri: 'https://login.example.test/keys',
  roleClaim: 'roles',
  roleMap: { 'group-scouting-dept': 'scouting' },
};

let privateKey: CryptoKey;
let otherKey: CryptoKey;
let jwks: ReturnType<typeof createLocalJWKSet>;
let app: Awaited<ReturnType<typeof testApp>>['app'];
let db: DataSource;
const audit: AuditEvent[] = [];

async function token(roles: string[], overrides: { key?: CryptoKey; audience?: string; expiresIn?: string } = {}) {
  return new SignJWT({ roles, name: 'Test User', oid: 'user-123' })
    .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
    .setIssuer(ISSUER)
    .setAudience(overrides.audience ?? AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(overrides.expiresIn ?? '10m')
    .sign(overrides.key ?? privateKey);
}

/** GET with a token carrying `roles`, expecting `status`. */
const get = async (path: string, roles: string[], status: number) =>
  request(app).get(path).set('Authorization', `Bearer ${await token(roles)}`).expect(status);

before(async () => {
  const pair = await generateKeyPair('RS256', { extractable: true });
  privateKey = pair.privateKey as CryptoKey;
  otherKey = (await generateKeyPair('RS256')).privateKey as CryptoKey;
  const jwk: JWK = { ...(await exportJWK(pair.publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' };
  jwks = createLocalJWKSet({ keys: [jwk] });
  ({ app, db } = await testApp({
    auth: { config: cfg, verify: createTokenVerifier(cfg, jwks) },
    audit: (e) => audit.push(e),
  }));
});
after(() => db.close());

describe('authentication', () => {
  test('the liveness check is public and discloses nothing', async () => {
    const res = await request(app).get('/api/health').expect(200);
    assert.deepEqual(res.body, { status: 'ok' });
  });

  test('a request without a token is refused and audited', async () => {
    audit.length = 0;
    const res = await request(app).get('/api/standings/2025').expect(401);
    assert.equal(res.headers['www-authenticate'], 'Bearer');
    assert.equal(audit[0]?.event, 'auth_failed');
  });

  test('tokens that are expired, for another audience, or signed by another key are refused', async () => {
    for (const bad of [
      await token(['viewer'], { expiresIn: '-1m' }),
      await token(['viewer'], { audience: 'api://something-else' }),
      await token(['viewer'], { key: otherKey }),
    ]) {
      await request(app).get('/api/standings/2025').set('Authorization', `Bearer ${bad}`).expect(401);
    }
  });

  test('a valid token without the viewer role cannot read data', async () => {
    await get('/api/standings/2025', ['ops'], 403);
  });

  test('the config endpoint reports the signed-in user and roles', async () => {
    const res = await get('/api/config', ['viewer', 'group-scouting-dept'], 200);
    assert.equal(res.body.user.name, 'Test User');
    assert.deepEqual([...res.body.user.roles].sort(), ['scouting', 'viewer']);
  });
});

describe('roles', () => {
  test('a viewer reads statistics but never scouting data', async () => {
    await get('/api/standings/2025', ['viewer'], 200);
    const player = await get('/api/players/hendegu01', ['viewer'], 200);
    assert.ok(!('scouting' in player.body), 'no scouting field at all for a viewer');
    const [team] = (await get('/api/standings/2025', ['viewer'], 200)).body;
    const roster = await get(`/api/teams/${team.teamId}/2025/roster`, ['viewer'], 200);
    assert.ok(roster.body.players.every((p: object) => !('futureValue' in p)));
  });

  test('the scouting role adds scouting data, and each read is audited', async () => {
    audit.length = 0;
    const player = await get('/api/players/hendegu01', ['viewer', 'scouting'], 200);
    assert.ok(player.body.scouting?.isSynthetic);
    assert.deepEqual(audit.map((e) => e.event), ['scouting_read']);
    assert.equal(audit[0]?.user, 'user-123');
    const [team] = (await get('/api/standings/2025', ['viewer'], 200)).body;
    const roster = await get(`/api/teams/${team.teamId}/2025/roster`, ['viewer', 'scouting'], 200);
    assert.ok(roster.body.players.some((p: { futureValue: number | null }) => typeof p.futureValue === 'number'));
  });

  test('operational endpoints need the ops role; denials and reads are audited', async () => {
    audit.length = 0;
    await get('/api/ops/summary', ['viewer'], 403);
    assert.equal(audit.at(-1)?.event, 'access_denied');
    assert.equal(audit.at(-1)?.required, 'ops');
    await get('/api/ops/summary', ['viewer', 'ops'], 200);
    assert.equal(audit.at(-1)?.event, 'ops_read');
  });

  test('the assistant needs the assistant role', async () => {
    const t = await token(['viewer']);
    await request(app).post('/api/assistant').set('Authorization', `Bearer ${t}`).send({ question: 'Who led in home runs?' }).expect(403);
  });

  test('GraphQL refuses the scouting field without the scouting role and allows it with it', async () => {
    const query = '{ player(id: "hendegu01") { name scouting { futureValue isSynthetic } } }';
    const viewer = await request(app)
      .post('/api/graphql')
      .set('Authorization', `Bearer ${await token(['viewer'])}`)
      .send({ query })
      .expect(200);
    assert.equal(viewer.body.data.player.name, 'Gunnar Henderson');
    assert.equal(viewer.body.data.player.scouting, null);
    assert.equal(viewer.body.errors[0].extensions.code, 'FORBIDDEN');
    const scout = await request(app)
      .post('/api/graphql')
      .set('Authorization', `Bearer ${await token(['viewer', 'scouting'])}`)
      .send({ query })
      .expect(200);
    assert.equal(scout.body.errors, undefined);
    assert.equal(scout.body.data.player.scouting.isSynthetic, true);
  });
});

describe('configuration and role mapping', () => {
  test('roles come from app-role names or mapped group ids, and unknown values are ignored', () => {
    const roles = rolesFromClaims({ roles: ['viewer', 'group-scouting-dept', 'admin', 'Everyone'] }, cfg);
    assert.deepEqual([...roles].sort(), ['scouting', 'viewer']);
  });

  test('the assistant is never offered tools the user lacks the role for', () => {
    const names = (roles: Role[]) => toolsFor(new Set(roles)).map((t) => t.name);
    assert.ok(!names(['viewer', 'assistant']).includes('get_data_health'));
    assert.ok(names(['viewer', 'assistant', 'ops']).includes('get_data_health'));
  });

  test('unsafe or incomplete authentication settings stop the server at startup', () => {
    const none: AuthConfig = { mode: 'none', roleClaim: 'roles', roleMap: {} };
    assert.doesNotThrow(() => validateAuthConfig(none, '127.0.0.1', undefined));
    assert.throws(() => validateAuthConfig(none, '0.0.0.0', undefined), /would expose the API/);
    assert.doesNotThrow(() => validateAuthConfig(none, '0.0.0.0', 'local-only'));
    assert.throws(() => validateAuthConfig({ ...cfg, audience: undefined }, '0.0.0.0', undefined), /OIDC_AUDIENCE/);
    assert.throws(() => validateAuthConfig({ ...cfg, roleMap: { g: 'admin' as Role } }, '0.0.0.0', undefined), /unknown role/);
  });
});
