import { Link, useSearchParams } from 'react-router-dom';
import { DataTable } from '../components/DataTable';
import { Card, ErrorState, Loading, Select } from '../components/ui';
import { api, type LeaderRow } from '../lib/api';
import { fixed, int, rate } from '../lib/format';
import { useAsync } from '../lib/hooks';

const BATTING = [
  { value: 'hr', label: 'Home runs' }, { value: 'avg', label: 'Batting average' }, { value: 'obp', label: 'On-base pct' },
  { value: 'slg', label: 'Slugging pct' }, { value: 'ops', label: 'OPS' }, { value: 'hits', label: 'Hits' },
  { value: 'rbi', label: 'RBI' }, { value: 'sb', label: 'Stolen bases' },
];
const PITCHING = [
  { value: 'era', label: 'ERA' }, { value: 'whip', label: 'WHIP' }, { value: 'k9', label: 'K/9' },
  { value: 'so', label: 'Strikeouts' }, { value: 'wins', label: 'Wins' }, { value: 'saves', label: 'Saves' },
];
const RATE_STATS = new Set(['avg', 'obp', 'slg', 'ops']);

export function LeadersPage() {
  const [params, setParams] = useSearchParams();
  const seasons = useAsync((s) => api.seasons(s), []);
  const season = Number(params.get('season')) || seasons.data?.[0];
  const side = params.get('side') === 'pitching' ? 'pitching' : 'batting';
  const stat = params.get('stat') ?? (side === 'pitching' ? 'era' : 'hr');
  const qualifier = Number(params.get('min') ?? (side === 'pitching' ? 162 : 502));
  const set = (patch: Record<string, string>) => setParams({ season: String(season), side, stat, min: String(qualifier), ...patch });

  const leaders = useAsync(
    (s) => !season ? Promise.resolve(undefined)
      : side === 'pitching' ? api.pitchingLeaders(season, stat, qualifier, s) : api.battingLeaders(season, stat, qualifier, s),
    [season, side, stat, qualifier],
  );

  if (seasons.error) return <ErrorState error={seasons.error} />;
  if (!seasons.data || !season) return <Loading />;
  const format = (v: number) => (side === 'batting' ? (RATE_STATS.has(stat) ? rate(v) : String(v))
    : stat === 'era' || stat === 'whip' ? fixed(v) : stat === 'k9' ? fixed(v, 1) : String(v));

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold text-slate-900">Leaderboards</h1>
      <div className="flex flex-wrap items-center gap-4">
        <div className="flex gap-1 text-sm">
          {(['batting', 'pitching'] as const).map((s) => (
            <button key={s} type="button" onClick={() => set({ side: s, stat: s === 'pitching' ? 'era' : 'hr', min: s === 'pitching' ? '162' : '502' })}
              className={`rounded px-3 py-1 capitalize ${side === s ? 'bg-field text-white' : 'border bg-white'}`}>{s}</button>
          ))}
        </div>
        <Select label="Season" value={season} onChange={(v) => set({ season: String(v) })}
          options={seasons.data.map((s) => ({ value: s, label: String(s) }))} />
        <Select label="Stat" value={stat} onChange={(v) => set({ stat: v })} options={side === 'pitching' ? PITCHING : BATTING} />
        <Select label={side === 'pitching' ? 'Min IP (rate stats)' : 'Min PA (rate stats)'} value={qualifier}
          onChange={(v) => set({ min: String(v) })}
          options={(side === 'pitching' ? [0, 50, 100, 162] : [0, 100, 300, 502]).map((n) => ({ value: n, label: String(n) }))} />
      </div>
      {leaders.error && <ErrorState error={leaders.error} />}
      {leaders.loading || !leaders.data ? <Loading /> : (
        <Card title={`${season} ${leaders.data.label} leaders`}>
          <DataTable<LeaderRow> rows={leaders.data.rows} rowKey={(r) => r.playerId}
            columns={[
              { key: 'rank', header: '#', value: (r) => leaders.data!.rows.indexOf(r) + 1, align: 'right' },
              { key: 'name', header: 'Player', value: (r) => r.playerName,
                render: (r) => <Link className="text-field hover:underline" to={`/players/${r.playerId}`}>{r.playerName}</Link> },
              { key: 'team', header: 'Team', value: (r) => r.teams },
              { key: 'vol', header: side === 'pitching' ? 'IP' : 'PA', align: 'right',
                value: (r) => Number(side === 'pitching' ? r.inningsPitched : r.plateAppearances),
                // Pitching: GOLD.INNINGS_PITCHED is already baseball notation (6.1 = 19 outs), which also sorts correctly.
                render: (r) => (side === 'pitching' ? fixed(Number(r.inningsPitched), 1) : int(Number(r.plateAppearances))) },
              { key: 'value', header: leaders.data.label, value: (r) => r.value, render: (r) => format(r.value), align: 'right' },
            ]} />
        </Card>
      )}
    </div>
  );
}
