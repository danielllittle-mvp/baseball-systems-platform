import * as d3 from 'd3';
import { useEffect, useRef, useState } from 'react';
import type { TeamSeason } from '../lib/api';
import { pythag, record, signed } from '../lib/format';
import { Tooltip, useWidth, type Tip } from './useSize';

const HEIGHT = 320;
const M = { top: 16, right: 20, bottom: 36, left: 44 };

/**
 * Wins against run differential for one season, with a least-squares fit.
 * Teams far above the line won more close games than their run differential predicts.
 */
export function RunDiffScatter({ teams, highlight, onSelect }:
  { teams: TeamSeason[]; highlight?: string; onSelect?: (t: TeamSeason) => void }) {
  const { ref, width } = useWidth<HTMLDivElement>();
  const svgRef = useRef<SVGSVGElement>(null);
  const [tip, setTip] = useState<Tip | null>(null);

  useEffect(() => {
    const svg = d3.select(svgRef.current);
    svg.selectAll('*').remove();
    if (teams.length === 0) return;

    const xExt = d3.extent(teams, (d) => d.runDifferential) as [number, number];
    const yExt = d3.extent(teams, (d) => d.wins) as [number, number];
    const x = d3.scaleLinear().domain([xExt[0] - 20, xExt[1] + 20]).nice().range([M.left, width - M.right]);
    const y = d3.scaleLinear().domain([yExt[0] - 4, yExt[1] + 4]).nice().range([HEIGHT - M.bottom, M.top]);

    svg.append('g').attr('transform', `translate(0,${HEIGHT - M.bottom})`).call(d3.axisBottom(x).ticks(8))
      .attr('color', '#64748b');
    svg.append('g').attr('transform', `translate(${M.left},0)`).call(d3.axisLeft(y).ticks(6)).attr('color', '#64748b');
    svg.append('text').attr('x', width - M.right).attr('y', HEIGHT - 4).attr('text-anchor', 'end')
      .attr('class', 'fill-slate-500 text-xs').text('Run differential');
    svg.append('text').attr('x', M.left + 4).attr('y', M.top + 4).attr('class', 'fill-slate-500 text-xs').text('Wins');

    // Least-squares fit of wins on run differential.
    const mx = d3.mean(teams, (d) => d.runDifferential)!;
    const my = d3.mean(teams, (d) => d.wins)!;
    const slope = d3.sum(teams, (d) => (d.runDifferential - mx) * (d.wins - my))
      / (d3.sum(teams, (d) => (d.runDifferential - mx) ** 2) || 1);
    const [x0, x1] = x.domain() as [number, number];
    svg.append('line')
      .attr('x1', x(x0)).attr('y1', y(my + slope * (x0 - mx)))
      .attr('x2', x(x1)).attr('y2', y(my + slope * (x1 - mx)))
      .attr('stroke', '#94a3b8').attr('stroke-dasharray', '5 4');

    const g = svg.append('g').selectAll('g').data(teams).join('g')
      .attr('transform', (d) => `translate(${x(d.runDifferential)},${y(d.wins)})`)
      .style('cursor', onSelect ? 'pointer' : 'default')
      .on('mousemove', (event: MouseEvent, d) => {
        const [px, py] = d3.pointer(event, ref.current);
        const expected = my + slope * (d.runDifferential - mx);
        setTip({ x: px, y: py, lines: [
          d.teamName,
          `${record(d.wins, d.losses)}, run differential ${signed(d.runDifferential)}`,
          `${signed(Math.round(d.wins - expected))} wins vs. fit · Pythagorean ${pythag(d.pythagWins)}`,
        ] });
      })
      .on('mouseleave', () => setTip(null))
      .on('click', (_e, d) => onSelect?.(d));
    g.append('circle').attr('r', (d) => (d.franchiseId === highlight ? 8 : 5))
      .attr('fill', (d) => (d.franchiseId === highlight ? '#f59e0b' : '#2563eb'))
      .attr('fill-opacity', (d) => (d.franchiseId === highlight ? 1 : 0.75))
      .attr('stroke', (d) => (d.franchiseId === highlight ? '#1e3a8a' : '#fff')).attr('stroke-width', 1.5);
    g.append('text').attr('x', 8).attr('y', 3).attr('class', 'fill-slate-600 text-[10px]').text((d) => d.teamId);
  }, [teams, width, highlight, onSelect, ref]);

  return (
    <div ref={ref} className="relative">
      <svg ref={svgRef} width={width} height={HEIGHT} role="img" aria-label="Wins versus run differential" />
      <Tooltip tip={tip} />
    </div>
  );
}
