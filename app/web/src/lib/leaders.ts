/**
 * Leaderboard ranks (BSP-103).
 *
 * The API returns a leaderboard already ranked league-wide by the chosen statistic.  The
 * rank shown is that league rank, computed once from the API's order with ties sharing a
 * rank (1, 2, 2, 4).  Sorting a column in the table reorders the players shown; it never
 * changes their league rank, which only choosing a different statistic can do.
 */
import type { LeaderRow } from './api';

export function leagueRanks(rows: LeaderRow[]): Map<string, number> {
  const ranks = new Map<string, number>();
  rows.forEach((row, i) => {
    const previous = rows[i - 1];
    const tied = previous !== undefined && previous.value === row.value;
    ranks.set(row.playerId, tied ? ranks.get(previous.playerId)! : i + 1);
  });
  return ranks;
}

/** The table column that holds each rankable statistic, so it can be emphasized. */
export const BATTING_STAT_COLUMN: Record<string, string> = {
  hr: 'hr', avg: 'avg', obp: 'obp', slg: 'slg', ops: 'ops', hits: 'h', rbi: 'rbi', sb: 'sb',
};
export const PITCHING_STAT_COLUMN: Record<string, string> = {
  era: 'era', whip: 'whip', k9: 'k9', so: 'so', wins: 'w', saves: 'sv',
};
