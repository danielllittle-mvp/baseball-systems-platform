import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { vi } from 'vitest';
import { DataTable, tableCsv, type Column } from '../components/DataTable';
import type { BattingSeason, ComparisonProfile, PitchingSeason, WatchlistPlayer } from '../lib/api';
import { comparisonCsv, type ComparedPlayer } from '../lib/compare';
import { csvField, csvFilename, displayedValue, toCsv } from '../lib/csv';
import { fixed, rate } from '../lib/format';
import { LeadersPage } from '../pages/LeadersPage';
import { watchlistCsv } from '../pages/WatchlistPage';

// Downloads: capture the file name and raw contents instead of saving a file.
let downloads: { name: string; bytes: Uint8Array | null; text: string }[] = [];
const realUrl = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
beforeEach(() => {
  downloads = [];
  let pending: Blob | null = null;
  URL.createObjectURL = (b: Blob) => { pending = b; return 'blob:test'; };
  URL.revokeObjectURL = () => undefined;
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    const entry = { name: this.download, bytes: null as Uint8Array | null, text: '' };
    downloads.push(entry);
    void pending!.arrayBuffer().then((buf) => {
      entry.bytes = new Uint8Array(buf);
      entry.text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(buf);
    });
  });
});
afterEach(() => {
  URL.createObjectURL = realUrl.create;
  URL.revokeObjectURL = realUrl.revoke;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const lastDownload = async () => {
  await vi.waitFor(() => expect(downloads.at(-1)?.bytes).toBeTruthy());
  return downloads.at(-1)!;
};
const lines = (text: string) => text.replace(/^\uFEFF/, '').trimEnd().split('\r\n');

describe('CSV encoding', () => {
  test('commas, quotation marks and line breaks are quoted; quotation marks are doubled', () => {
    expect(csvField('Smith, John')).toBe('"Smith, John"');
    expect(csvField('Bill "Spaceman" Lee')).toBe('"Bill ""Spaceman"" Lee"');
    expect(csvField('two\nlines')).toBe('"two\nlines"');
    expect(csvField('plain')).toBe('plain');
    expect(csvField(null)).toBe('');
  });

  test('text that a spreadsheet would run as a formula is neutralized; numbers stay numbers', () => {
    expect(csvField('=HYPERLINK("http://x","click")')).toBe('"\'=HYPERLINK(""http://x"",""click"")"');
    expect(csvField('+1+1')).toBe("'+1+1");
    expect(csvField('-2+3')).toBe("'-2+3");
    expect(csvField('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvField('\t=1')).toBe("'\t=1");
    expect(csvField(-12)).toBe('-12');
    expect(csvField(0.274)).toBe('0.274');
    expect(csvField(Number.NaN)).toBe('');
  });

  test('rows end in CRLF (RFC 4180)', () => {
    expect(toCsv({ headers: ['A', 'B'], rows: [[1, 'x']] })).toBe('A,B\r\n1,x\r\n');
  });

  test('restricted scouting columns are refused', () => {
    expect(() => toCsv({ headers: ['Player', 'FV*'], rows: [] })).toThrow(/restricted scouting/);
    expect(() => toCsv({ headers: ['Scouting report'], rows: [] })).toThrow(/restricted scouting/);
    expect(() => toCsv({ headers: ['Future value'], rows: [] })).toThrow(/restricted scouting/);
  });

  test('displayed values export as numbers, and a dash as an empty field', () => {
    expect(displayedValue('.274')).toBe(0.274);
    expect(displayedValue('9.5%')).toBe(9.5);
    expect(displayedValue('−0.007')).toBe(-0.007);
    expect(displayedValue('+12')).toBe(12);
    expect(displayedValue('3,188,066')).toBe(3188066);
    expect(displayedValue('194.2')).toBe(194.2);
    expect(displayedValue('—')).toBeNull();
    expect(displayedValue('16–6')).toBe('16–6');
    expect(displayedValue('BAL')).toBe('BAL');
  });

  test('file names keep identifiers and drop unsafe characters', () => {
    expect(csvFilename('batting_leaders', 2025, 'ops')).toBe('batting_leaders_2025_ops.csv');
    expect(csvFilename('player', 'hendegu01', 'batting')).toBe('player_hendegu01_batting.csv');
    expect(csvFilename('team', 'BAL', 2025, 'pitching')).toBe('team_BAL_2025_pitching.csv');
    expect(csvFilename('player', "o'neipa01", 'batting')).toBe('player_o_neipa01_batting.csv');
  });
});

interface Row { id: string; name: string; avg: number | null; fv: number }
const ROWS: Row[] = [
  { id: 'aa01', name: 'Al Able', avg: 0.301, fv: 60 },
  { id: 'bb01', name: 'Bo Baker, Jr.', avg: null, fv: 55 },
  { id: 'cc01', name: '=cmd', avg: 0.255, fv: 50 },
];
const COLUMNS: Column<Row>[] = [
  { key: 'id', header: 'Player ID', value: (r) => r.id, exportOnly: true },
  { key: 'name', header: 'Player', value: (r) => r.name, render: (r) => <a href={`/players/${r.id}`}>{r.name}</a> },
  { key: 'avg', header: 'AVG ★', csvHeader: 'AVG', value: (r) => r.avg, render: (r) => rate(r.avg), align: 'right' },
  { key: 'fv', header: 'FV*', value: (r) => r.fv, csv: false },
];

describe('table export', () => {
  test('exports identifiers, displayed values and file headings, and leaves out excluded columns', () => {
    expect(tableCsv(ROWS, COLUMNS)).toEqual({
      headers: ['Player ID', 'Player', 'AVG'],
      rows: [['aa01', 'Al Able', 0.301], ['bb01', 'Bo Baker, Jr.', null], ['cc01', '=cmd', 0.255]],
    });
  });

  test('the button exports the rows in their displayed order; export-only columns are not shown', async () => {
    render(<DataTable rows={ROWS} columns={COLUMNS} rowKey={(r) => r.id} exportCsv={{ filename: 'test.csv' }} />);
    expect(screen.queryByRole('columnheader', { name: /Player ID/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /AVG/ })); // sort by AVG, descending
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    const file = await lastDownload();
    expect(file.name).toBe('test.csv');
    expect([...file.bytes!.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]); // UTF-8 byte order mark, for Excel
    expect(lines(file.text)).toEqual(['Player ID,Player,AVG', 'aa01,Al Able,0.301', "cc01,'=cmd,0.255", 'bb01,"Bo Baker, Jr.",']);
  });
});

describe('leaderboards', () => {
  const row = (playerId: string, playerName: string, ops: number) => ({
    playerId, playerName, teams: 'NYA', plateAppearances: 680, battingAvg: 0.3, onBasePct: 0.4, sluggingPct: ops - 0.4, ops,
    hits: 170, homeRuns: 40, rbi: 110, stolenBases: 12, value: ops });
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
      if (url.startsWith('/api/seasons')) return json([2025, 2024]);
      return json({ season: 2025, stat: 'ops', label: 'OPS', rows: [row('aa01', 'Al Able', 1.144), row('bb01', 'Bo Baker', 1.014)] });
    }));
  });

  test('the file follows the filters, says it is the top N, and keeps player ids and the league rank', async () => {
    render(<MemoryRouter initialEntries={['/leaders?season=2025&side=batting&stat=ops&min=502']}>
      <Routes><Route path="/leaders" element={<LeadersPage />} /></Routes></MemoryRouter>);
    await screen.findByText('Al Able');
    expect(screen.getByText('The file holds the top 2 shown, not every qualified player.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    const file = await lastDownload();
    expect(file.name).toBe('batting_leaders_2025_ops_top2.csv');
    const [head, first] = lines(file.text);
    expect(head).toBe('League rank,Player ID,Player,Team,PA,AVG,OBP,SLG,OPS,H,HR,RBI,SB');
    expect(first).toBe('1,aa01,Al Able,NYA,680,0.3,0.4,0.744,1.144,170,40,110,12');
  });
});

const profile = (id: string, name: string): ComparisonProfile =>
  ({ id, name, primaryPosition: 'P', bats: 'R', throws: 'R', birthDate: '1995-03-01' }) as ComparisonProfile;
const pitch = (o: Partial<PitchingSeason>): PitchingSeason => ({
  season: 2025, teams: 'SEA', wins: 16, losses: 6, games: 31, gamesStarted: 31, saves: 0, ipOuts: 584, inningsPitched: 194.2,
  strikeouts: 221, walks: 45, era: 2.21, whip: 0.94, kPer9: 10.2, battersFaced: 780, ...o,
}) as PitchingSeason;

test('the comparison exports one row per player with ids, context and the statistics shown', () => {
  const a: ComparedPlayer = { profile: profile('aa01', 'Al Able'), batting: [] as BattingSeason[], pitching: [pitch({})] };
  const b: ComparedPlayer = { profile: profile('bb01', 'Bo Baker'), batting: [], pitching: [pitch({ teams: 'NYA', era: 3.1, battersFaced: null as never })] };
  const t = comparisonCsv(a, b, 2025, 'pitching');
  expect(t.headers).toEqual(['Player ID', 'Player', 'Season', 'Team', 'Age', 'Position', 'Throws',
    'G', 'GS', 'IP', 'W', 'L', 'SV', 'ERA', 'WHIP', 'SO', 'K/9', 'K%', 'BB%']);
  expect(t.rows[0]).toEqual(['aa01', 'Al Able', 2025, 'SEA', 30, 'P', 'R', 31, 31, 194.2, 16, 6, 0, 2.21, 0.94, 221, 10.2, 28.3, 5.8]);
  expect(t.rows[1]!.slice(-2)).toEqual([null, null]); // batters faced not recorded: no rate, not zero
  expect(t.headers.some((h) => /scout|fv/i.test(h))).toBe(false);
});

test('the watchlist exports the season shown, in list order, and says who did not play or is missing', () => {
  const p = { id: 'aa01', name: 'Al Able', primaryPosition: 'SS', lastTeamId: 'BAL', lastSeason: 2025,
    battingSeasons: [{ season: 2025, teams: 'BAL', plateAppearances: 651, homeRuns: 17, battingAvg: 0.274, onBasePct: 0.349,
      sluggingPct: 0.438, ops: 0.787 }], pitchingSeasons: [] } as WatchlistPlayer;
  const q = { ...p, id: 'bb01', name: 'Bo Bench', battingSeasons: [] } as WatchlistPlayer;
  expect(watchlistCsv(['aa01', 'bb01', 'gone01', 'down01'], [p, q, null, null], [false, false, false, true], 2025, 'batting')).toEqual({
    headers: ['Player ID', 'Player', 'Season', 'Team', 'Position', 'PA', 'AVG', 'OBP', 'SLG', 'OPS', 'HR', 'Small sample', 'Note'],
    rows: [['aa01', 'Al Able', 2025, 'BAL', 'SS', 651, 0.274, 0.349, 0.438, 0.787, 17, 'No', null],
      ['bb01', 'Bo Bench', 2025, null, 'SS', null, null, null, null, null, null, null, 'Did not bat in 2025'],
      ['gone01', null, 2025, null, null, null, null, null, null, null, null, null, 'No longer in the published data'],
      ['down01', null, 2025, null, null, null, null, null, null, null, null, null, 'Could not be loaded']],
  });
  expect(fixed(2.21)).toBe('2.21'); // ERA values export as displayed
});

test('a team roster export leaves out the restricted FV column', async () => {
  const { TeamPage } = await import('../pages/TeamPage');
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (url.includes('/roster')) {
      return json({ team: { teamId: 'BAL', season: 2025, teamName: 'Example Club', franchiseId: 'BAL', wins: 90, losses: 72 },
        players: [{ playerId: 'aa01', playerName: 'Al Able', primaryPosition: 'SS', bats: 'R', throws: 'R', games: 150,
          atBats: 580, hits: 159, homeRuns: 17, rbi: 70, battingAvg: 0.274, ipOuts: 0, futureValue: 60, isPitcher: false }],
        hrLeaders: [] });
    }
    return new Response('{}', { status: 503 }); // franchise history is not needed here
  }));
  render(<MemoryRouter initialEntries={['/teams/BAL/2025']}>
    <Routes><Route path="/teams/:teamId/:season" element={<TeamPage />} /></Routes></MemoryRouter>);
  await screen.findByText(/^Batting \(/);
  fireEvent.click(screen.getByRole('button', { name: 'Export CSV' })); // the only one: no pitchers on this roster
  const file = await lastDownload();
  expect(file.name).toBe('team_BAL_2025_batting.csv');
  expect(lines(file.text)[0]).toBe('Player ID,Player,Pos,B/T,G,AB,H,HR,RBI,AVG');
  expect(file.text).not.toMatch(/FV|60\r/);
});
