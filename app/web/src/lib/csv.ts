/**
 * CSV export (BSP-106).
 *
 * Files follow RFC 4180: comma separated, CRLF line ends, and a field is quoted when it holds a
 * comma, a quotation mark or a line break, with quotation marks doubled.  A UTF-8 byte order mark
 * lets Excel read accented names correctly.
 *
 * Spreadsheet formula injection: a text field that begins with =, +, -, @, a tab or a carriage
 * return could run as a formula when the file is opened in a spreadsheet.  Such a field is
 * prefixed with a single quotation mark so it is read as text.  Numbers are written as numbers,
 * so a negative value such as -12 stays numeric.
 *
 * Scouting information is restricted and is not part of the initial export: a column whose
 * heading mentions scouting or future value is refused, as a guard against a later change
 * exporting it by accident.
 */

export type CsvCell = string | number | null | undefined;

export interface CsvTable {
  headers: string[];
  rows: CsvCell[][];
}

const RESTRICTED_HEADER = /scout|future value|^fv\b/i;
const FORMULA_START = /^[=+\-@\t\r]/;

export function csvField(cell: CsvCell): string {
  if (cell === null || cell === undefined) return '';
  if (typeof cell === 'number') return Number.isFinite(cell) ? String(cell) : '';
  let text = cell;
  if (FORMULA_START.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv({ headers, rows }: CsvTable): string {
  const restricted = headers.find((h) => RESTRICTED_HEADER.test(h));
  if (restricted) throw new Error(`Column "${restricted}" holds restricted scouting information and cannot be exported`);
  return [headers, ...rows].map((r) => r.map(csvField).join(',')).join('\r\n') + '\r\n';
}

/**
 * The exported value of a cell as the page displays it: ".274" becomes 0.274, "9.5%" becomes 9.5,
 * "−0.007" (true minus) becomes -0.007, "1,234" becomes 1234, and a dash (not recorded) becomes
 * an empty field.  Anything else, such as "16–6", stays text.
 */
export function displayedValue(shown: string | number | null | undefined): CsvCell {
  if (shown === null || shown === undefined) return null;
  if (typeof shown === 'number') return shown;
  const text = shown.trim();
  if (text === '' || text === '—' || text === '-') return null;
  const normal = text.replace(/^−/, '-').replace(/^\+/, '').replace(/%$/, '').replace(/,(?=\d{3}\b)/g, '');
  return /^-?(\d+\.?\d*|\.\d+)$/.test(normal) ? Number(normal) : text;
}

/** Filenames: lower case letters, digits, underscores and dots; team and player ids keep their case. */
export function csvFilename(...parts: (string | number)[]): string {
  return `${parts.map((p) => String(p).replace(/[^A-Za-z0-9.]+/g, '_').replace(/^_|_$/g, '')).filter(Boolean).join('_')}.csv`;
}

export function downloadCsv(filename: string, table: CsvTable): void {
  const blob = new Blob(['\uFEFF', toCsv(table)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
