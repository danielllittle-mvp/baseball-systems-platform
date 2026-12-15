// Convert driver-specific values (BigInt, JS Dates) and
// UPPER_SNAKE column names into plain JSON-friendly camelCase objects.
import type { Row } from './types.js';

const camel = (key: string) => key.toLowerCase().replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

function normalizeValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') return Number(value);
  if (value instanceof Date) return value.toISOString();
  return value;
}

export function normalizeRow(row: Row): Row {
  const out: Row = {};
  for (const [key, value] of Object.entries(row)) out[camel(key)] = normalizeValue(value);
  return out;
}
