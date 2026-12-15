import { useMemo, useState, type ReactNode } from 'react';
import { displayedValue, type CsvCell, type CsvTable } from '../lib/csv';
import { ExportCsvButton } from './ExportCsvButton';

export interface Column<T> {
  key: string;
  header: string;
  value: (row: T) => string | number | null | undefined; // used for sorting
  render?: (row: T) => ReactNode; // defaults to value
  align?: 'left' | 'right';
  title?: string;
  /** Emphasized column (for example, the statistic a leaderboard is ranked by). */
  emphasis?: boolean;
  /** Keep the column in view while the table scrolls horizontally; the value is its CSS left offset. */
  stickyLeft?: string;
  /** Fixed column width (CSS), for example so the next sticky column's offset is exact. */
  width?: string;
  /** CSV export (BSP-106): heading in the file, when it differs from the on-screen heading. */
  csvHeader?: string;
  /**
   * CSV export value.  By default a cell exports what it displays (".274" as 0.274, "9.5%" as 9.5);
   * a cell that renders markup, such as a link, exports `value`.  `false` leaves the column out.
   */
  csv?: ((row: T) => CsvCell) | false;
  /** Exported only, never shown: for example the player id beside the player's name. */
  exportOnly?: boolean;
}

export interface TableExport {
  filename: string;
  /** What the file holds, shown beside the button (for example, that it is the top 25 only). */
  note?: string;
}

/** The exported view: the given rows, in the given order, with the columns that export. */
export function tableCsv<T>(rows: T[], columns: Column<T>[]): CsvTable {
  const cols = columns.filter((c) => c.csv !== false);
  const cell = (c: Column<T>, row: T): CsvCell => {
    if (typeof c.csv === 'function') return c.csv(row);
    const shown = c.render ? c.render(row) : c.value(row);
    return typeof shown === 'string' || typeof shown === 'number' ? displayedValue(shown) : displayedValue(c.value(row) ?? null);
  };
  return { headers: cols.map((c) => c.csvHeader ?? c.header), rows: rows.map((r) => cols.map((c) => cell(c, r))) };
}

const cellClass = <T,>(c: Column<T>, base: string) =>
  [base, c.emphasis ? 'bg-field/5 font-semibold text-field' : '', c.stickyLeft !== undefined ? 'sticky z-10 bg-white' : '']
    .filter(Boolean).join(' ');

interface Props<T> {
  rows: T[];
  columns: Column<T>[];
  rowKey: (row: T) => string;
  initialSort?: { key: string; dir: 'asc' | 'desc' };
  highlight?: (row: T) => boolean;
  emptyText?: string;
  dense?: boolean;
  /** Adds an "Export CSV" button that exports the rows in their displayed order. */
  exportCsv?: TableExport;
}

/** Sortable table for stat grids: click a header to sort; nulls always sort last. */
export function DataTable<T>({ rows, columns: allColumns, rowKey, initialSort, highlight, emptyText = 'No rows', dense, exportCsv }: Props<T>) {
  const [sort, setSort] = useState(initialSort);
  const columns = allColumns.filter((c) => !c.exportOnly);
  const sorted = useMemo(() => {
    if (!sort) return rows;
    const col = allColumns.find((c) => c.key === sort.key);
    if (!col) return rows;
    const dir = sort.dir === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => {
      const va = col.value(a);
      const vb = col.value(b);
      if (va === null || va === undefined) return 1;
      if (vb === null || vb === undefined) return -1;
      return (va < vb ? -1 : va > vb ? 1 : 0) * dir;
    });
  }, [rows, allColumns, sort]);

  if (rows.length === 0) return <p className="py-6 text-center text-sm text-slate-500">{emptyText}</p>;

  const pad = dense ? 'px-2 py-1' : 'px-3 py-2';
  return (
    <div>
      {exportCsv && (
        <div className="mb-2">
          <ExportCsvButton filename={exportCsv.filename} note={exportCsv.note} table={() => tableCsv(sorted, allColumns)} />
        </div>
      )}
    <div className="overflow-x-auto">
      <table className="min-w-full text-sm">
        <thead>
          <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
            {columns.map((c) => {
              const active = sort?.key === c.key;
              return (
                <th
                  key={c.key}
                  title={c.title}
                  aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                  className={cellClass(c, `${pad} font-medium ${c.align === 'right' ? 'text-right' : 'text-left'}`)}
                  style={{ left: c.stickyLeft, width: c.width, minWidth: c.width, maxWidth: c.width }}
                >
                  <button
                    type="button"
                    className={`hover:text-field ${active ? 'text-field' : ''}`}
                    onClick={() =>
                      setSort({ key: c.key, dir: active && sort.dir === 'desc' ? 'asc' : 'desc' })
                    }
                  >
                    {c.header}
                    {active ? (sort.dir === 'desc' ? ' ▾' : ' ▴') : ''}
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {sorted.map((row) => (
            <tr
              key={rowKey(row)}
              className={`border-b border-slate-100 ${highlight?.(row) ? 'bg-gold/15' : 'hover:bg-slate-50'}`}
            >
              {columns.map((c) => (
                <td key={c.key} className={cellClass(c, `${pad} ${c.align === 'right' ? 'num text-right' : ''}`)}
                  style={{ left: c.stickyLeft, width: c.width, minWidth: c.width, maxWidth: c.width }}>
                  {c.render ? c.render(row) : (c.value(row) ?? '—')}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    </div>
  );
}
