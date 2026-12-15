import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { SavedViewsBar } from '../components/SavedViewsBar';
import { DataTable, type Column } from '../components/DataTable';
import { Card, ErrorState, Loading, Select } from '../components/ui';
import { WatchStar } from '../components/WatchStar';
import { api, type LeaderRow } from '../lib/api';
import { csvFilename } from '../lib/csv';
import { fixed, int, rate } from '../lib/format';
import { useAsync } from '../lib/hooks';
import { BATTING_STAT_COLUMN, leagueRanks, PITCHING_STAT_COLUMN } from '../lib/leaders';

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
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

// Expanded views: every statistic the leaderboard query returns.
const BATTING_COLUMNS: Column<LeaderRow>[] = [
  { key: 'avg', header: 'AVG', title: 'Batting average', value: (r) => num(r.battingAvg), render: (r) => rate(num(r.battingAvg)), align: 'right' },
  { key: 'obp', header: 'OBP', title: 'On-base percentage', value: (r) => num(r.onBasePct), render: (r) => rate(num(r.onBasePct)), align: 'right' },
  { key: 'slg', header: 'SLG', title: 'Slugging percentage', value: (r) => num(r.sluggingPct), render: (r) => rate(num(r.sluggingPct)), align: 'right' },
  { key: 'ops', header: 'OPS', title: 'On-base plus slugging', value: (r) => num(r.ops), render: (r) => rate(num(r.ops)), align: 'right' },
  { key: 'h', header: 'H', title: 'Hits', value: (r) => num(r.hits), render: (r) => int(num(r.hits)), align: 'right' },
  { key: 'hr', header: 'HR', title: 'Home runs', value: (r) => num(r.homeRuns), render: (r) => int(num(r.homeRuns)), align: 'right' },
  { key: 'rbi', header: 'RBI', title: 'Runs batted in', value: (r) => num(r.rbi), render: (r) => int(num(r.rbi)), align: 'right' },
  { key: 'sb', header: 'SB', title: 'Stolen bases', value: (r) => num(r.stolenBases), render: (r) => int(num(r.stolenBases)), align: 'right' },
];
const PITCHING_COLUMNS: Column<LeaderRow>[] = [
  { key: 'w', header: 'W', title: 'Wins', value: (r) => num(r.wins), render: (r) => int(num(r.wins)), align: 'right' },
  { key: 'era', header: 'ERA', title: 'Earned run average', value: (r) => num(r.era), render: (r) => fixed(num(r.era)), align: 'right' },
  { key: 'whip', header: 'WHIP', title: 'Walks plus hits per inning', value: (r) => num(r.whip), render: (r) => fixed(num(r.whip)), align: 'right' },
  { key: 'k9', header: 'K/9', title: 'Strikeouts per nine innings', value: (r) => num(r.kPer9), render: (r) => fixed(num(r.kPer9), 1), align: 'right' },
  { key: 'so', header: 'SO', title: 'Strikeouts', value: (r) => num(r.strikeouts), render: (r) => int(num(r.strikeouts)), align: 'right' },
  { key: 'sv', header: 'SV', title: 'Saves', value: (r) => num(r.saves), render: (r) => int(num(r.saves)), align: 'right' },
];

