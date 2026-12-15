import { useWatchlist } from '../lib/watchlist';

/** ☆ / ★ beside a player's name: adds the player to, or removes them from, the personal watchlist. */
export function WatchStar({ playerId, playerName, className = '' }: { playerId: string; playerName: string; className?: string }) {
  const list = useWatchlist();
  if (list.user === null) return null; // the list belongs to a user; wait until we know who
  const on = list.has(playerId);
  const disabled = !on && list.full;
  const label = on ? `Remove ${playerName} from watchlist` : disabled ? 'Watchlist is full' : `Add ${playerName} to watchlist`;
  return (
    <button type="button" onClick={() => list.toggle(playerId)} aria-pressed={on} aria-label={label} title={label}
      disabled={disabled}
      className={`inline-flex h-6 w-6 items-center justify-center rounded leading-none hover:bg-gold/20 disabled:opacity-40 ${
        on ? 'text-gold' : 'text-slate-400 hover:text-gold'} ${className}`}>
      <span aria-hidden="true">{on ? '★' : '☆'}</span>
    </button>
  );
}
