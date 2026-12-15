/** Baseball-style rate: .312 rather than 0.312. */
export const rate = (v: number | null | undefined, digits = 3) =>
  v === null || v === undefined ? '—' : v.toFixed(digits).replace(/^0(?=\.)/, '');

export const fixed = (v: number | null | undefined, digits = 2) =>
  v === null || v === undefined ? '—' : v.toFixed(digits);

export const int = (v: number | null | undefined) => (v === null || v === undefined ? '—' : v.toLocaleString());

/**
 * Innings pitched in baseball notation, from outs recorded: the digit after the point
 * counts outs, not tenths (19 outs is 6.1, 20 outs is 6.2).  Arithmetic should use outs.
 */
export const innings = (outs: number | null | undefined) =>
  outs === null || outs === undefined ? '—' : `${Math.floor(outs / 3).toLocaleString()}.${outs % 3}`;

/** A signed whole number with a true minus sign, as elsewhere in the application: +12, −12, 0. */
export const signed = (v: number) => (v > 0 ? `+${v}` : v < 0 ? `−${Math.abs(v)}` : '0');

/** Pythagorean (expected) wins, always to one decimal so a column lines up: 80.3, 73.0. */
export const pythag = (v: number | null | undefined) => fixed(v, 1);

export const record = (w: number, l: number) => `${w}–${l}`;

export const date = (iso: string | null | undefined) =>
  iso ? new Date(iso.length === 10 ? `${iso}T00:00:00` : iso).toLocaleDateString() : '—';

export const dateTime = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString() : '—');

export const height = (inches: number | null) => (inches ? `${Math.floor(inches / 12)}'${inches % 12}"` : '—');

