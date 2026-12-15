/**
 * Personal player watchlist (BSP-104), kept in this browser's local storage.
 *
 * - Identifiers only: the stored value is a list of player ids, never names, statistics or
 *   scouting information.  Everything shown is read from the API when the list is opened.
 * - Per user: the storage key carries the signed-in user's name, so two people sharing a
 *   browser profile keep separate lists.  Before the user is known, nothing is read or written.
 * - No duplicates, at most MAX_PLAYERS entries, ids validated as the API validates them.
 * - Browser-local: not shared across devices or with colleagues.  Storage can be unavailable
 *   (private modes, blocked storage); the list then works for the visit and says so.
 */
import { useCallback, useEffect, useState } from 'react';
import { useClub } from './club';

export const MAX_PLAYERS = 50;
const PLAYER_ID = /^[a-z0-9.'-]{2,12}$/i; // the API's player id rule (app/api/src/validation.ts)
const CHANGED = 'bsp-watchlist-changed';

export const storageKey = (user: string) => `bsp.watchlist.v1:${user}`;

function parse(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw) as unknown;
    const ids = Array.isArray(value) ? value : [];
    return [...new Set(ids.filter((id): id is string => typeof id === 'string' && PLAYER_ID.test(id)))].slice(0, MAX_PLAYERS);
  } catch {
    return []; // damaged or foreign data is ignored, never trusted
  }
}

export function readWatchlist(user: string): { ids: string[]; persistent: boolean } {
  try {
    return { ids: parse(window.localStorage.getItem(storageKey(user))), persistent: true };
  } catch {
    return { ids: [], persistent: false };
  }
}

function writeWatchlist(user: string, ids: string[]): boolean {
  try {
    window.localStorage.setItem(storageKey(user), JSON.stringify(ids));
    return true;
  } catch {
    return false;
  } finally {
    window.dispatchEvent(new CustomEvent(CHANGED, { detail: { user, ids } }));
  }
}

export interface Watchlist {
  /** The signed-in user the list belongs to; null until the configuration has loaded. */
  user: string | null;
  ids: string[];
  has: (id: string) => boolean;
  toggle: (id: string) => void;
  remove: (id: string) => void;
  clear: () => void;
  full: boolean;
  /** False when the browser refused storage: the list lasts for this visit only. */
  persistent: boolean;
}

export function useWatchlist(): Watchlist {
  const { config } = useClub();
  const user = config ? (config.user.name ?? 'signed-in user') : null;
  const [state, setState] = useState<{ ids: string[]; persistent: boolean }>({ ids: [], persistent: true });

  useEffect(() => {
    if (user === null) return undefined;
    setState(readWatchlist(user));
    // Keep every star and the list in step: other components in this tab, and other tabs.
    const onChange = (e: Event) => {
      const detail = (e as CustomEvent<{ user: string; ids: string[] }>).detail;
      if (detail?.user === user) setState((s) => ({ ...s, ids: detail.ids }));
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === storageKey(user)) setState(readWatchlist(user));
    };
    window.addEventListener(CHANGED, onChange);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(CHANGED, onChange);
      window.removeEventListener('storage', onStorage);
    };
  }, [user]);

  const save = useCallback((next: string[]) => {
    if (user === null) return;
    const persistent = writeWatchlist(user, next);
    setState({ ids: next, persistent });
  }, [user]);

  const { ids } = state;
  return {
    user,
    ids,
    has: (id) => ids.includes(id),
    toggle: (id) => {
      if (!PLAYER_ID.test(id)) return;
      if (ids.includes(id)) save(ids.filter((x) => x !== id));
      else if (ids.length < MAX_PLAYERS) save([...ids, id]);
    },
    remove: (id) => save(ids.filter((x) => x !== id)),
    clear: () => save([]),
    full: ids.length >= MAX_PLAYERS,
    persistent: state.persistent,
  };
}
