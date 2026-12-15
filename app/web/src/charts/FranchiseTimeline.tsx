import * as d3 from 'd3';
import { useEffect, useRef, useState } from 'react';
import type { TeamSeason } from '../lib/api';
import { rate, record } from '../lib/format';
import { Tooltip, useWidth, type Tip } from './useSize';

const HEIGHT = 260;
const M = { top: 16, right: 16, bottom: 28, left: 44 };

function outcome(s: TeamSeason): { label: string; color: string } | null {
  if (s.wonWorldSeries) return { label: 'World Series champion', color: '#f59e0b' };
  if (s.wonPennant) return { label: 'Pennant', color: '#2563eb' };
  if (s.wonDivision) return { label: 'Division title', color: '#3b82f6' };
  if (s.wonWildCard) return { label: 'Wild card', color: '#94a3b8' };
  return null;
}

/** Winning percentage by season with postseason outcomes marked; hover for details. */
export function FranchiseTimeline({ seasons, onSelect }: { seasons: TeamSeason[]; onSelect?: (s: TeamSeason) => void }) {
  const { ref, width } = useWidth<HTMLDivElement>();
  const svgRef = useRef<SVGSVGElement>(null);
  const [tip, setTip] = useState<Tip | null>(null);

  useEffect(() => {
    const svg = d3.select(svgRef.current);
    svg.selectAll('*').remove();
    if (seasons.length === 0) return;

    const x = d3.scaleLinear()
      .domain(d3.extent(seasons, (d) => d.season) as [number, number])
      .range([M.left, width - M.right]);
    const y = d3.scaleLinear().domain([0.25, 0.75]).range([HEIGHT - M.bottom, M.top]).clamp(true);

    svg.append('g').attr('transform', `translate(0,${HEIGHT - M.bottom})`)
      .call(d3.axisBottom(x).ticks(Math.min(12, width / 70)).tickFormat(d3.format('d')))
      .attr('color', '#64748b');
    svg.append('g').attr('transform', `translate(${M.left},0)`)
      .call(d3.axisLeft(y).ticks(5).tickFormat((d) => rate(Number(d))))
      .attr('color', '#64748b');

    svg.append('line')
      .attr('x1', M.left).attr('x2', width - M.right).attr('y1', y(0.5)).attr('y2', y(0.5))
      .attr('stroke', '#94a3b8').attr('stroke-dasharray', '4 4');

    const line = d3.line<TeamSeason>().x((d) => x(d.season)).y((d) => y(d.winPct))
      .defined((d, i, arr) => i === 0 || d.season - (arr[i - 1]?.season ?? d.season) === 1);
    svg.append('path').datum(seasons).attr('fill', 'none').attr('stroke', '#1e3a8a').attr('stroke-width', 2)
      .attr('d', line);

    svg.append('g').selectAll('circle').data(seasons.filter((s) => outcome(s))).join('circle')
      .attr('cx', (d) => x(d.season)).attr('cy', (d) => y(d.winPct))
      .attr('r', (d) => (d.wonWorldSeries ? 6 : 4))
      .attr('fill', (d) => outcome(d)!.color).attr('stroke', '#fff');

    // Invisible hover targets, one per season.
    const band = (width - M.left - M.right) / seasons.length;
    svg.append('g').selectAll('rect').data(seasons).join('rect')
      .attr('x', (d) => x(d.season) - band / 2).attr('y', M.top)
      .attr('width', band).attr('height', HEIGHT - M.top - M.bottom)
      .attr('fill', 'transparent').style('cursor', onSelect ? 'pointer' : 'default')
      .on('mousemove', (event: MouseEvent, d) => {
        const [px, py] = d3.pointer(event, ref.current);
        const o = outcome(d);
        setTip({ x: px, y: py, lines: [
          `${d.season} ${d.teamName}`,
          `${record(d.wins, d.losses)} (${rate(d.winPct)})`,
          `Run differential ${d.runDifferential > 0 ? '+' : ''}${d.runDifferential}`,
          ...(o ? [o.label] : []),
        ] });
      })
      .on('mouseleave', () => setTip(null))
      .on('click', (_e, d) => onSelect?.(d));
  }, [seasons, width, onSelect, ref]);

  return (
    <div ref={ref} className="relative">
      <svg ref={svgRef} width={width} height={HEIGHT} role="img" aria-label="Winning percentage by season" />
      <Tooltip tip={tip} />
      <div className="mt-1 flex flex-wrap gap-3 text-xs text-slate-600">
        {[['World Series champion', '#f59e0b'], ['Pennant', '#2563eb'], ['Division title', '#3b82f6'], ['Wild card', '#94a3b8']].map(
          ([label, color]) => (
            <span key={label} className="flex items-center gap-1">
              <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: color }} />{label}
            </span>
          ),
        )}
      </div>
    </div>
  );
}
