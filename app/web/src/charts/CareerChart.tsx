import * as d3 from 'd3';
import { useEffect, useRef, useState } from 'react';
import { Tooltip, useWidth, type Tip } from './useSize';

export interface SeriesPoint {
  season: number;
  bar: number | null; // counting stat (e.g. home runs, strikeouts); null when not recorded
  line: number | null; // rate stat (e.g. OPS, ERA)
  volume: number | null; // plate appearances or innings, for context
}

const HEIGHT = 240;
const M = { top: 16, right: 48, bottom: 28, left: 40 };

/** Career trajectory: counting stat as bars (left axis) and a rate stat as a line (right axis). */
export function CareerChart({ points, barLabel, lineLabel, lineFormat, invertLine = false }: {
  points: SeriesPoint[];
  barLabel: string;
  lineLabel: string;
  lineFormat: (v: number) => string;
  invertLine?: boolean; // lower is better (ERA)
}) {
  const { ref, width } = useWidth<HTMLDivElement>();
  const svgRef = useRef<SVGSVGElement>(null);
  const [tip, setTip] = useState<Tip | null>(null);

  useEffect(() => {
    const svg = d3.select(svgRef.current);
    svg.selectAll('*').remove();
    if (points.length === 0) return;

    const x = d3.scaleBand<number>().domain(points.map((p) => p.season)).range([M.left, width - M.right]).padding(0.25);
    const yBar = d3.scaleLinear().domain([0, d3.max(points, (p) => p.bar ?? 0) || 1]).nice().range([HEIGHT - M.bottom, M.top]);
    const lineVals = points.map((p) => p.line).filter((v): v is number => v !== null);
    const lineExt = d3.extent(lineVals) as [number, number];
    const yLine = d3.scaleLinear()
      .domain(invertLine ? [lineExt[1] * 1.1, Math.max(0, lineExt[0] * 0.9)] : [lineExt[0] * 0.9, lineExt[1] * 1.1])
      .range([HEIGHT - M.bottom, M.top]);

    const every = Math.ceil(points.length / Math.max(4, width / 60));
    svg.append('g').attr('transform', `translate(0,${HEIGHT - M.bottom})`)
      .call(d3.axisBottom(x).tickValues(x.domain().filter((_, i) => i % every === 0)).tickFormat(d3.format('d')))
      .attr('color', '#64748b');
    svg.append('g').attr('transform', `translate(${M.left},0)`).call(d3.axisLeft(yBar).ticks(5)).attr('color', '#64748b');
    svg.append('g').attr('transform', `translate(${width - M.right},0)`)
      .call(d3.axisRight(yLine).ticks(5).tickFormat((v) => lineFormat(Number(v)))).attr('color', '#2563eb');

    // A season whose counting stat was not recorded keeps its place on the axis but has no bar (SR-004).
    svg.append('g').selectAll('rect').data(points.filter((p) => p.bar !== null)).join('rect')
      .attr('x', (p) => x(p.season)!).attr('width', x.bandwidth())
      .attr('y', (p) => yBar(p.bar!)).attr('height', (p) => HEIGHT - M.bottom - yBar(p.bar!))
      .attr('fill', '#f59e0b').attr('fill-opacity', 0.8)
      .on('mousemove', (event: MouseEvent, p) => {
        const [px, py] = d3.pointer(event, ref.current);
        setTip({ x: px, y: py, lines: [
          String(p.season), `${barLabel}: ${p.bar ?? '—'}`, `${lineLabel}: ${p.line === null ? '—' : lineFormat(p.line)}`,
          `Volume: ${p.volume ?? '—'}`,
        ] });
      })
      .on('mouseleave', () => setTip(null));

    const line = d3.line<SeriesPoint>().defined((p) => p.line !== null)
      .x((p) => x(p.season)! + x.bandwidth() / 2).y((p) => yLine(p.line ?? 0));
    svg.append('path').datum(points).attr('fill', 'none').attr('stroke', '#1e3a8a').attr('stroke-width', 2).attr('d', line);
    svg.append('g').selectAll('circle').data(points.filter((p) => p.line !== null)).join('circle')
      .attr('cx', (p) => x(p.season)! + x.bandwidth() / 2).attr('cy', (p) => yLine(p.line!)).attr('r', 3)
      .attr('fill', '#1e3a8a');
  }, [points, width, barLabel, lineLabel, lineFormat, invertLine, ref]);

  return (
    <div ref={ref} className="relative">
      <svg ref={svgRef} width={width} height={HEIGHT} role="img" aria-label={`${barLabel} and ${lineLabel} by season`} />
      <Tooltip tip={tip} />
      <div className="mt-1 flex gap-4 text-xs text-slate-600">
        <span className="flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 bg-gold" />{barLabel} (left)</span>
        <span className="flex items-center gap-1"><span className="inline-block h-0.5 w-4 bg-field" />{lineLabel} (right)</span>
      </div>
    </div>
  );
}
