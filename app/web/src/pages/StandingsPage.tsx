import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { RunDiffScatter } from '../charts/RunDiffScatter';
import { DataTable } from '../components/DataTable';
import { Card, ErrorState, Loading, Select } from '../components/ui';
import { api, type TeamSeason } from '../lib/api';
import { useClub } from '../lib/club';
import { pythag, rate, signed } from '../lib/format';
import { useAsync } from '../lib/hooks';

const DIVISIONS: Record<string, string> = { E: 'East', C: 'Central', W: 'West' };

export function StandingsPage() {
  const navigate = useNavigate();
  const home = useClub().homeClub?.franchiseId;
  const [params, setParams] = useSearchParams();
  const seasons = useAsync((s) => api.seasons(s), []);
  const season = Number(params.get('season')) || seasons.data?.[0];
  const standings = useAsync(
    (s) => (season ? api.standings(season, s) : Promise.resolve([] as TeamSeason[])),
    [season],
  );

  if (seasons.error) return <ErrorState error={seasons.error} onRetry={seasons.reload} />;
  if (!season || !seasons.data) return <Loading />;

  const groups = new Map<string, TeamSeason[]>();
  for (const t of standings.data ?? []) {
    const key = `${t.leagueId} ${t.divisionId ? DIVISIONS[t.divisionId] ?? t.divisionId : ''}`.trim();
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold text-slate-900">{season} standings</h1>
        <Select label="Season" value={season} onChange={(v) => setParams({ season: String(v) })}
          options={seasons.data.map((s) => ({ value: s, label: String(s) }))} />
      </div>
      {standings.error && <ErrorState error={standings.error} onRetry={standings.reload} />}
      {standings.loading ? <Loading /> : (
        <>
          <Card title="Wins vs. run differential (dashed line: least-squares fit)">
            <RunDiffScatter teams={standings.data ?? []} highlight={home}
              onSelect={(t) => navigate(`/teams/${t.teamId}/${t.season}`)} />
          </Card>
          <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-3">
            {[...groups.entries()].map(([name, teams]) => (
              <Card key={name} title={name}>
                <DataTable<TeamSeason> dense rows={teams} rowKey={(t) => t.teamId}
                  highlight={(t) => t.franchiseId === home}
                  initialSort={{ key: 'pct', dir: 'desc' }}
                  columns={[
                    { key: 'team', header: 'Team', value: (t) => t.teamName,
                      render: (t) => <Link className="text-field hover:underline" to={`/teams/${t.teamId}/${t.season}`}>{t.teamName}</Link> },
                    { key: 'w', header: 'W', value: (t) => t.wins, align: 'right' },
                    { key: 'l', header: 'L', value: (t) => t.losses, align: 'right' },
                    { key: 'pct', header: 'Pct', value: (t) => t.winPct, render: (t) => rate(t.winPct), align: 'right' },
                    { key: 'rd', header: 'RD', value: (t) => t.runDifferential, render: (t) => signed(t.runDifferential), align: 'right',
                      title: 'Run differential' },
                    { key: 'py', header: 'pyW', value: (t) => t.pythagWins, render: (t) => pythag(t.pythagWins), align: 'right', title: 'Pythagorean wins' },
                  ]} />
              </Card>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
