// Authentication and role-based access for the API.
//
// Production (AUTH_MODE=oidc): every request except the liveness check carries an
// OpenID Connect access token from the organization's identity provider (for example
// Microsoft Entra ID).  The token's signature, issuer, audience, and expiry are verified
// against the provider's published keys, and its role or group claims are mapped to the
// application roles below.
//
// Local development (AUTH_MODE=none): every request acts as a local user with all roles.
// The server refuses to start that way unless it listens on a loopback address or the
// operator states that its ports are published on localhost only.
import type { NextFunction, Request, Response } from 'express';
import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import type { AuditLog } from './audit.js';

export const ROLES = ['viewer', 'scouting', 'ops', 'assistant'] as const;
export type Role = (typeof ROLES)[number];

/** What each role allows; enforced on REST routes, GraphQL fields, and assistant tools. */
export const ROLE_DESCRIPTIONS: Record<Role, string> = {
  viewer: 'Statistics, standings, rosters, leaders, and franchise history',
  scouting: 'Scouting reports and future-value grades (read through a separate Snowflake role)',
  ops: 'Data health, pipeline runs, reconciliation, and identifier exceptions',
  assistant: 'The AI assistant (each question costs model tokens)',
};

export interface User {
  id: string;
  name: string | null;
  roles: ReadonlySet<Role>;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: User;
    }
  }
}

export interface AuthConfig {
  mode: 'oidc' | 'none';
  issuer?: string;
  audience?: string;
  jwksUri?: string;
  /** Token claim holding roles or group ids (Entra ID app roles: "roles"; groups: "groups"). */
  roleClaim: string;
  /** Optional mapping from claim values (for example group object ids) to application roles. */
  roleMap: Record<string, Role>;
}

export const LOCAL_USER: User = { id: 'local-development', name: 'Local development', roles: new Set(ROLES) };

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

/** Refuses unsafe or incomplete configurations at startup rather than at the first request. */
export function validateAuthConfig(cfg: AuthConfig, host: string, allowUnauthenticated: string | undefined): void {
  if (cfg.mode === 'oidc') {
    const missing = (['issuer', 'audience', 'jwksUri'] as const).filter((k) => !cfg[k]);
    if (missing.length) throw new Error(`AUTH_MODE=oidc requires ${missing.map((k) => `OIDC_${k.replace('jwksUri', 'JWKS_URI').toUpperCase()}`).join(', ')}`);
    for (const [claim, role] of Object.entries(cfg.roleMap)) {
      if (!ROLES.includes(role)) throw new Error(`ROLE_MAP maps ${claim} to unknown role ${role}`);
    }
    return;
  }
  if (!LOOPBACK.has(host) && allowUnauthenticated !== 'local-only') {
    throw new Error(
      `AUTH_MODE=none with HOST=${host} would expose the API without authentication.  Listen on 127.0.0.1, ` +
        'or set ALLOW_UNAUTHENTICATED=local-only only where the port is published on localhost alone.',
    );
  }
}

export type TokenVerifier = (token: string) => Promise<JWTPayload>;

export function createTokenVerifier(cfg: AuthConfig, keys?: JWTVerifyGetKey): TokenVerifier {
  const getKey = keys ?? createRemoteJWKSet(new URL(String(cfg.jwksUri)));
  return async (token) =>
    (
      await jwtVerify(token, getKey, {
        issuer: cfg.issuer,
        audience: cfg.audience,
        algorithms: ['RS256', 'ES256'],
        clockTolerance: 30,
      })
    ).payload;
}

export function rolesFromClaims(payload: JWTPayload, cfg: AuthConfig): Set<Role> {
  const raw = payload[cfg.roleClaim];
  const values = Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' ? raw.split(/[ ,]+/) : [];
  const roles = new Set<Role>();
  for (const value of values) {
    const role = cfg.roleMap[value] ?? (ROLES as readonly string[]).find((r) => r === value);
    if (role) roles.add(role as Role);
  }
  return roles;
}

const unauthorized = (res: Response, message: string) =>
  res.status(401).set('WWW-Authenticate', 'Bearer').json({ error: message });

/** Establishes req.user, or answers 401. */
export function authenticate(cfg: AuthConfig, verify: TokenVerifier | null, audit: AuditLog) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (cfg.mode === 'none') {
      req.user = LOCAL_USER;
      return next();
    }
    const header = req.get('authorization') ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!token) {
      audit({ event: 'auth_failed', reason: 'missing token', path: req.originalUrl, ip: req.ip });
      return unauthorized(res, 'Authentication required');
    }
    try {
      const payload = await verify!(token);
      req.user = {
        id: String(payload.oid ?? payload.sub ?? 'unknown'),
        name: typeof payload.name === 'string' ? payload.name : null,
        roles: rolesFromClaims(payload, cfg),
      };
      return next();
    } catch (err) {
      audit({ event: 'auth_failed', reason: (err as Error).name || 'invalid token', path: req.originalUrl, ip: req.ip });
      return unauthorized(res, 'Invalid or expired token');
    }
  };
}

export function hasRole(user: User | undefined, role: Role): boolean {
  return Boolean(user?.roles.has(role));
}

/** Answers 403 unless the authenticated user holds the role. */
export function requireRole(role: Role, audit: AuditLog) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (hasRole(req.user, role)) return next();
    audit({
      event: 'access_denied',
      user: req.user?.id ?? null,
      roles: [...(req.user?.roles ?? [])],
      required: role,
      path: req.originalUrl,
    });
    res.status(403).json({ error: `This requires the ${role} role.` });
  };
}
