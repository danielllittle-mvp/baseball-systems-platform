import type { PlayerProfile } from '../lib/api';
import { Badge } from './ui';

/** The same player across providers: the payoff of identifier reconciliation in SILVER. */
export function PlayerIds({ p }: { p: PlayerProfile }) {
  const rows: [string, string | number | null, string | null][] = [
    ['Club (legacy)', p.playerId, null],
    ['MLBAM / Statcast', p.mlbamId, p.mlbamId ? `https://baseballsavant.mlb.com/savant-player/${p.mlbamId}` : null],
    ['FanGraphs', p.fangraphsId, p.fangraphsId ? `https://www.fangraphs.com/statss.aspx?playerid=${p.fangraphsId}` : null],
    ['Baseball-Reference', p.bbrefId,
      p.bbrefId ? `https://www.baseball-reference.com/players/${p.bbrefId[0]}/${p.bbrefId}.shtml` : null],
    ['Retrosheet', p.retroId, null],
  ];
  const tone = ['CONFLICT', 'AMBIGUOUS'].includes(p.idMatchMethod) ? 'red' : p.idMatchMethod === 'UNMATCHED' ? 'amber' : 'green';
  return (
    <div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        {rows.map(([label, value, href]) => (
          <div key={label} className="contents">
            <dt className="text-slate-500">{label}</dt>
            <dd className="num">
              {value === null ? <span className="text-slate-400">not matched</span>
                : href ? <a className="text-field underline" href={href} target="_blank" rel="noreferrer">{value}</a>
                : value}
            </dd>
          </div>
        ))}
      </dl>
      <div className="mt-2 flex gap-2">
        <Badge tone={tone}>Match: {p.idMatchMethod.replaceAll('_', ' ').toLowerCase()}</Badge>
        {p.idBirthYearAgrees === false && <Badge tone="amber">Birth year differs from vendor</Badge>}
      </div>
    </div>
  );
}
