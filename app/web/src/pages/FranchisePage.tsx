import { Link, useNavigate, useParams } from 'react-router-dom';
import { FranchiseTimeline } from '../charts/FranchiseTimeline';
import { DataTable } from '../components/DataTable';
import { Card, ErrorState, Loading, Stat } from '../components/ui';
import { api, type TeamSeason } from '../lib/api';
import { int, rate, signed } from '../lib/format';
import { useAsync } from '../lib/hooks';
import { csvFilename } from '../lib/csv';

export function FranchisePage() {
  const { franchiseId = '' } = useParams();
  const navigate = useNavigate();
  const state = useAsync((s) => api.franchise(franchiseId, s), [franchiseId]);
  if (state.error) return <ErrorState error={state.error} onRetry={state.reload} />;
  if (!state.data) return <Loading />;
  const { summary, seasons } = state.data;
  const best = [...seasons].sort((a, b) => b.winPct - a.winPct)[0];
  const ids = [...new Set(seasons.map((s) => s.teamId))];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900">{summary.franchiseName}</h1>
        <p className="text-sm text-slate-600">
          Franchise {summary.franchiseId} · team ids over time: {ids.join(', ')} · MLB team id {summary.mlbTeamId ?? '—'}
        </p>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Seasons" value={`${summary.firstSeason}–${summary.lastSeason}`} hint={`${seasons.length} seasons`} />
        <Stat label="World Series titles" value={summary.worldSeriesTitles} />
        <Stat label="Pennants" value={summary.pennants} />
        {best && <Stat label="Best season" value={best.season} hint={`${best.wins}–${best.losses} (${rate(best.winPct)})`} />}
      </div>
      <Card title="Winning percentage by season (click a season for its roster)">
        <FranchiseTimeline seasons={seasons} onSelect={(s) => navigate(`/teams/${s.teamId}/${s.season}`)} />
      </Card>
      <Card title="Season log">
        <DataTable<TeamSeason> dense rows={seasons} rowKey={(s) => `${s.season}-${s.teamId}`}
          exportCsv={{ filename: csvFilename('franchise', summary.franchiseId, 'seasons') }}
          initialSort={{ key: 'season', dir: 'desc' }}
          columns={[
            { key: 'season', header: 'Year', value: (s) => s.season,
              render: (s) => <Link className="text-field hover:underline" to={`/teams/${s.teamId}/${s.season}`}>{s.season}</Link> },
            { key: 'teamId', header: 'Team ID', value: (s) => s.teamId, exportOnly: true },
            { key: 'team', header: 'Team', value: (s) => s.teamName },
            { key: 'w', header: 'W', value: (s) => s.wins, align: 'right' },
            { key: 'l', header: 'L', value: (s) => s.losses, align: 'right' },
            { key: 'pct', header: 'Pct', value: (s) => s.winPct, render: (s) => rate(s.winPct), align: 'right' },
            { key: 'rd', header: 'RD', value: (s) => s.runDifferential, render: (s) => signed(s.runDifferential), align: 'right' },
            { key: 'rank', header: 'Finish', value: (s) => s.divisionRank, align: 'right' },
            { key: 'post', header: 'Postseason', value: (s) =>
              s.wonWorldSeries ? 'World Series' : s.wonPennant ? 'Pennant' : s.wonDivision ? 'Division' : s.wonWildCard ? 'Wild card' : '' },
            { key: 'att', header: 'Attendance', value: (s) => s.attendance, render: (s) => int(s.attendance), align: 'right' },
          ]} />
      </Card>
    </div>
  );
}
