import { Link, useNavigate } from 'react-router-dom';
import { FranchiseTimeline } from '../charts/FranchiseTimeline';
import { RunDiffScatter } from '../charts/RunDiffScatter';
import { Card, ErrorState, Loading, Stat } from '../components/ui';
import { api } from '../lib/api';
import { useClub } from '../lib/club';
import { int, rate, record, signed } from '../lib/format';
import { useAsync } from '../lib/hooks';

export function OverviewPage() {
  const navigate = useNavigate();
  const { homeClub } = useClub();
  const home = homeClub?.franchiseId ?? null;
  const data = useAsync(async (signal) => {
    const seasons = await api.seasons(signal);
    const latest = seasons[0]!;
    const [standings, hr, franchise] = await Promise.all([
      api.standings(latest, signal),
      api.battingLeaders(latest, 'hr', 0, signal),
      home ? api.franchise(home, signal) : Promise.resolve(null),
    ]);
    return { latest, standings, hr, franchise };
  }, [home]);

  if (data.error) return <ErrorState error={data.error} />;
  if (!data.data) return <Loading />;
  const { latest, standings, franchise, hr } = data.data;
  const team = home ? standings.find((t) => t.franchiseId === home) : undefined;
  const champion = standings.find((t) => t.wonWorldSeries);
  const best = [...standings].sort((a, b) => b.winPct - a.winPct)[0];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900">{latest} season overview</h1>
        <p className="text-sm text-slate-600">
          Every number here is read from Snowflake GOLD tables published after reconciliation and data quality checks.
          {!home && ' Choose a club in the header to see the app from that club’s perspective.'}
        </p>
      </div>

      {team ? (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
          <Stat label={team.teamName} value={record(team.wins, team.losses)} hint={`${rate(team.winPct)} win pct`} />
          <Stat label="Run differential" value={signed(team.runDifferential)} hint={`${team.runsScored} scored, ${team.runsAllowed} allowed`} />
          <Stat label="Pythagorean wins" value={team.pythagWins} hint={`${signed(Math.round(team.wins - team.pythagWins))} vs. actual`} />
          <Stat label="Division finish" value={team.divisionRank ?? '—'} hint={`${team.leagueId} ${team.divisionId ?? ''}`} />
          <Stat label="Home attendance" value={int(team.attendance)} hint={team.parkName ?? ''} />
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Clubs" value={standings.length} />
          <Stat label="Best record" value={best ? record(best.wins, best.losses) : '—'} hint={best?.teamName} />
          <Stat label="World Series champion" value={champion?.teamName ?? '—'} />
          <Stat label="Home run leader" value={hr.rows[0]?.value ?? '—'} hint={hr.rows[0]?.playerName} />
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2" title={`Wins vs. run differential, ${latest}`}
          actions={<Link className="text-xs text-field underline" to={`/standings?season=${latest}`}>Standings</Link>}>
          <RunDiffScatter teams={standings} highlight={home ?? undefined}
            onSelect={(t) => navigate(`/teams/${t.teamId}/${t.season}`)} />
        </Card>
        <Card title={`Home run leaders, ${latest}`}
          actions={<Link className="text-xs text-field underline" to="/leaders">All leaders</Link>}>
          <ol className="space-y-1 text-sm">
            {hr.rows.slice(0, 10).map((r, i) => (
              <li key={r.playerId} className="flex justify-between">
                <span>
                  <span className="num mr-2 text-slate-400">{i + 1}.</span>
                  <Link className="hover:underline" to={`/players/${r.playerId}`}>{r.playerName}</Link>
                  <span className="ml-1 text-xs text-slate-500">{r.teams}</span>
                </span>
                <span className="num font-semibold">{r.value}</span>
              </li>
            ))}
          </ol>
        </Card>
      </div>

      {franchise && (
        <Card title={`${franchise.summary.franchiseName}: winning percentage by season`}
          actions={<Link className="text-xs text-field underline" to={`/franchises/${franchise.summary.franchiseId}`}>Franchise history</Link>}>
          <FranchiseTimeline seasons={franchise.seasons} onSelect={(s) => navigate(`/teams/${s.teamId}/${s.season}`)} />
        </Card>
      )}
    </div>
  );
}
