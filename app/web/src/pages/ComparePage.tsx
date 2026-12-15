import { useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ExportCsvButton } from '../components/ExportCsvButton';
import { PlayerPicker } from '../components/PlayerPicker';
import { Card, ErrorState, Loading, Select } from '../components/ui';
import { api } from '../lib/api';
import { csvFilename } from '../lib/csv';
import {
  BATTING_LINES, PITCHING_LINES, commonSeasons, comparisonCsv, defaultView, favorable, seasonAge,
  type ComparedPlayer, type StatLine, type View,
} from '../lib/compare';
import { useAsync } from '../lib/hooks';

type Side = 'a' | 'b';

async function loadPlayers(a: string, b: string, signal: AbortSignal) {
  const [profiles, seasonsA, seasonsB] = await Promise.all([
    api.comparisonProfiles(a, b, signal), api.playerSeasons(a, signal), api.playerSeasons(b, signal),
  ]);
  return {
    key: `${a}|${b}`,
    a: profiles.a && { profile: profiles.a, ...seasonsA },
    b: profiles.b && { profile: profiles.b, ...seasonsB },
  };
}

/** Two players side by side for one season (BSP-101).  The selection lives in the URL, so a comparison can be shared. */
export function ComparePage() {
  const [params, setParams] = useSearchParams();
  const ids = { a: params.get('a'), b: params.get('b') };
  const [replacing, setReplacing] = useState<Side | null>(null);

  const update = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v === null) next.delete(k);
      else next.set(k, v);
    }
    setParams(next);
  };
  const select = (side: Side) => (playerId: string) => {
    setReplacing(null);
    update({ [side]: playerId, view: null }); // the season is kept when the new pair shares it
  };

  const same = ids.a !== null && ids.a === ids.b;
  const ready = ids.a && ids.b && !same;
  // One player chosen: look up only that name, so the page can say who is being compared.
  const only = !ready ? ids.a ?? ids.b : null;
  const pair = useAsync((signal) => (ready ? loadPlayers(ids.a!, ids.b!, signal) : Promise.resolve(undefined)), [ids.a, ids.b]);
  const single = useAsync(
    (signal) => (only ? api.comparisonProfiles(only, only, signal).then((r) => ({ id: only, profile: r.a })) : Promise.resolve(undefined)),
    [only],
  );
  // While a replacement loads, the previous pair's numbers must not appear under the new selection.
  const data = ready && pair.data?.key === `${ids.a}|${ids.b}` ? pair.data : undefined;
  const error = ready ? pair.error : only ? single.error : undefined;

  const slot = (side: Side) => {
    const id = same && side === 'b' ? null : ids[side];
    const other = side === 'a' ? (same ? null : ids.b) : ids.a;
    const label = side === 'a' ? 'First player' : 'Second player';
    if (!id || replacing === side) {
      return <PlayerPicker label={label} excludeId={other} onSelect={select(side)}
        onCancel={id ? () => setReplacing(null) : undefined} />;
    }
    const loadedPair = data !== undefined;
    const loadedSingle = single.data?.id === id;
    const profile = loadedPair ? data[side]?.profile : loadedSingle ? single.data?.profile : undefined;
    const missing = (loadedPair || loadedSingle) && !profile;
    return (
      <div className="flex items-center justify-between gap-3">
        {profile ? <Link className="text-lg font-semibold text-field hover:underline" to={`/players/${profile.id}`}>{profile.name}</Link>
          : <span className="text-slate-600">{missing ? `No player with id ${id}` : id}</span>}
        <button type="button" className="rounded border px-3 py-1 text-sm hover:bg-slate-50" onClick={() => setReplacing(side)}
          aria-label={`Replace ${profile?.name ?? id}`}>Replace</button>
      </div>
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold text-slate-900">Compare players</h1>
        {ready && (
          <button type="button" className="rounded border bg-white px-3 py-1.5 text-sm hover:bg-slate-50"
            onClick={() => { setReplacing(null); update({ a: ids.b, b: ids.a }); }}>Swap sides</button>
        )}
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <Card title="Player A">{slot('a')}</Card>
        <Card title="Player B">{slot('b')}</Card>
      </div>
      {error && <ErrorState error={error} onRetry={ready ? pair.reload : single.reload} />}
      {ready && !data && !error && <Loading />}
      {data?.a && data.b && (
        <Comparison a={data.a} b={data.b} view={params.get('view')} season={Number(params.get('season')) || null}
          onView={(v) => update({ view: v })} onSeason={(s) => update({ season: String(s) })} />
      )}
    </div>
  );
}

