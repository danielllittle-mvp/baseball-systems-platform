import { useMemo, useState, type ReactNode } from 'react';

export interface Column<T> {
  key: string;
  header: string;
  value: (row: T) => string | number | null | undefined; // used for sorting
  render?: (row: T) => ReactNode; // defaults to value
  align?: 'left' | 'right';
  title?: string;
}

interface Props<T> {
  rows: T[];
  columns: Column<T>[];
  rowKey: (row: T) => string;
  initialSort?: { key: string; dir: 'asc' | 'desc' };
  highlight?: (row: T) => boolean;
  emptyText?: string;
  dense?: boolean;
}

/** Sortable table for stat grids: click a header to sort; nulls always sort last. */
export function DataTable<T>({ rows, columns, rowKey, initialSort, highlight, emptyText = 'No rows', dense }: Props<T>) {
  const [sort, setSort] = useState(initialSort);
  const sorted = useMemo(() => {
    if (!sort) return rows;
    const col = columns.find((c) => c.key === sort.key);
    if (!col) return rows;
    const dir = sort.dir === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => {
      const va = col.value(a);
      const vb = col.value(b);
      if (va === null || va === undefined) return 1;
      if (vb === null || vb === undefined) return -1;
      return (va < vb ? -1 : va > vb ? 1 : 0) * dir;
    });
  }, [rows, columns, sort]);

  if (rows.length === 0) return <p className="py-6 text-center text-sm text-slate-500">{emptyText}</p>;

  const pad = dense ? 'px-2 py-1' : 'px-3 py-2';
  return (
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
                  className={`${pad} font-medium ${c.align === 'right' ? 'text-right' : 'text-left'}`}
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
                <td key={c.key} className={`${pad} ${c.align === 'right' ? 'num text-right' : ''}`}>
                  {c.render ? c.render(row) : (c.value(row) ?? '—')}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
