import * as d3 from 'd3';
import type { ScoutingReport } from '../lib/api';

const ROW = 26;
const LABEL = 92;
const WIDTH = 360;

/** Tool grades on the 20-80 scouting scale; the dashed line marks major league average (50). */
export function ScoutingGrades({ report }: { report: ScoutingReport }) {
  const tools: [string, number | null][] = report.role === 'P'
    ? [['Fastball', report.fastballGrade], ['Command', report.commandGrade], ['Arm', report.armGrade]]
    : [['Hit', report.hitGrade], ['Power', report.powerGrade], ['Run', report.runGrade],
       ['Field', report.fieldGrade], ['Arm', report.armGrade]];
  const graded = tools.filter((t): t is [string, number] => t[1] !== null);
  const x = d3.scaleLinear().domain([20, 80]).range([LABEL, WIDTH - 32]);
  const height = graded.length * ROW + 24;
  const color = d3.scaleThreshold<number, string>().domain([45, 55, 65]).range(['#cbd5e1', '#94a3b8', '#2563eb', '#f59e0b']);

  return (
    <svg width="100%" viewBox={`0 0 ${WIDTH} ${height}`} role="img" aria-label="Scouting tool grades">
      {graded.map(([name, grade], i) => (
        <g key={name} transform={`translate(0,${i * ROW + 4})`}>
          <text x={0} y={14} className="fill-slate-600 text-xs">{name}</text>
          <rect x={LABEL} y={4} width={x(80) - LABEL} height={14} rx={3} fill="#f1f5f9" />
          <rect x={LABEL} y={4} width={x(grade) - LABEL} height={14} rx={3} fill={color(grade)} />
          <text x={x(80) + 6} y={15} className="num fill-slate-800 text-xs font-semibold">{grade}</text>
        </g>
      ))}
      <line x1={x(50)} x2={x(50)} y1={0} y2={graded.length * ROW + 4} stroke="#64748b" strokeDasharray="3 3" />
      {[20, 50, 80].map((g) => (
        <text key={g} x={x(g)} y={height - 4} textAnchor="middle" className="fill-slate-400 text-[10px]">{g}</text>
      ))}
    </svg>
  );
}