function Comparison({ a, b, view: requestedView, season: requestedSeason, onView, onSeason }: {
  a: ComparedPlayer; b: ComparedPlayer; view: string | null; season: number | null;
  onView: (v: View) => void; onSeason: (s: number) => void;
}) {
  const seasonsFor = { batting: commonSeasons(a, b, 'batting'), pitching: commonSeasons(a, b, 'pitching') };
  const view: View = requestedView === 'batting' || requestedView === 'pitching' ? requestedView : defaultView(a, b);
  const other: View = view === 'batting' ? 'pitching' : 'batting';
  const seasons = seasonsFor[view];
  const season = requestedSeason && seasons.includes(requestedSeason) ? requestedSeason : seasons[0];

  return (
    <Card
      title={season ? `${season} ${view}` : 'Comparison'}
      actions={
        <div className="flex flex-wrap items-center justify-end gap-3">
          {season && <Select label="Season" value={season} options={seasons.map((s) => ({ value: s, label: String(s) }))} onChange={onSeason} />}
          <div className="flex gap-1 text-sm">
            {(['batting', 'pitching'] as const).map((v) => (
              <button key={v} type="button" aria-pressed={view === v} disabled={seasonsFor[v].length === 0} onClick={() => onView(v)}
                className={`rounded px-2 py-0.5 capitalize disabled:opacity-40 ${view === v ? 'bg-field text-white' : 'border'}`}>{v}</button>
            ))}
          </div>
        </div>
      }
    >
      {!season ? (
        <p className="py-6 text-center text-sm text-slate-600">
          {a.profile.name} and {b.profile.name} have no {view} season in common.{' '}
          {seasonsFor[other].length > 0 ? `Switch to ${other}, or replace a player.` : 'Replace a player to continue.'}
        </p>
      ) : (
        <div className="space-y-3">
          {requestedSeason !== null && requestedSeason !== season && (
            <p role="status" className="rounded bg-amber-50 px-3 py-2 text-sm text-amber-900">
              {requestedSeason} is not a {view} season for both players.  Showing {season}, their most recent in common.
            </p>
          )}
          <ExportCsvButton filename={csvFilename('player_comparison', season, view)}
            table={() => comparisonCsv(a, b, season, view)} />
          {view === 'batting'
            ? <StatTable a={a} b={b} season={season} view={view} lines={BATTING_LINES} rows={(p) => p.batting} />
            : <StatTable a={a} b={b} season={season} view={view} lines={PITCHING_LINES} rows={(p) => p.pitching} />}
          <p className="text-xs text-slate-500">
            ✓ marks the favorable value.  Playing time and role are not marked, and totals such as
            {view === 'batting' ? ' home runs and stolen bases' : ' strikeouts'} depend on playing time.  — means the
            value was not recorded or cannot be calculated.  Age is as of June 30.  Position is the player's primary
            position, not necessarily his position that season.
          </p>
        </div>
      )}
    </Card>
  );
}

function StatTable<S extends { season: number; teams: string }>({ a, b, season, view, lines, rows }: {
  a: ComparedPlayer; b: ComparedPlayer; season: number; view: View; lines: StatLine<S>[]; rows: (p: ComparedPlayer) => S[];
}) {
  const sa = rows(a).find((s) => s.season === season);
  const sb = rows(b).find((s) => s.season === season);
  if (!sa || !sb) return null; // the season always comes from commonSeasons
  const context: [string, ReactNode, ReactNode][] = [
    ['Team', sa.teams, sb.teams],
    ['Age', seasonAge(a.profile.birthDate, season), seasonAge(b.profile.birthDate, season)],
    ['Position', a.profile.primaryPosition, b.profile.primaryPosition],
    view === 'batting' ? ['Bats', a.profile.bats, b.profile.bats] : ['Throws', a.profile.throws, b.profile.throws],
  ];
  const show = (line: StatLine<S>, s: S) => {
    const v = line.value(s);
    return v === null ? '—' : line.format(v, s);
  };
  return (
    <div className="overflow-x-auto">
      <table className="w-full table-fixed text-sm">
        <thead>
          <tr className="border-b border-slate-200 text-slate-800">
            <th scope="col" className="w-1/4 px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-slate-500">{season} season</th>
            <th scope="col" className="px-3 py-2 text-right font-semibold">{a.profile.name}</th>
            <th scope="col" className="px-3 py-2 text-right font-semibold">{b.profile.name}</th>
          </tr>
        </thead>
        <tbody>
          {context.map(([label, va, vb]) => (
            <tr key={label} className="border-b border-slate-100">
              <th scope="row" className="px-3 py-2 text-left font-normal text-slate-600">{label}</th>
              <td className="num px-3 py-2 text-right">{va ?? '—'}</td>
              <td className="num px-3 py-2 text-right">{vb ?? '—'}</td>
            </tr>
          ))}
          {lines.map((line) => {
            const best = favorable(line, sa, sb);
            return (
              <tr key={line.key} className="border-b border-slate-100">
                <th scope="row" title={line.title} className="px-3 py-2 text-left font-normal text-slate-600">{line.label}</th>
                <StatCell text={show(line, sa)} best={best === 'a'} />
                <StatCell text={show(line, sb)} best={best === 'b'} />
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** The favorable value carries a mark and a label as well as a color. */
function StatCell({ text, best }: { text: string; best: boolean }) {
  return (
    <td className={`num px-3 py-2 text-right ${best ? 'bg-emerald-50 font-semibold text-emerald-900' : ''}`}>
      {best && <span role="img" aria-label="Favorable" className="mr-2">✓</span>}
      {text}
    </td>
  );
}
