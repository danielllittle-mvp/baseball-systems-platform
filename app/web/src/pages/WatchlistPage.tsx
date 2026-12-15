import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ExportCsvButton } from '../components/ExportCsvButton';
import { Card, ErrorState, Loading } from '../components/ui';
import { api, type WatchlistPlayer } from '../lib/api';
import { displayedValue, type CsvTable } from '../lib/csv';
import { fixed, rate } from '../lib/format';
import { useAsync } from '../lib/hooks';
import { MAX_PLAYERS, useWatchlist } from '../lib/watchlist';

/** The latest season with playing time: OPS for hitters, ERA for pitchers. */
export function latestLine(p: WatchlistPlayer): { season: number; label: string; value: string } | null {
  const bat = [...p.battingSeasons].filter((s) => (s.plateAppearances ?? 0) > 0).sort((a, b) => b.season - a.season)[0];
  const pit = [...p.pitchingSeasons].filter((s) => (s.ipOuts ?? 0) > 0).sort((a, b) => b.season - a.season)[0];
  if (p.primaryPosition === 'P' && pit) return { season: pit.season, label: 'ERA', value: fixed(pit.era) };
  if (bat) return { season: bat.season, label: 'OPS', value: rate(bat.ops) };
  if (pit) return { season: pit.season, label: 'ERA', value: fixed(pit.era) };
  return null;
}

/** The watchlist as a CSV table (BSP-106), in list order; a player no longer published is kept by id. */
export function watchlistCsv(ids: string[], players: (WatchlistPlayer | null)[], unavailable: boolean[] = []): CsvTable {
  return {
    headers: ['Player ID', 'Player', 'Team', 'Position', 'Latest season', 'Latest statistic', 'Latest value', 'Note'],
    rows: ids.map((id, i) => {
      const p = players[i] ?? null;
      const line = p ? latestLine(p) : null;
      return [id, p?.name ?? null, p?.lastTeamId ?? null, p?.primaryPosition ?? null, line?.season ?? null,
        line?.label ?? null, displayedValue(line?.value),
        p ? null : unavailable[i] ? 'Could not be loaded' : 'No longer in the published data'];
    }),
  };
}

export function WatchlistPage() {
  const list = useWatchlist();
  const navigate = useNavigate();
  const [selected, setSelected] = useState<string[]>([]);
  const [confirmClear, setConfirmClear] = useState(false);
  const players = useAsync((s) => api.watchlistPlayers(list.ids, s), [list.ids.join(',')]);

  if (list.user === null) return <Loading />;
  const select = (id: string) =>
    setSelected((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id].slice(-2)));
  const chosen = selected.filter((id) => list.has(id));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">My watchlist</h1>
          <p className="text-sm text-slate-600">
            Saved in this browser only, for {list.user}: it is not shared with other devices or colleagues, and it keeps
            player identifiers only.
            {!list.persistent && ' This browser is not allowing storage, so the list will last for this visit only.'}
          </p>
        </div>
        <div className="flex gap-2 text-sm">
          <button type="button" disabled={chosen.length !== 2}
            onClick={() => navigate(`/players/compare?a=${encodeURIComponent(chosen[0]!)}&b=${encodeURIComponent(chosen[1]!)}`)}
            className="rounded bg-field px-3 py-1.5 font-medium text-white disabled:opacity-40">
            Compare selected ({chosen.length}/2)
          </button>
          {list.ids.length > 0 && (confirmClear ? (
            <>
              <button type="button" className="rounded border border-red-300 px-3 py-1.5 text-red-700"
                onClick={() => { list.clear(); setConfirmClear(false); setSelected([]); }}>Remove all {list.ids.length}</button>
              <button type="button" className="rounded border px-3 py-1.5" onClick={() => setConfirmClear(false)}>Keep</button>
            </>
          ) : (
            <button type="button" className="rounded border px-3 py-1.5" onClick={() => setConfirmClear(true)}>Clear list</button>
          ))}
        </div>
      </div>

      {list.ids.length === 0 ? (
        <Card title="No players yet">
          <p className="text-sm text-slate-600">
            Use the ☆ beside a player's name (on a player's page, in player search, or on the leaderboards) to add them.
            The list holds up to {MAX_PLAYERS} players.
          </p>
        </Card>
      ) : players.error ? <ErrorState error={players.error} onRetry={players.reload} /> : !players.data ? <Loading /> : (
        <Card title={`${list.ids.length} player${list.ids.length === 1 ? '' : 's'}`}
          actions={<ExportCsvButton filename="player_watchlist.csv"
            table={() => watchlistCsv(list.ids, players.data?.players ?? [], players.data?.unavailable)} />}>
          {players.data.unavailable.some(Boolean) && (
            <p role="status" className="mb-3 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              {players.data.unavailable.filter(Boolean).length} of {list.ids.length} players could not be loaded just now.
              The rest of the list is shown; reload the page to try again.
            </p>
          )}
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                  <th scope="col" className="px-2 py-1 text-left font-medium"><span className="sr-only">Select to compare</span></th>
                  <th scope="col" className="px-2 py-1 text-left font-medium"><span className="sr-only">Remove</span></th>
                  <th scope="col" className="px-2 py-1 text-left font-medium">Player</th>
                  <th scope="col" className="px-2 py-1 text-left font-medium">Team</th>
                  <th scope="col" className="px-2 py-1 text-left font-medium">Position</th>
                  <th scope="col" className="px-2 py-1 text-right font-medium">Latest</th>
                  <th scope="col" className="px-2 py-1 text-left font-medium">Action</th>
                </tr>
              </thead>
              <tbody>
                {list.ids.map((id, i) => {
                  const p = players.data?.players[i] ?? null;
                  const unavailable = players.data?.unavailable[i] ?? false;
                  const line = p ? latestLine(p) : null;
                  const name = p?.name ?? id;
                  return (
                    <tr key={id} className="border-b border-slate-100">
                      <td className="px-2 py-1">
                        <input type="checkbox" aria-label={`Select ${name} to compare`} checked={selected.includes(id)}
                          disabled={!p} onChange={() => select(id)} />
                      </td>
                      <td className="px-2 py-1">
                        <button type="button" onClick={() => list.remove(id)} aria-label={`Remove ${name} from watchlist`}
                          title="Remove from watchlist" className="text-gold hover:text-slate-400"><span aria-hidden="true">★</span></button>
                      </td>
                      <th scope="row" className="px-2 py-1 text-left font-normal">
                        {p ? <Link className="text-field hover:underline" to={`/players/${id}`}>{p.name}</Link>
                          : <span className="text-slate-500">{id} ({unavailable ? 'could not be loaded' : 'no longer in the published data'})</span>}
                      </th>
                      <td className="px-2 py-1">{p?.lastTeamId ?? '—'}</td>
                      <td className="px-2 py-1">{p?.primaryPosition ?? '—'}</td>
                      <td className="num px-2 py-1 text-right">
                        {line ? <>{line.value} <span className="text-xs text-slate-500">{line.label}, {line.season}</span></> : '—'}
                      </td>
                      <td className="px-2 py-1">
                        {p && <Link className="text-field hover:underline" to={`/players/compare?a=${encodeURIComponent(id)}`}>Compare</Link>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-xs text-slate-500">Tick two players and choose Compare selected, or open Compare beside one player and choose the other there.</p>
        </Card>
      )}
    </div>
  );
}
