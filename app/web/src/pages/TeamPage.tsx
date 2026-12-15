import { Link, useNavigate, useParams } from 'react-router-dom';
import { DataTable, type Column } from '../components/DataTable';
import { Badge, Card, ErrorState, Loading, Select, Stat } from '../components/ui';
import { api, type RosterPlayer } from '../lib/api';
import { fixed, innings, int, pythag, rate, record, signed } from '../lib/format';
import { useAsync } from '../lib/hooks';
import { csvFilename } from '../lib/csv';

export function TeamPage() {
  const { teamId = '', season = '' } = useParams();
  const navigate = useNavigate();
  const year = Number(season);
  const roster = useAsync((s) => api.roster(teamId, year, s), [teamId, year]);
  const history = useAsync(
    (s) => (roster.data ? api.franchise(roster.data.team.franchiseId, s) : Promise.resolve(undefined)),
    [roster.data?.team.franchiseId],
  );

  if (roster.error) return <ErrorState error={roster.error} onRetry={roster.reload} />;
  if (!roster.data) return <Loading />;
  const { team, players, hrLeaders } = roster.data;
  // Tables follow participation, not position (SR-001): a two-way player, or a position player
  // who pitched, appears in both.  A player who pitched is in the batting table only if he
  // batted (at least one at-bat): relievers are often credited with a game batted without ever
  // coming to the plate.  A player who did not pitch is always in the batting table, so
  // pinch-runners and defensive replacements without an at-bat are kept.
  const hitters = players.filter((p) => (p.atBats ?? 0) > 0 || (p.pitchingGames ?? 0) === 0);
  const pitchers = players.filter((p) => (p.pitchingGames ?? 0) > 0);
  // Future value appears only when the API included it (users with the scouting role).
  const showFv = players.some((p) => 'futureValue' in p);
  const fvColumn: Column<RosterPlayer>[] = showFv
    // Scouting is restricted: it is shown to permitted users but never exported (BSP-106).
    ? [{ key: 'fv', header: 'FV*', value: (p) => p.futureValue ?? null, align: 'right', title: 'Future value, synthetic scouting data', csv: false }]
    : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">{team.season} {team.teamName}</h1>
          <p className="text-sm text-slate-600">
            {team.parkName} · <Link className="text-field underline" to={`/franchises/${team.franchiseId}`}>Franchise history</Link>
          </p>
        </div>
        {history.data && (
          <Select label="Season" value={year}
            onChange={(v) => {
              const s = history.data!.seasons.find((x) => x.season === v);
              if (s) navigate(`/teams/${s.teamId}/${s.season}`);
            }}
            options={[...history.data.seasons].reverse().map((s) => ({ value: s.season, label: `${s.season} (${s.teamId})` }))} />
        )}
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="Record" value={record(team.wins, team.losses)} hint={rate(team.winPct)} />
        <Stat label="Run differential" value={signed(team.runDifferential)} />
        <Stat label="Pythagorean wins" value={pythag(team.pythagWins)} />
        <Stat label="Attendance" value={int(team.attendance)} />
        <Stat label="Postseason" value={team.wonWorldSeries ? 'Won WS' : team.wonPennant ? 'Pennant'
          : team.wonDivision ? 'Division' : team.wonWildCard ? 'Wild card' : '—'} />
      </div>

      {hrLeaders.length > 0 && (
        <div className="flex flex-wrap gap-2 text-sm">
          <span className="text-slate-500">Team HR leaders:</span>
          {hrLeaders.map((l) => (
            <Badge key={l.playerId} tone={l.hrRank === 1 ? 'gold' : 'slate'}>
              <Link to={`/players/${l.playerId}`}>{l.playerName} {l.homeRuns}</Link>
            </Badge>
          ))}
        </div>
      )}

      <Card title={`Batting (${hitters.length})`}>
        <DataTable<RosterPlayer> dense rows={hitters} rowKey={(p) => p.playerId}
          exportCsv={{ filename: csvFilename('team', team.teamId, team.season, 'batting') }} initialSort={{ key: 'g', dir: 'desc' }}
          columns={[
            { key: 'id', header: 'Player ID', value: (p) => p.playerId, exportOnly: true },
            { key: 'name', header: 'Player', value: (p) => p.playerName,
              render: (p) => <Link className="text-field hover:underline" to={`/players/${p.playerId}`}>{p.playerName}</Link> },
            { key: 'pos', header: 'Pos', value: (p) => p.primaryPosition },
            { key: 'bt', header: 'B/T', value: (p) => `${p.bats ?? '?'}/${p.throws ?? '?'}` },
            { key: 'g', header: 'G', title: 'Games batted', value: (p) => p.battingGames, align: 'right' },
            { key: 'ab', header: 'AB', value: (p) => p.atBats, align: 'right' },
            { key: 'h', header: 'H', value: (p) => p.hits, align: 'right' },
            { key: 'hr', header: 'HR', value: (p) => p.homeRuns, align: 'right' },
            { key: 'rbi', header: 'RBI', value: (p) => p.rbi, align: 'right' },
            { key: 'avg', header: 'AVG', value: (p) => p.battingAvg, render: (p) => rate(p.battingAvg), align: 'right' },
            ...fvColumn,
          ]} />
      </Card>

      <Card title={`Pitching (${pitchers.length})`}>
        <DataTable<RosterPlayer> dense rows={pitchers} rowKey={(p) => p.playerId}
          exportCsv={{ filename: csvFilename('team', team.teamId, team.season, 'pitching') }} initialSort={{ key: 'ip', dir: 'desc' }}
          columns={[
            { key: 'id', header: 'Player ID', value: (p) => p.playerId, exportOnly: true },
            { key: 'name', header: 'Player', value: (p) => p.playerName,
              render: (p) => <Link className="text-field hover:underline" to={`/players/${p.playerId}`}>{p.playerName}</Link> },
            { key: 't', header: 'T', value: (p) => p.throws },
            { key: 'g', header: 'G', title: 'Games pitched', value: (p) => p.pitchingGames, align: 'right' },
            { key: 'gs', header: 'GS', title: 'Games started as pitcher', value: (p) => p.pitchingGamesStarted, align: 'right' },
            { key: 'ip', header: 'IP', value: (p) => p.ipOuts, render: (p) => innings(p.ipOuts), align: 'right' },
            { key: 'outs', header: 'Outs', value: (p) => p.ipOuts, exportOnly: true },
            { key: 'era', header: 'ERA', value: (p) => p.era, render: (p) => fixed(p.era), align: 'right' },
            { key: 'so', header: 'SO', value: (p) => p.pitchingStrikeouts, align: 'right' },
            { key: 'sv', header: 'SV', value: (p) => p.saves, align: 'right' },
            ...fvColumn,
          ]} />
        {showFv && <p className="mt-2 text-xs text-slate-500">* FV comes from synthetic demonstration scouting reports.</p>}
      </Card>
    </div>
  );
}
