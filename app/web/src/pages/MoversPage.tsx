import { Link, useSearchParams } from 'react-router-dom';
import { DataTable, type Column } from '../components/DataTable';
import { SavedViewsBar } from '../components/SavedViewsBar';
import { Card, ErrorState, Loading, Select } from '../components/ui';
import { WatchStar } from '../components/WatchStar';
import { ApiError, api, type MoverRow } from '../lib/api';
import { csvFilename } from '../lib/csv';
import { fixed, int } from '../lib/format';
import { useAsync } from '../lib/hooks';
import { MOVER_METRICS, MOVER_MINIMUMS, metricFor, signedChange, type MoverSide } from '../lib/movers';

/**
 * Performance movers: the players whose metric changed most from the previous season, among those
 * with the minimum playing time in both seasons.  Every choice lives in the address.
 */
export function MoversPage() {
  const [params, setParams] = useSearchParams();
  const seasons = useAsync((s) => api.seasons(s), []);
  // A season needs a previous one to compare with, so the earliest published season is not offered.
  const offered = (seasons.data ?? []).slice(0, -1);
  const side: MoverSide = params.get('side') === 'pitching' ? 'pitching' : 'batting';
  const season = offered.includes(Number(params.get('season'))) ? Number(params.get('season')) : offered[0];
  const metric = metricFor(side, params.get('stat') ?? '');
  const direction = params.get('direction') === 'declining' ? 'declining' : 'improving';
  const minimums = MOVER_MINIMUMS[side];
  const min = minimums.options.includes(Number(params.get('min'))) ? Number(params.get('min')) : minimums.standard;
  const set = (patch: Record<string, string>) =>
    setParams({ side, season: String(season ?? ''), stat: metric.value, direction, min: String(min), ...patch });

  const movers = useAsync(
    (s) => !season ? Promise.resolve(undefined)
      : side === 'pitching' ? api.pitchingMovers(season, metric.value, direction, min, s)
        : api.battingMovers(season, metric.value, direction, min, s),
    [season, side, metric.value, direction, min],
  );

  if (seasons.error) return <ErrorState error={seasons.error} onRetry={seasons.reload} />;
  if (!seasons.data) return <Loading />;
  if (!season) return <p className="text-sm text-slate-600">Movers need two published seasons to compare.</p>;
  const prev = season - 1;
  const volume = (r: MoverRow, which: 'prev' | 'current') => (side === 'pitching'
    ? (which === 'prev' ? r.prevInningsPitched : r.inningsPitched) ?? null
    : (which === 'prev' ? r.prevPlateAppearances : r.plateAppearances) ?? null);
  const showVolume = (v: number | null) => (side === 'pitching' ? fixed(v, 1) : int(v));

  const columns = (rows: MoverRow[]): Column<MoverRow>[] => [
    { key: 'rank', header: '#', csvHeader: 'Rank', value: (r) => rows.indexOf(r) + 1, align: 'right', width: '2.5rem' },
    { key: 'id', header: 'Player ID', value: (r) => r.playerId, exportOnly: true },
    { key: 'name', header: 'Player', value: (r) => r.playerName,
      render: (r) => (
        <span className="inline-flex items-center gap-1 whitespace-nowrap">
          <WatchStar playerId={r.playerId} playerName={r.playerName} />
          <Link className="text-field hover:underline" to={`/players/${r.playerId}`}>{r.playerName}</Link>
        </span>
      ) },
    { key: 'team', header: 'Team', title: `Teams in ${season} (and ${prev})`, value: (r) => r.teams,
      render: (r) => (r.prevTeams === r.teams ? r.teams : <>{r.teams} <span className="text-xs text-slate-500">({r.prevTeams})</span></>) },
    { key: 'vprev', header: `${minimums.unit} ${prev}`, value: (r) => volume(r, 'prev'), render: (r) => showVolume(volume(r, 'prev')), align: 'right' },
    { key: 'vcur', header: `${minimums.unit} ${season}`, value: (r) => volume(r, 'current'), render: (r) => showVolume(volume(r, 'current')), align: 'right' },
    { key: 'previous', header: `${metric.label} ${prev}`, value: (r) => r.previous, render: (r) => metric.format(r.previous), align: 'right' },
    { key: 'current', header: `${metric.label} ${season}`, value: (r) => r.current, render: (r) => metric.format(r.current), align: 'right' },
    { key: 'change', header: 'Change', value: (r) => r.change, emphasis: true, align: 'right',
      render: (r) => (
        <span className={direction === 'improving' ? 'text-emerald-700' : 'text-red-700'}>
          <span aria-hidden="true">{r.change > 0 ? '▲' : '▼'} </span>{signedChange(metric, r.change)}
        </span>
      ),
      csv: (r) => Number(r.change.toFixed(side === 'pitching' && metric.value === 'k9' ? 1 : side === 'pitching' ? 2 : 3)) },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Performance movers</h1>
          <p className="text-sm text-slate-600">The largest changes from one season to the next, to find emerging and declining players.</p>
        </div>
        <SavedViewsBar page="movers" current={{ side, season: String(season), stat: metric.value, direction, min: String(min) }} />
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <div className="flex gap-1 text-sm">
          {(['batting', 'pitching'] as const).map((s) => (
            <button key={s} type="button" aria-pressed={side === s}
              onClick={() => set({ side: s, stat: MOVER_METRICS[s][0]!.value, min: String(MOVER_MINIMUMS[s].standard) })}
              className={`rounded px-3 py-1 capitalize ${side === s ? 'bg-field text-white' : 'border bg-white'}`}>{s}</button>
          ))}
        </div>
        <Select label="Season" value={season} onChange={(v) => set({ season: String(v) })}
          options={offered.map((s) => ({ value: s, label: `${s} vs. ${s - 1}` }))} />
        <Select label="Metric" value={metric.value} onChange={(v) => set({ stat: v })}
          options={MOVER_METRICS[side].map((m) => ({ value: m.value, label: m.label }))} />
        <div className="flex gap-1 text-sm" role="group" aria-label="Direction">
          {(['improving', 'declining'] as const).map((d) => (
            <button key={d} type="button" aria-pressed={direction === d} onClick={() => set({ direction: d })}
              className={`rounded px-3 py-1 capitalize ${direction === d ? 'bg-field text-white' : 'border bg-white'}`}>{d}</button>
          ))}
        </div>
        <Select label={`Min ${minimums.unit}, both seasons`} value={min} onChange={(v) => set({ min: String(v) })}
          options={minimums.options.map((n) => ({ value: n, label: String(n) }))} />
      </div>
      {movers.error instanceof ApiError && movers.error.code === 'not_published' ? (
        <p role="status" className="rounded border border-slate-200 bg-white p-4 text-sm text-slate-600">
          Movers will appear after the next data refresh.  The season-over-season tables are built by the data pipeline and are
          not in the current release yet.
        </p>
      ) : movers.error && <ErrorState error={movers.error} onRetry={movers.reload} />}
      {movers.loading || !movers.data ? (!movers.error && <Loading />) : (
        <Card title={`${direction === 'improving' ? 'Most improved' : 'Largest declines'}: ${metric.label}, ${prev} to ${season}`}>
          <DataTable<MoverRow> dense rows={movers.data.rows} rowKey={(r) => r.playerId} columns={columns(movers.data.rows)}
            emptyText={`No player with at least ${min} ${minimums.unit} in both seasons ${direction === 'improving' ? 'improved' : 'declined'} in ${metric.label}.`}
            exportCsv={{
              filename: csvFilename(`${side}_movers`, season, metric.value, direction, `top${movers.data.rows.length}`),
              note: `The file holds the top ${movers.data.rows.length} shown.`,
            }} />
          <p className="mt-3 text-xs text-slate-500">
            Players with at least {min} {minimums.unit === 'PA' ? 'plate appearances' : 'innings'} in both {prev} and {season},
            so small samples do not dominate.  {movers.data.better === 'lower' ? `Lower ${metric.label} is better, so an improvement is a fall. ` : ''}
            A change is the difference of the values shown.  A player who missed {prev} has no change for {season}.
          </p>
        </Card>
      )}
    </div>
  );
}
