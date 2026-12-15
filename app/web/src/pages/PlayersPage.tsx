import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { WatchStar } from '../components/WatchStar';
import { DataTable } from '../components/DataTable';
import { Card, ErrorState, Loading } from '../components/ui';
import { api, type PlayerSummary } from '../lib/api';
import { date } from '../lib/format';
import { useAsync, useDebounced } from '../lib/hooks';

export function PlayersPage() {
  const [params, setParams] = useSearchParams();
  const [text, setText] = useState(params.get('q') ?? '');
  const [offset, setOffset] = useState(0);
  const q = useDebounced(text.trim());
  const results = useAsync(
    (signal) => (q.length >= 2 ? api.searchPlayers(q, offset, signal) : Promise.resolve(undefined)),
    [q, offset],
  );

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold text-slate-900">Players</h1>
      <input
        type="search"
        autoFocus
        aria-label="Search players"
        placeholder="Search by name or player id (at least 2 characters)"
        className="w-full max-w-xl rounded-md border border-slate-300 px-3 py-2 text-sm shadow-sm focus:border-field focus:outline-none"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setOffset(0);
          setParams(e.target.value ? { q: e.target.value } : {}, { replace: true });
        }}
      />
      {results.error && <ErrorState error={results.error} onRetry={results.reload} />}
      {q.length >= 2 && results.loading && <Loading label="Searching" />}
      {results.data && (
        <Card title={`${results.data.total.toLocaleString()} matches`}
          actions={
            <div className="flex gap-2 text-sm">
              <button type="button" disabled={offset === 0} className="rounded border px-2 disabled:opacity-40"
                onClick={() => setOffset(Math.max(0, offset - 20))}>Previous</button>
              <button type="button" disabled={offset + 20 >= results.data.total} className="rounded border px-2 disabled:opacity-40"
                onClick={() => setOffset(offset + 20)}>Next</button>
            </div>
          }>
          <DataTable<PlayerSummary>
            rows={results.data.rows}
            rowKey={(r) => r.playerId}
            columns={[
              { key: 'name', header: 'Player', value: (r) => r.playerName,
                render: (r) => (
                  <span className="inline-flex items-center gap-1">
                    <WatchStar playerId={r.playerId} playerName={r.playerName} />
                    <Link className="font-medium text-field hover:underline" to={`/players/${r.playerId}`}>{r.playerName}</Link>
                  </span>
                ) },
              { key: 'pos', header: 'Pos', value: (r) => r.primaryPosition },
              { key: 'bt', header: 'B/T', value: (r) => `${r.bats ?? '?'}/${r.throws ?? '?'}` },
              { key: 'debut', header: 'Debut', value: (r) => r.debutDate, render: (r) => date(r.debutDate) },
              { key: 'last', header: 'Last season', value: (r) => r.lastSeason, align: 'right' },
              { key: 'team', header: 'Last team', value: (r) => r.lastTeamId },
              { key: 'mlbam', header: 'MLBAM id', value: (r) => r.mlbamId, align: 'right' },
            ]}
          />
        </Card>
      )}
    </div>
  );
}
