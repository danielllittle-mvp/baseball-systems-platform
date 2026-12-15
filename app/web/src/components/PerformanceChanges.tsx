import { useState } from 'react';
import type { BattingSeason, PitchingSeason } from '../lib/api';
import { compareBatting, comparePitching, type MetricChange, type SeasonComparison, type Trend } from '../lib/changes';
import { Card } from './ui';

// Color is never the only signal: each change has an arrow for its direction and a word for its meaning.
const TREND: Record<Trend, { arrow: string; word: string; className: string }> = {
  better: { arrow: '▲', word: 'better', className: 'text-emerald-700' },
  worse: { arrow: '▼', word: 'worse', className: 'text-red-700' },
  up: { arrow: '▲', word: 'more', className: 'text-slate-600' },
  down: { arrow: '▼', word: 'fewer', className: 'text-slate-600' },
  same: { arrow: '', word: '', className: 'text-slate-500' },
  unavailable: { arrow: '', word: 'not recorded', className: 'text-slate-400' },
};

function ChangeCell({ change }: { change: MetricChange }) {
  const t = TREND[change.trend];
  // A lower value can be the better one (K%, ERA): the arrow shows the direction, the word the meaning.
  const arrow = change.trend === 'better' || change.trend === 'worse'
    ? (change.delta.startsWith('+') ? '▲' : '▼')
    : t.arrow;
  return (
    <span className={`num whitespace-nowrap ${t.className}`}>
      {arrow && <span aria-hidden="true">{arrow} </span>}
      {change.delta}
      {t.word && <span className="ml-1 text-xs">{t.word}</span>}
    </span>
  );
}

function ComparisonTable({ c }: { c: SeasonComparison }) {
  return (
    <div className="space-y-2">
      <div className="overflow-x-auto">
        <table className="w-full max-w-2xl text-sm">
          <caption className="sr-only">Changes from {c.previousSeason} to {c.currentSeason}</caption>
          <thead>
            <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
              <th scope="col" className="px-2 py-1 text-left font-medium">Metric</th>
              <th scope="col" className="px-2 py-1 text-right font-medium">{c.previousSeason}</th>
              <th scope="col" className="px-2 py-1 text-right font-medium">{c.currentSeason}</th>
              <th scope="col" className="px-2 py-1 text-right font-medium">Change</th>
            </tr>
          </thead>
          <tbody>
            {c.changes.map((ch) => (
              <tr key={ch.key} className="border-b border-slate-100">
                <th scope="row" className="px-2 py-1 text-left font-medium text-slate-700">
                  <abbr title={ch.title} className="no-underline">{ch.label}</abbr>
                </th>
                <td className="num px-2 py-1 text-right">{ch.previous}</td>
                <td className="num px-2 py-1 text-right">{ch.current}</td>
                <td className="px-2 py-1 text-right"><ChangeCell change={ch} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="space-y-0.5 text-xs text-slate-500">
        {c.skippedSeasons.length > 0 && (
          <li>No playing time in {c.skippedSeasons.join(', ')}; comparing the two most recent seasons played.</li>
        )}
        {c.smallSample && <li>Small sample in at least one season: expect large swings.</li>}
        <li>Rate changes are in points (.001); percentage changes in percentage points (pp).  A dash means the statistic was not recorded.</li>
      </ul>
    </div>
  );
}

/** "Performance changes" near the top of the player profile: the two most recent seasons side by side. */
export function PerformanceChanges({ batting, pitching, preferPitching }: {
  batting: BattingSeason[]; pitching: PitchingSeason[]; preferPitching: boolean;
}) {
  const comparisons = { batting: compareBatting(batting), pitching: comparePitching(pitching) };
  const available = (['batting', 'pitching'] as const).filter((k) => comparisons[k]);
  const [choice, setChoice] = useState<'batting' | 'pitching' | null>(null);
  if (available.length === 0) return null;
  const side = choice && comparisons[choice] ? choice
    : preferPitching && comparisons.pitching ? 'pitching' : (available[0] as 'batting' | 'pitching');
  const c = comparisons[side]!;

  return (
    <Card
      title={`Performance changes, ${c.previousSeason} to ${c.currentSeason}`}
      actions={available.length > 1 && (
        <div className="flex gap-1 text-sm" role="group" aria-label="Batting or pitching">
          {available.map((k) => (
            <button key={k} type="button" onClick={() => setChoice(k)} aria-pressed={side === k}
              className={`rounded px-2 py-0.5 capitalize ${side === k ? 'bg-field text-white' : 'border'}`}>{k}</button>
          ))}
        </div>
      )}
    >
      <ComparisonTable c={c} />
    </Card>
  );
}
