import { downloadCsv, type CsvTable } from '../lib/csv';

/**
 * "Export CSV" button.  The table is built only when clicked, so it always reflects what is
 * on the page at that moment.  `note` says what the file holds, for example that it contains
 * only the top-ranked players shown; it is shown beside the button and read with it.
 */
export function ExportCsvButton({ filename, table, note }: { filename: string; table: () => CsvTable; note?: string }) {
  const noteId = note ? `csv-note-${filename.replace(/\W/g, '-')}` : undefined;
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {note && <span id={noteId} className="text-xs text-slate-500">{note}</span>}
      <button type="button" aria-describedby={noteId} title={`Download ${filename}`}
        onClick={() => downloadCsv(filename, table())}
        className="rounded border border-slate-300 bg-white px-2 py-0.5 text-xs font-medium text-slate-700 hover:border-field hover:text-field">
        Export CSV
      </button>
    </div>
  );
}
