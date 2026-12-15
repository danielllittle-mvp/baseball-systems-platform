import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ExportCsvButton } from '../components/ExportCsvButton';
import { Card, ErrorState, Loading } from '../components/ui';
import { api, type WatchlistPlayer } from '../lib/api';
import { csvFilename, displayedValue, type CsvTable } from '../lib/csv';
import { useAsync } from '../lib/hooks';
import { MAX_PLAYERS, useWatchlist } from '../lib/watchlist';
import {
  WATCH_BATTING, WATCH_PITCHING, defaultWatchView, isSmallSample, seasonLine, smallSampleTitle, watchlistSeasons,
  type WatchMetric, type WatchView,
} from '../lib/watchlistSeasons';

const metricsFor = (view: WatchView) => (view === 'batting' ? WATCH_BATTING : WATCH_PITCHING) as WatchMetric<unknown>[];
const absence = (view: WatchView, season: number) => `did not ${view === 'batting' ? 'bat' : 'pitch'} in ${season}`;

/**
 * The watchlist as a CSV table: one row per player in list order, for the season and view shown
 * (BSP-106; season-aware watchlist).  A player who did not play that season, or is not available,
 * keeps his row with a note.
 */
export function watchlistCsv(ids: string[], players: (WatchlistPlayer | null)[], unavailable: boolean[],
  season: number | null, view: WatchView): CsvTable {
  const metrics = metricsFor(view);
  return {
    headers: ['Player ID', 'Player', 'Season', 'Team', 'Position', ...metrics.map((m) => m.label), 'Small sample', 'Note'],
    rows: ids.map((id, i) => {
      const p = players[i] ?? null;
      const line = p && season !== null ? seasonLine(p, season, view) : null;
      const note = !p ? (unavailable[i] ? 'Could not be loaded' : 'No longer in the published data')
        : !line && season !== null ? `Did not ${view === 'batting' ? 'bat' : 'pitch'} in ${season}` : null;
      return [id, p?.name ?? null, season, (line as { teams?: string } | null)?.teams ?? null, p?.primaryPosition ?? null,
        ...metrics.map((m) => (line ? displayedValue(m.format(m.value(line))) : null)),
        line ? (isSmallSample(line, view) ? 'Yes' : 'No') : null, note];
    }),
  };
}