export function LeadersPage() {
  const [params, setParams] = useSearchParams();
  const seasons = useAsync((s) => api.seasons(s), []);
  const season = Number(params.get('season')) || seasons.data?.[0];
  const side = params.get('side') === 'pitching' ? 'pitching' : 'batting';
  const stat = params.get('stat') ?? (side === 'pitching' ? 'era' : 'hr');
  const qualifier = Number(params.get('min') ?? (side === 'pitching' ? 162 : 502));
  const view = params.get('view') === 'compact' ? 'compact' : 'expanded';
  const set = (patch: Record<string, string>) =>
    setParams({ season: String(season), side, stat, min: String(qualifier), view, ...patch });

  // Players ticked for a side-by-side comparison: the last two picks, cleared when the board changes.
  const navigate = useNavigate();
  const [picked, setPicked] = useState<string[]>([]);
  useEffect(() => setPicked([]), [season, side, stat]);
  const pick = (playerId: string) =>
    setPicked((cur) => (cur.includes(playerId) ? cur.filter((x) => x !== playerId) : [...cur, playerId].slice(-2)));
  const compare = () => navigate(`/players/compare?a=${encodeURIComponent(picked[0]!)}&b=${encodeURIComponent(picked[1]!)}`
    + `&season=${season}&view=${side}`);

  const leaders = useAsync(
    (s) => !season ? Promise.resolve(undefined)
      : side === 'pitching' ? api.pitchingLeaders(season, stat, qualifier, s) : api.battingLeaders(season, stat, qualifier, s),
    [season, side, stat, qualifier],
  );

  if (seasons.error) return <ErrorState error={seasons.error} onRetry={seasons.reload} />;
  if (!seasons.data || !season) return <Loading />;
  const format = (v: number) => (side === 'batting' ? (RATE_STATS.has(stat) ? rate(v) : String(v))
    : stat === 'era' || stat === 'whip' ? fixed(v) : stat === 'k9' ? fixed(v, 1) : String(v));
  const rateStat = side === 'batting' ? RATE_STATS.has(stat) : ['era', 'whip', 'k9'].includes(stat);

  const columns = (data: NonNullable<typeof leaders.data>): Column<LeaderRow>[] => {
    const ranks = leagueRanks(data.rows);
    const ranked = (side === 'pitching' ? PITCHING_STAT_COLUMN : BATTING_STAT_COLUMN)[stat];
    const fixedColumns: Column<LeaderRow>[] = [
      // League rank by the chosen statistic: sorting the table does not change it.
      { key: 'rank', header: '#', csvHeader: 'League rank', title: `League rank by ${data.label}`, value: (r) => ranks.get(r.playerId), align: 'right', stickyLeft: '0', width: '2.5rem' },
      { key: 'id', header: 'Player ID', value: (r) => r.playerId, exportOnly: true },
      { key: 'name', header: 'Player', value: (r) => r.playerName, stickyLeft: '2.5rem',
        render: (r) => (
          <span className="inline-flex items-center gap-1 whitespace-nowrap">
            <input type="checkbox" aria-label={`Select ${r.playerName} to compare`} checked={picked.includes(r.playerId)}
              onChange={() => pick(r.playerId)} className="mr-0.5" />
            <WatchStar playerId={r.playerId} playerName={r.playerName} />
            <Link className="text-field hover:underline" to={`/players/${r.playerId}`}>{r.playerName}</Link>
          </span>
        ) },
      { key: 'team', header: 'Team', value: (r) => r.teams },
      { key: 'vol', header: side === 'pitching' ? 'IP' : 'PA', align: 'right',
        title: side === 'pitching' ? 'Innings pitched; .1 and .2 are outs' : 'Plate appearances',
        value: (r) => num(side === 'pitching' ? r.inningsPitched : r.plateAppearances),
        // Pitching: GOLD.INNINGS_PITCHED is already baseball notation (6.1 = 19 outs), which also sorts correctly.
        render: (r) => (side === 'pitching' ? fixed(num(r.inningsPitched), 1) : int(num(r.plateAppearances))) },
    ];
    if (view === 'compact') {
      return [...fixedColumns, { key: 'value', header: data.label, value: (r) => r.value, render: (r) => format(r.value),
        align: 'right', emphasis: true }];
    }
    return [...fixedColumns, ...(side === 'pitching' ? PITCHING_COLUMNS : BATTING_COLUMNS)
      .map((c) => (c.key === ranked ? { ...c, emphasis: true, header: `${c.header} ★`, csvHeader: c.header, title: `${c.title} (ranking statistic)` } : c))];
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <h1 className="text-2xl font-semibold text-slate-900">Leaderboards</h1>
        <SavedViewsBar page="leaders" current={{ season: String(season), side, stat, min: String(qualifier), view }} />
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <div className="flex gap-1 text-sm">
          {(['batting', 'pitching'] as const).map((s) => (
            <button key={s} type="button" onClick={() => set({ side: s, stat: s === 'pitching' ? 'era' : 'hr', min: s === 'pitching' ? '162' : '502' })}
              className={`rounded px-3 py-1 capitalize ${side === s ? 'bg-field text-white' : 'border bg-white'}`}>{s}</button>
          ))}
        </div>
        <Select label="Season" value={season} onChange={(v) => set({ season: String(v) })}
          options={seasons.data.map((s) => ({ value: s, label: String(s) }))} />
        <Select label="Rank by" value={stat} onChange={(v) => set({ stat: v })} options={side === 'pitching' ? PITCHING : BATTING} />
        <Select label={side === 'pitching' ? 'Min IP (rate stats)' : 'Min PA (rate stats)'} value={qualifier}
          onChange={(v) => set({ min: String(v) })}
          options={(side === 'pitching' ? [0, 50, 100, 162] : [0, 100, 300, 502]).map((n) => ({ value: n, label: String(n) }))} />
        <div className="flex gap-1 text-sm" role="group" aria-label="Columns">
          {(['compact', 'expanded'] as const).map((v) => (
            <button key={v} type="button" onClick={() => set({ view: v })} aria-pressed={view === v}
              className={`rounded px-3 py-1 capitalize ${view === v ? 'bg-field text-white' : 'border bg-white'}`}>{v}</button>
          ))}
        </div>
      </div>
      {leaders.error && <ErrorState error={leaders.error} onRetry={leaders.reload} />}
      {leaders.loading || !leaders.data ? <Loading /> : (
        <Card title={`${season} ${leaders.data.label} leaders`}
          actions={
            <button type="button" disabled={picked.length !== 2} onClick={compare}
              title={`Tick two players to compare their ${season} ${side} side by side`}
              className="rounded bg-field px-3 py-1 text-xs font-medium text-white disabled:opacity-40">
              Compare selected ({picked.length}/2)
            </button>
          }>
          <DataTable<LeaderRow> rows={leaders.data.rows} rowKey={(r) => r.playerId} dense={view === 'expanded'}
            columns={columns(leaders.data)}
            exportCsv={{
              filename: csvFilename(`${side}_leaders`, season, stat, `top${leaders.data.rows.length}`),
              note: `The file holds the top ${leaders.data.rows.length} shown, not every qualified player.`,
            }} />
          <p className="mt-3 text-xs text-slate-500">
            # is the league rank by {leaders.data.label}
            {rateStat ? `, among players with at least ${qualifier} ${side === 'pitching' ? 'innings' : 'plate appearances'}` : ''}.
            {' '}The top {leaders.data.rows.length} are shown.  Sorting a column reorders these players only; it does not
            rerank the league.  To rerank, choose another statistic under Rank by.
          </p>
        </Card>
      )}
    </div>
  );
}
