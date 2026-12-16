import type { BattingSeason, PitchingSeason, PlayerDetail, PlayerProfile } from '../lib/api';
import { compareBatting, comparePitching, type SeasonComparison } from '../lib/changes';
import { AGE_TITLE, ageLine } from '../lib/derived';
import { date, fixed, height, innings, int, rate } from '../lib/format';
import { PlayerIds } from './PlayerLinks';

export const DATA_SOURCE = 'Lahman Baseball Database and Chadwick Bureau register (public)';

/** "2026-12-15 14:03" in the reader's time zone: unambiguous on paper. */
export function stamp(d: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

const lastTwo = <T extends { season: number }>(rows: T[], played: (r: T) => boolean) =>
  [...rows].filter(played).sort((a, b) => b.season - a.season).slice(0, 2);

/**
 * A one- or two-page printable player summary for meetings and offline review.  It takes the
 * profile, career totals and season lines only: scouting information is never passed to it,
 * so it cannot appear on paper whatever the reader's roles.
 */
export function PlayerBriefing({ profile: p, career, batting, pitching, release, generatedAt }: {
  profile: PlayerProfile;
  career: PlayerDetail['career'];
  batting: BattingSeason[];
  pitching: PitchingSeason[];
  release: string | null;
  generatedAt: Date;
}) {
  const bat = lastTwo(batting, (s) => (s.plateAppearances ?? 0) > 0);
  const pit = lastTwo(pitching, (s) => (s.ipOuts ?? 0) > 0);
  const pitcherFirst = p.primaryPosition === 'P';
  const reporting = Math.max(bat[0]?.season ?? 0, pit[0]?.season ?? 0) || p.lastSeason;
  const sections = [
    bat.length > 0 && <BattingLines key="b" rows={bat} change={compareBatting(batting)} />,
    pit.length > 0 && <PitchingLines key="p" rows={pit} change={comparePitching(pitching)} />,
  ];

  return (
    <article aria-label={`Player summary: ${p.playerName}`} className="space-y-4 text-[11pt] text-black">
      <header className="border-b-2 border-black pb-2">
        <h1 className="text-xl font-bold">Player summary: {p.playerName}</h1>
        <p className="text-sm">
          Generated {stamp(generatedAt)} · Reporting season {reporting ?? '—'} · Data release {release ?? 'not reported'}
        </p>
        <p className="text-sm">Source: {DATA_SOURCE}.  Scouting information is not included.</p>
      </header>

      <section>
        <h2 className="mb-1 font-semibold">Profile</h2>
        <p className="text-sm">
          {p.primaryPosition ?? '—'}
          {ageLine(p.birthDate, p.lastSeason) && <> · <span title={AGE_TITLE}>{ageLine(p.birthDate, p.lastSeason)}</span></>}
          {' '}· Bats {p.bats ?? '?'} / Throws {p.throws ?? '?'} · {height(p.heightIn)}, {p.weightLb ?? '—'} lb ·
          Born {date(p.birthDate)}{p.birthCity ? `, ${p.birthCity}` : ''}{p.birthCountry ? `, ${p.birthCountry}` : ''}
          {p.debutDate && <> · Debut {date(p.debutDate)}</>}
          {p.lastTeamId && p.lastSeason && <> · Last team {p.lastTeamId} ({p.lastSeason})</>}
        </p>
        <div className="mt-2"><PlayerIds p={p} /></div>
      </section>

      {pitcherFirst ? sections.reverse() : sections}
      {bat.length === 0 && pit.length === 0 && <p className="text-sm">No season with playing time is published for this player.</p>}

      <section className="break-inside-avoid">
        <h2 className="mb-1 font-semibold">Career</h2>
        {career.batting && (career.batting.plateAppearances ?? 0) > 0 && (
          <p className="text-sm">
            Batting, {career.batting.firstSeason}–{career.batting.lastSeason} ({career.batting.seasons} seasons):{' '}
            {int(career.batting.plateAppearances)} PA, {int(career.batting.hits)} H, {int(career.batting.homeRuns)} HR,{' '}
            {int(career.batting.rbi)} RBI, {int(career.batting.stolenBases)} SB, {rate(career.batting.battingAvg)} AVG,{' '}
            {rate(career.batting.sluggingPct)} SLG.
          </p>
        )}
        {career.pitching && (career.pitching.ipOuts ?? 0) > 0 && (
          <p className="text-sm">
            Pitching, {career.pitching.firstSeason}–{career.pitching.lastSeason} ({career.pitching.seasons} seasons):{' '}
            {int(career.pitching.wins)}–{int(career.pitching.losses)}, {int(career.pitching.saves)} SV,{' '}
            {innings(career.pitching.ipOuts)} IP, {int(career.pitching.strikeouts)} SO, {fixed(career.pitching.era)} ERA,{' '}
            {fixed(career.pitching.whip)} WHIP.
          </p>
        )}
      </section>
    </article>
  );
}

const th = 'border-b border-black px-2 py-0.5 text-left font-semibold';
const td = 'num border-b border-slate-300 px-2 py-0.5';

function Lines({ title, headers, rows }: { title: string; headers: string[]; rows: (string | number)[][] }) {
  return (
    <table className="w-full border-collapse text-sm">
      <caption className="mb-1 text-left font-semibold">{title}</caption>
      <thead><tr>{headers.map((h) => <th key={h} scope="col" className={th}>{h}</th>)}</tr></thead>
      <tbody>{rows.map((r) => <tr key={String(r[0])}>{r.map((v, i) => <td key={headers[i]} className={td}>{v}</td>)}</tr>)}</tbody>
    </table>
  );
}

function Changes({ change }: { change: SeasonComparison | null }) {
  if (!change) return null;
  return (
    <div className="mt-2">
      <Lines title={`Performance change, ${change.previousSeason} to ${change.currentSeason}`}
        headers={['Metric', String(change.previousSeason), String(change.currentSeason), 'Change']}
        rows={change.changes.map((c) => [c.label, c.previous, c.current, c.delta])} />
      {(change.smallSample || change.skippedSeasons.length > 0) && (
        <p className="mt-1 text-xs">
          {change.smallSample && 'Small sample in at least one season: expect large swings.  '}
          {change.skippedSeasons.length > 0 && `No playing time in ${change.skippedSeasons.join(', ')}.`}
        </p>
      )}
    </div>
  );
}

function BattingLines({ rows, change }: { rows: BattingSeason[]; change: SeasonComparison | null }) {
  return (
    <section className="break-inside-avoid">
      <Lines title="Batting: current and previous season" headers={['Season', 'Team', 'PA', 'AVG', 'OBP', 'SLG', 'OPS', 'HR', 'RBI', 'SB']}
        rows={rows.map((s) => [s.season, s.teams, int(s.plateAppearances), rate(s.battingAvg), rate(s.onBasePct),
          rate(s.sluggingPct), rate(s.ops), int(s.homeRuns), int(s.rbi), int(s.stolenBases)])} />
      <Changes change={change} />
    </section>
  );
}

function PitchingLines({ rows, change }: { rows: PitchingSeason[]; change: SeasonComparison | null }) {
  return (
    <section className="break-inside-avoid">
      <Lines title="Pitching: current and previous season" headers={['Season', 'Team', 'W–L', 'SV', 'IP', 'ERA', 'WHIP', 'SO', 'K/9']}
        rows={rows.map((s) => [s.season, s.teams, `${int(s.wins)}–${int(s.losses)}`, int(s.saves), innings(s.ipOuts),
          fixed(s.era), fixed(s.whip), int(s.strikeouts), fixed(s.kPer9, 1)])} />
      <Changes change={change} />
    </section>
  );
}
