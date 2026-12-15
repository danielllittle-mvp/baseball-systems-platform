// Audit log: one JSON line per security-relevant event, written to stdout so the
// hosting platform's log service retains it (for example Azure Log Analytics).
//
// Recorded events:
//   auth_failed      a request without a valid token (reason, path, client address)
//   access_denied    an authenticated user without the required role (user, roles, role, path)
//   scouting_read    scouting data returned (user, what was read)
//   ops_read         operational data returned (user, path)
//   assistant_question  a question to the AI assistant (user, question, tools used, outcome)
//
// Ordinary data reads are covered by the request log, which also records the user.

export interface AuditEvent {
  event: 'auth_failed' | 'access_denied' | 'scouting_read' | 'ops_read' | 'assistant_question';
  [field: string]: unknown;
}

export type AuditLog = (event: AuditEvent) => void;

export function createAuditLog(write: (line: string) => void): AuditLog {
  return (event) => write(JSON.stringify({ type: 'audit', at: new Date().toISOString(), ...event }));
}
