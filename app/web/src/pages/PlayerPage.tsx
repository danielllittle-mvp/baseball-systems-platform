import { useEffect, useMemo, useState } from 'react';
import { flushSync } from 'react-dom';
import { Link, useParams } from 'react-router-dom';
import { CareerChart, type SeriesPoint } from '../charts/CareerChart';
import { ScoutingGrades } from '../charts/ScoutingGrades';
import { DataTable } from '../components/DataTable';
import { PerformanceChanges } from '../components/PerformanceChanges';
import { PlayerBriefing } from '../components/PlayerBriefing';
import { PlayerIds } from '../components/PlayerLinks';
import { WatchStar } from '../components/WatchStar';
import { Badge, Card, ErrorState, Loading, Stat } from '../components/ui';
import { ApiError, api, type BattingSeason, type PitchingSeason } from '../lib/api';
import { date, fixed, height, innings, int, rate } from '../lib/format';
import { csvFilename } from '../lib/csv';
import { AGE_TITLE, ageLine, BATTING_DERIVED, PITCHING_DERIVED, seasonAge } from '../lib/derived';
import { useClub } from '../lib/club';
import { useAsync } from '../lib/hooks';

export function PlayerPage() {
  const { playerId = '' } = useParams();
  const state = useAsync(
    async (signal) => {
      const [detail, seasons] = await Promise.all([api.player(playerId, signal), api.playerSeasons(playerId, signal)]);
      return { detail, seasons };
    },
    [playerId],
  );
  const isPitcher = state.data?.detail.profile.primaryPosition === 'P';
  const [view, setView] = useState<'batting' | 'pitching' | null>(null);
  // The pitcher view first for pitchers, and whichever view has seasons when only one does
  // (there is no toggle then).
  const seasonsOf = state.data?.seasons;
  const preferPitching = seasonsOf ? (seasonsOf.batting.length === 0 || (isPitcher && seasonsOf.pitching.length > 0)) : isPitcher;
  const shown = view ?? (preferPitching ? 'pitching' : 'batting');

  // The printable summary is mounted only while printing, whether from the button or the
  // browser's own Print command, and the screen page is hidden on paper.
  const { config } = useClub();
  const [printedAt, setPrintedAt] = useState<Date | null>(null);
  useEffect(() => {
    const before = () => flushSync(() => setPrintedAt(new Date()));
    const after = () => setPrintedAt(null);
    window.addEventListener('beforeprint', before);
    window.addEventListener('afterprint', after);
    return () => {
      window.removeEventListener('beforeprint', before);
      window.removeEventListener('afterprint', after);
    };
  }, []);
  const printSummary = () => {
    flushSync(() => setPrintedAt(new Date()));
    window.print();
  };

  const battingPoints = useMemo<SeriesPoint[]>(
    () => (state.data?.seasons.batting ?? []).map((s) => ({ season: s.season, bar: s.homeRuns, line: s.ops, volume: s.plateAppearances })),
    [state.data],
  );
  const pitchingPoints = useMemo<SeriesPoint[]>(
    () => (state.data?.seasons.pitching ?? []).map((s) => ({ season: s.season, bar: s.strikeouts, line: s.era, volume: s.ipOuts === null ? null : s.ipOuts / 3 })),
    [state.data],
  );

  if (state.error instanceof ApiError && state.error.status === 404) return <PlayerNotFound playerId={playerId} />;
  if (state.error) return <ErrorState error={state.error} onRetry={state.reload} />;
  if (!state.data) return <Loading />;
  const { profile: p, career, scouting } = state.data.detail;
  const { batting, pitching } = state.data.seasons;

  return (
    <>
    {printedAt && (
      <div className="hidden print:block">
        <PlayerBriefing profile={p} career={career} batting={batting} pitching={pitching}
          release={config?.release ?? null} generatedAt={printedAt} />
      </div>
    )}
    <div className="space-y-6 print:hidden">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold text-slate-900">
            {p.playerName}
            <WatchStar playerId={p.playerId} playerName={p.playerName} className="text-xl" />
          </h1>
          <p className="text-sm text-slate-600">
            {p.primaryPosition ?? '—'}
            {ageLine(p.birthDate, p.lastSeason) && <> · <span title={AGE_TITLE}>{ageLine(p.birthDate, p.lastSeason)}</span></>}
            {' '}· Bats {p.bats ?? '?'} / Throws {p.throws ?? '?'} · {height(p.heightIn)}, {p.weightLb ?? '—'} lb ·
            Born {date(p.birthDate)}{p.birthCity ? `, ${p.birthCity}` : ''}{p.birthCountry ? `, ${p.birthCountry}` : ''}
          </p>
        </div>
        <div className="flex flex-col items-end gap-1 text-sm">
          <Link className="mb-1 rounded bg-field px-3 py-1.5 font-medium text-white hover:bg-field-light"
            to={`/players/compare?a=${encodeURIComponent(p.playerId)}`}>
            Compare Player
          </Link>
          <button type="button" onClick={printSummary}
            title="Print a summary, or choose Save as PDF in the print dialog.  Scouting information is not included."
            className="mb-1 rounded border border-field px-3 py-1 font-medium text-field hover:bg-slate-50">
            Print / save summary
          </button>
          {p.lastTeamId && p.lastSeason && (
            <Link className="text-field underline" to={`/teams/${p.lastTeamId}/${p.lastSeason}`}>
              {p.lastSeason} {p.lastTeamId} roster
            </Link>
          )}
          {p.primaryTeamId && p.primaryTeamId !== p.lastTeamId && (
            <span className="text-slate-600">Most games in {p.lastSeason}: {p.primaryTeamId}</span>
          )}
          {p.currentTeamId && (
            <span className="text-slate-600">Current roster: {p.currentTeamId} (as of {date(p.rosterAsOfDate)})</span>
          )}
        </div>
      </div>

      <PerformanceChanges batting={batting} pitching={pitching} preferPitching={isPitcher} />

      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Career">
          <div className="grid grid-cols-2 gap-2">
            {career.batting && (
              <>
                <Stat label="Seasons" value={`${career.batting.firstSeason}–${career.batting.lastSeason}`} />
                <Stat label="Home runs" value={int(career.batting.homeRuns)} />
                <Stat label="Hits" value={int(career.batting.hits)} />
                <Stat label="AVG / SLG" value={`${rate(career.batting.battingAvg)} / ${rate(career.batting.sluggingPct)}`} />
              </>
            )}
            {career.pitching && (career.pitching.ipOuts ?? 0) > 0 && (
              <>
                <Stat label="W–L" value={`${career.pitching.wins}–${career.pitching.losses}`} />
                <Stat label="ERA" value={fixed(career.pitching.era)} />
                <Stat label="Strikeouts" value={int(career.pitching.strikeouts)} />
                <Stat label="Innings" value={innings(career.pitching.ipOuts)} />
              </>
            )}
          </div>
        </Card>
        <Card title="Identifiers across providers"><PlayerIds p={p} /></Card>
        {/* The API includes scouting only for users with the scouting role; otherwise the card is not shown. */}
        {'scouting' in state.data.detail && (
        <Card title="Latest scouting report" actions={scouting?.isSynthetic && <Badge tone="amber">Synthetic data</Badge>}>
          {scouting ? (
            <div className="space-y-2">
              <div className="flex items-baseline justify-between text-sm">
                <span className="text-slate-600">{date(scouting.reportDate)} · {scouting.reportType} · {scouting.scoutId}</span>
                <span>FV <span className="num text-lg font-semibold">{scouting.futureValue}</span></span>
              </div>
              <ScoutingGrades report={scouting} />
              <p className="text-xs text-slate-500">{scouting.reportsOnFile} report(s) on file</p>
            </div>
          ) : <p className="text-sm text-slate-500">No reports on file.</p>}
        </Card>
        )}
      </div>

      <Card
        title="Season by season"
        actions={
          // A choice only when the player has both: no toggle for a view with no seasons.
          batting.length > 0 && pitching.length > 0 ? (
            <div className="flex gap-1 text-sm">
              {(['batting', 'pitching'] as const).map((v) => (
                <button key={v} type="button" onClick={() => setView(v)} aria-pressed={shown === v}
                  className={`rounded px-2 py-0.5 capitalize ${shown === v ? 'bg-field text-white' : 'border'}`}>
                  {v}
                </button>
              ))}
            </div>
          ) : undefined
        }
      >
        {shown === 'batting' ? (
          <div className="space-y-4">
            <CareerChart points={battingPoints} barLabel="Home runs" lineLabel="OPS" lineFormat={(v) => rate(v)} />
            <DataTable<BattingSeason> dense rows={batting} rowKey={(r) => String(r.season)}
              exportCsv={{ filename: csvFilename('player', p.playerId, 'batting') }}
              initialSort={{ key: 'season', dir: 'asc' }}
              columns={[
                { key: 'id', header: 'Player ID', value: () => p.playerId, exportOnly: true },
                { key: 'season', header: 'Year', value: (r) => r.season },
                { key: 'age', header: 'Age', title: AGE_TITLE, value: (r) => seasonAge(p.birthDate, r.season), align: 'right' },
                { key: 'teams', header: 'Team', value: (r) => r.teams },
                { key: 'pa', header: 'PA', value: (r) => r.plateAppearances, align: 'right' },
                { key: 'h', header: 'H', value: (r) => r.hits, align: 'right' },
                { key: 'hr', header: 'HR', value: (r) => r.homeRuns, align: 'right' },
                { key: 'rbi', header: 'RBI', value: (r) => r.rbi, align: 'right' },
                { key: 'sb', header: 'SB', value: (r) => r.stolenBases, align: 'right' },
                { key: 'bb', header: 'BB', value: (r) => r.walks, align: 'right' },
                { key: 'so', header: 'SO', value: (r) => r.strikeouts, align: 'right' },
                { key: 'avg', header: 'AVG', title: 'Batting average: H ÷ AB', value: (r) => r.battingAvg, render: (r) => rate(r.battingAvg), align: 'right' },
                { key: 'obp', header: 'OBP', title: 'On-base percentage: (H + BB + HBP) ÷ (AB + BB + HBP + SF)', value: (r) => r.onBasePct, render: (r) => rate(r.onBasePct), align: 'right' },
                { key: 'slg', header: 'SLG', title: 'Slugging percentage: total bases ÷ AB', value: (r) => r.sluggingPct, render: (r) => rate(r.sluggingPct), align: 'right' },
                { key: 'ops', header: 'OPS', title: 'On-base plus slugging: OBP + SLG', value: (r) => r.ops, render: (r) => rate(r.ops), align: 'right' },
                ...BATTING_DERIVED.map((d) => ({ key: d.key, header: d.label, title: d.title, value: d.value,
                  render: (r: BattingSeason) => d.format(d.value(r)), align: 'right' as const })),
              ]} />
          </div>
        ) : (
          <div className="space-y-4">
            <CareerChart points={pitchingPoints} barLabel="Strikeouts" lineLabel="ERA" lineFormat={(v) => fixed(v)} invertLine />
            <DataTable<PitchingSeason> dense rows={pitching} rowKey={(r) => String(r.season)}
              exportCsv={{ filename: csvFilename('player', p.playerId, 'pitching') }}
              initialSort={{ key: 'season', dir: 'asc' }}
              columns={[
                { key: 'id', header: 'Player ID', value: () => p.playerId, exportOnly: true },
                { key: 'season', header: 'Year', value: (r) => r.season },
                { key: 'age', header: 'Age', title: AGE_TITLE, value: (r) => seasonAge(p.birthDate, r.season), align: 'right' },
                { key: 'teams', header: 'Team', value: (r) => r.teams },
                { key: 'wl', header: 'W–L', csvHeader: 'W', csv: (r) => r.wins, value: (r) => r.wins, render: (r) => `${r.wins}–${r.losses}`, align: 'right' },
                { key: 'l', header: 'L', value: (r) => r.losses, exportOnly: true },
                { key: 'g', header: 'G', value: (r) => r.games, align: 'right' },
                { key: 'gs', header: 'GS', value: (r) => r.gamesStarted, align: 'right' },
                { key: 'sv', header: 'SV', value: (r) => r.saves, align: 'right' },
                { key: 'ip', header: 'IP', title: 'Innings pitched; .1 and .2 are outs', value: (r) => r.ipOuts, render: (r) => innings(r.ipOuts), align: 'right' },
                { key: 'outs', header: 'Outs', value: (r) => r.ipOuts, exportOnly: true },
                { key: 'so', header: 'SO', value: (r) => r.strikeouts, align: 'right' },
                { key: 'bb', header: 'BB', value: (r) => r.walks, align: 'right' },
                { key: 'era', header: 'ERA', title: 'Earned run average: 27 × ER ÷ outs recorded', value: (r) => r.era, render: (r) => fixed(r.era), align: 'right' },
                { key: 'whip', header: 'WHIP', title: 'Walks plus hits per inning: 3 × (BB + H) ÷ outs recorded', value: (r) => r.whip, render: (r) => fixed(r.whip), align: 'right' },
                { key: 'k9', header: 'K/9', title: 'Strikeouts per nine innings: 27 × SO ÷ outs recorded', value: (r) => r.kPer9, render: (r) => fixed(r.kPer9, 1), align: 'right' },
                ...PITCHING_DERIVED.map((d) => ({ key: d.key, header: d.label, title: d.title, value: d.value,
                  render: (r: PitchingSeason) => d.format(d.value(r)), align: 'right' as const })),
              ]} />
          </div>
        )}
      </Card>
    </div>
    </>
  );
}

/** An id that is not in the published data (an old link, or a mistyped address): offer a search. */
function PlayerNotFound({ playerId }: { playerId: string }) {
  const link = 'rounded border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:border-field hover:text-field';
  return (
    <div className="mx-auto max-w-xl space-y-4 py-10 text-center">
      <h1 className="text-2xl font-semibold text-slate-900">Player not found</h1>
      <p className="text-sm text-slate-600">
        No player with the id <code className="rounded bg-slate-100 px-1">{playerId}</code> is in the published data.
        The link may be out of date, or the id mistyped.
      </p>
      <div className="flex justify-center gap-3">
        <Link to={`/players?q=${encodeURIComponent(playerId)}`} className={link}>Search players for &ldquo;{playerId}&rdquo;</Link>
        <Link to="/" className={link}>Go to the overview</Link>
      </div>
    </div>
  );
}
