import type { ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { FranchiseTimeline } from '../charts/FranchiseTimeline';
import { RunDiffScatter } from '../charts/RunDiffScatter';
import { Card, ErrorState, Loading, Stat } from '../components/ui';
import { api } from '../lib/api';
import { useClub } from '../lib/club';
import { int, pythag, rate, record, signed } from '../lib/format';
import { useAsync, type AsyncResult } from '../lib/hooks';

export function OverviewPage() {
  const navigate = useNavigate();
  const { homeClub } = useClub();
  const home = homeClub?.franchiseId ?? null;
  // Each section loads on its own, so one failure is shown in its section and never blanks the
  // page.  Only the season list, which every section needs, holds up the whole page.
  const seasons = useAsync((signal) => api.seasons(signal), []);
  const latest = seasons.data?.[0];
  const standingsState = useAsync((signal) => (latest ? api.standings(latest, signal) : Promise.resolve(null)), [latest]);
  const hrState = useAsync((signal) => (latest ? api.battingLeaders(latest, 'hr', 0, signal) : Promise.resolve(null)), [latest]);
  const franchiseState = useAsync((signal) => (home ? api.franchise(home, signal) : Promise.resolve(null)), [home]);

  if (seasons.error) return <ErrorState error={seasons.error} onRetry={seasons.reload} />;
  if (!seasons.data) return <Loading />;
  if (latest === undefined) return <p className="text-sm text-slate-600">No published seasons yet.</p>;
  const standings = standingsState.data ?? null;
  const hr = hrState.data ?? null;
  const franchise = franchiseState.data ?? null;
  const team = home && standings ? standings.find((t) => t.franchiseId === home) : undefined;
  const champion = standings?.find((t) => t.wonWorldSeries);
  const best = standings ? [...standings].sort((a, b) => b.winPct - a.winPct)[0] : undefined;
  const section = <T,>(state: AsyncResult<T>, view: (data: T) => ReactNode) =>
    state.error ? <ErrorState error={state.error} onRetry={state.reload} /> : state.data === undefined ? <Loading /> : view(state.data);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900">{latest} season overview</h1>
        <p className="text-sm text-slate-600">
          Every number here is read from Snowflake GOLD tables published after reconciliation and data quality checks.
          {!home && ' Choose a club in the header to see the app from that club’s perspective.'}
        </p>
      </div>

      {standingsState.error ? <ErrorState error={standingsState.error} onRetry={standingsState.reload} /> : !standings ? <Loading /> : team ? (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
          <Stat label={team.teamName} value={record(team.wins, team.losses)} hint={`${rate(team.winPct)} win pct`} />
          <Stat label="Run differential" value={signed(team.runDifferential)} hint={`${team.runsScored} scored, ${team.runsAllowed} allowed`} />
          <Stat label="Pythagorean wins" value={pythag(team.pythagWins)} hint={`${signed(Math.round(team.wins - team.pythagWins))} vs. actual`} />
          <Stat label="Division finish" value={team.divisionRank ?? '—'} hint={`${team.leagueId} ${team.divisionId ?? ''}`} />
          <Stat label="Home attendance" value={int(team.attendance)} hint={team.parkName ?? ''} />
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Clubs" value={standings.length} />
          <Stat label="Best record" value={best ? record(best.wins, best.losses) : '—'} hint={best?.teamName} />
          <Stat label="World Series champion" value={champion?.teamName ?? '—'} />
          <Stat label="Home run leader" value={hr?.rows[0]?.value ?? '—'} hint={hr?.rows[0]?.playerName ?? (hrState.error ? 'Not available' : undefined)} />
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2" title={`Wins vs. run differential, ${latest}`}
          actions={<Link className="text-xs text-field underline" to={`/standings?season=${latest}`}>Standings</Link>}>
          {section(standingsState, (rows) => rows && (
            <RunDiffScatter teams={rows} highlight={home ?? undefined}
              onSelect={(t) => navigate(`/teams/${t.teamId}/${t.season}`)} />
          ))}
        </Card>
        <Card title={`Home run leaders, ${latest}`}
          actions={<Link className="text-xs text-field underline" to="/leaders">All leaders</Link>}>
          {section(hrState, (leaders) => leaders && (
            <ol className="space-y-1 text-sm">
              {leaders.rows.slice(0, 10).map((r, i) => (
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
          ))}
        </Card>
      </div>

      {home && franchiseState.error && <ErrorState error={franchiseState.error} onRetry={franchiseState.reload} />}
      {franchise && (
        <Card title={`${franchise.summary.franchiseName}: winning percentage by season`}
          actions={<Link className="text-xs text-field underline" to={`/franchises/${franchise.summary.franchiseId}`}>Franchise history</Link>}>
          <FranchiseTimeline seasons={franchise.seasons} onSelect={(s) => navigate(`/teams/${s.teamId}/${s.season}`)} />
        </Card>
      )}
    </div>
  );
}
