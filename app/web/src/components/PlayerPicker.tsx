import { useState } from 'react';
import { api } from '../lib/api';
import { useAsync, useDebounced } from '../lib/hooks';
import { ErrorState, Loading } from './ui';

/** Search for a player and select one.  The player on the other side cannot be selected again. */
export function PlayerPicker({ label, excludeId, onSelect, onCancel }:
  { label: string; excludeId: string | null; onSelect: (playerId: string) => void; onCancel?: () => void }) {
  const [text, setText] = useState('');
  const q = useDebounced(text.trim());
  const results = useAsync(
    (signal) => (q.length >= 2 ? api.searchPlayers(q, 0, signal) : Promise.resolve(undefined)),
    [q],
  );
  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <input type="search" autoFocus aria-label={label} placeholder={`${label}: name or player id`} value={text}
          onChange={(e) => setText(e.target.value)}
          className="w-full min-w-0 rounded-md border border-slate-300 px-3 py-2 text-sm shadow-sm focus:border-field focus:outline-none" />
        {onCancel && <button type="button" className="rounded border px-3 text-sm" onClick={onCancel}>Cancel</button>}
      </div>
      {results.error && <ErrorState error={results.error} onRetry={results.reload} />}
      {q.length >= 2 && results.loading && <Loading label="Searching" />}
      {!results.loading && results.data && (
        results.data.rows.length === 0 ? <p className="text-sm text-slate-500">No players match “{q}”.</p> : (
          <ul className="max-h-64 divide-y divide-slate-100 overflow-y-auto rounded-md border border-slate-200">
            {results.data.rows.map((r) => (
              <li key={r.playerId}>
                <button type="button" disabled={r.playerId === excludeId} onClick={() => onSelect(r.playerId)}
                  className="flex w-full justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-slate-50 disabled:opacity-50">
                  <span className="font-medium text-field">{r.playerName}</span>
                  <span className="text-slate-600">
                    {r.playerId === excludeId ? 'Already selected' : [r.primaryPosition, r.lastTeamId, r.lastSeason].filter(Boolean).join(' · ')}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )
      )}
    </div>
  );
}
