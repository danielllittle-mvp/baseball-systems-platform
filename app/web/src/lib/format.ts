/** Baseball-style rate: .312 rather than 0.312. */
export const rate = (v: number | null | undefined, digits = 3) =>
  v === null || v === undefined ? '—' : v.toFixed(digits).replace(/^0(?=\.)/, '');

export const fixed = (v: number | null | undefined, digits = 2) =>
  v === null || v === undefined ? '—' : v.toFixed(digits);

export const int = (v: number | null | undefined) => (v === null || v === undefined ? '—' : v.toLocaleString());

export const signed = (v: number) => (v > 0 ? `+${v}` : `${v}`);

export const record = (w: number, l: number) => `${w}–${l}`;

export const date = (iso: string | null | undefined) =>
  iso ? new Date(iso.length === 10 ? `${iso}T00:00:00` : iso).toLocaleDateString() : '—';

export const dateTime = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString() : '—');

export const height = (inches: number | null) => (inches ? `${Math.floor(inches / 12)}'${inches % 12}"` : '—');