export function WatchlistPage() {
  const list = useWatchlist();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [selected, setSelected] = useState<string[]>([]);
  const [confirmClear, setConfirmClear] = useState(false);
  const players = useAsync((s) => api.watchlistPlayers(list.ids, s), [list.ids.join(',')]);

  if (list.user === null) return <Loading />;
  const select = (id: string) =>
    setSelected((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id].slice(-2)));
  const chosen = selected.filter((id) => list.has(id));
  const loaded = players.data?.players ?? [];

  // The season and view live in the address, so a watchlist view can be shared or saved.
  const requestedView = params.get('view');
  const view: WatchView = requestedView === 'batting' || requestedView === 'pitching' ? requestedView : defaultWatchView(loaded);
  const seasons = watchlistSeasons(loaded, view);
  const requestedSeason = Number(params.get('season'));
  const season = seasons.includes(requestedSeason) ? requestedSeason : seasons[0] ?? null;
  const update = (next: Record<string, string>) => setParams((cur) => {
    const out = new URLSearchParams(cur);
    for (const [k, v] of Object.entries(next)) out.set(k, v);
    return out;
  }, { replace: true });
  const compareLink = (a: string, b?: string) => `/players/compare?a=${encodeURIComponent(a)}${b ? `&b=${encodeURIComponent(b)}` : ''}`
    + `${season ? `&season=${season}` : ''}&view=${view}`;
  const metrics = metricsFor(view);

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
          <button type="button" disabled={chosen.length !== 2} onClick={() => navigate(compareLink(chosen[0]!, chosen[1]!))}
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
        <Card title={`${list.ids.length} player${list.ids.length === 1 ? '' : 's'}${season ? `, ${season} ${view}` : ''}`}
          actions={<ExportCsvButton filename={csvFilename('player_watchlist', season ?? 'none', view)}
            table={() => watchlistCsv(list.ids, loaded, players.data?.unavailable ?? [], season, view)} />}>
          <div className="mb-3 flex flex-wrap items-center gap-3 text-sm">
            <div className="flex gap-1" role="group" aria-label="Statistics shown">
              {(['batting', 'pitching'] as const).map((v) => (
                <button key={v} type="button" aria-pressed={view === v} onClick={() => update({ view: v })}
                  className={`rounded px-2 py-0.5 capitalize ${view === v ? 'bg-field text-white' : 'border'}`}>{v}</button>
              ))}
            </div>
            {seasons.length > 0 && (
              <label className="flex items-center gap-2">
                <span className="text-slate-600">Season</span>
                <select className="rounded border px-2 py-1" value={season ?? ''} onChange={(e) => update({ season: e.target.value })}>
                  {seasons.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </label>
            )}
            <span className="text-xs text-slate-500">Every player is shown for the same season, so the list compares like with like.</span>
          </div>
          {players.data.unavailable.some(Boolean) && (
            <p role="status" className="mb-3 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              {players.data.unavailable.filter(Boolean).length} of {list.ids.length} players could not be loaded just now.
              The rest of the list is shown; reload the page to try again.
            </p>
          )}
          {seasons.length === 0 && (
            <p className="mb-3 text-sm text-slate-600">No player on the list {view === 'batting' ? 'batted' : 'pitched'} in a published season.</p>
          )}
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                  <th scope="col" className="px-2 py-1 text-left font-medium"><span className="sr-only">Select to compare</span></th>
                  <th scope="col" className="px-2 py-1 text-left font-medium"><span className="sr-only">Remove</span></th>
                  <th scope="col" className="px-2 py-1 text-left font-medium">Player</th>
                  <th scope="col" className="px-2 py-1 text-left font-medium">Team</th>
                  <th scope="col" className="px-2 py-1 text-left font-medium">Pos</th>
                  {metrics.map((m) => (
                    <th key={m.key} scope="col" title={m.title} className="px-2 py-1 text-right font-medium">{m.label}</th>
                  ))}
                  <th scope="col" className="px-2 py-1 text-left font-medium">Action</th>
                </tr>
              </thead>
              <tbody>
                {list.ids.map((id, i) => {
                  const p = loaded[i] ?? null;
                  const unavailable = players.data?.unavailable[i] ?? false;
                  const line = p && season !== null ? seasonLine(p, season, view) : null;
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
                        {p ? (
                          <>
                            <Link className="text-field hover:underline" to={`/players/${id}`}>{p.name}</Link>
                            {!line && season !== null && <span className="ml-2 text-xs text-slate-500">{absence(view, season)}</span>}
                            {line && isSmallSample(line, view) && (
                              <span title={smallSampleTitle(view)}
                                className="ml-2 whitespace-nowrap rounded bg-amber-50 px-1 text-xs text-amber-800">
                                <span aria-hidden="true">⚠ </span>Small sample
                              </span>
                            )}
                          </>
                        ) : <span className="text-slate-500">{id} ({unavailable ? 'could not be loaded' : 'no longer in the published data'})</span>}
                      </th>
                      <td className="px-2 py-1">{(line as { teams?: string } | null)?.teams ?? '—'}</td>
                      <td className="px-2 py-1">{p?.primaryPosition ?? '—'}</td>
                      {metrics.map((m) => (
                        <td key={m.key} className="num px-2 py-1 text-right">{line ? m.format(m.value(line)) : '—'}</td>
                      ))}
                      <td className="px-2 py-1">
                        {p && <Link className="text-field hover:underline" to={compareLink(id)}>Compare</Link>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-xs text-slate-500">Tick two players and choose Compare selected, or open Compare beside one player and choose the other there.  The comparison opens on this season and view.  {view === 'batting' ? 'PA' : 'IP'} shows the playing time behind each line; ⚠ Small sample marks fewer than {view === 'batting' ? '100 plate appearances' : '20 innings'}, where rate statistics can swing widely.</p>
        </Card>
      )}
    </div>
  );
}
