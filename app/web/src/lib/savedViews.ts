/**
 * Saved research views: named leaderboard and movers configurations, kept in this browser's
 * local storage like the watchlist.
 *
 * - Settings only: a view stores its name, the page and that page's address settings (season,
 *   side, statistic, minimum, ...).  No statistics or player data are stored.
 * - Per user: the storage key carries the signed-in user's name.  Before the user is known,
 *   nothing is read or written.
 * - Stored data is validated on every read: unknown pages, unknown settings and malformed
 *   values are dropped, so a damaged entry can never inject anything into the address.
 * - Browser-local: not shared across devices or with colleagues.  When storage is refused,
 *   views last for the visit and the page says so.
 */
import { useCallback, useEffect, useState } from 'react';
import { useClub } from './club';

export type ViewPage = 'leaders' | 'movers';

/** The address settings each page understands; nothing else is stored. */
export const VIEW_SETTINGS: Record<ViewPage, string[]> = {
  leaders: ['season', 'side', 'stat', 'min', 'view'],
  movers: ['side', 'season', 'stat', 'direction', 'min'],
};

export const MAX_VIEWS = 30;
export const MAX_NAME = 60;
const VALUE = /^[a-z0-9.-]{1,20}$/i;

export interface SavedView { name: string; page: ViewPage; settings: Record<string, string> }

export const viewsKey = (user: string) => `bsp.views.v1:${user}`;
const CHANGED = 'bsp-views-changed';

/** Keep only the settings the page understands, with well-formed values. */
export function cleanSettings(page: ViewPage, settings: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of VIEW_SETTINGS[page]) {
    const v = settings[key];
    if (typeof v === 'string' && VALUE.test(v)) out[key] = v;
  }
  return out;
}

export const cleanName = (name: string) => name.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);

function parse(raw: string | null): SavedView[] {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw) as unknown;
    if (!Array.isArray(value)) return [];
    const views: SavedView[] = [];
    for (const v of value as Record<string, unknown>[]) {
      if (!v || typeof v !== 'object' || typeof v.name !== 'string') continue;
      const page = v.page;
      if (page !== 'leaders' && page !== 'movers') continue;
      const name = cleanName(v.name);
      if (!name || views.some((x) => x.page === page && x.name === name)) continue;
      const settings = cleanSettings(page, (v.settings ?? {}) as Record<string, unknown>);
      views.push({ name, page, settings });
    }
    return views.slice(0, MAX_VIEWS);
  } catch {
    return []; // damaged or foreign data is ignored, never trusted
  }
}

function read(user: string): { views: SavedView[]; persistent: boolean } {
  try {
    return { views: parse(window.localStorage.getItem(viewsKey(user))), persistent: true };
  } catch {
    return { views: [], persistent: false };
  }
}

function write(user: string, views: SavedView[]): boolean {
  try {
    window.localStorage.setItem(viewsKey(user), JSON.stringify(views));
    return true;
  } catch {
    return false;
  } finally {
    window.dispatchEvent(new CustomEvent(CHANGED, { detail: { user, views } }));
  }
}

/** The address of a saved view. */
export const viewHref = (v: SavedView) => `/${v.page}?${new URLSearchParams(v.settings).toString()}`;

/** True when two sets of settings describe the same view. */
export const sameSettings = (page: ViewPage, a: Record<string, string>, b: Record<string, string>) =>
  VIEW_SETTINGS[page].every((k) => (a[k] ?? '') === (b[k] ?? ''));

export interface SavedViews {
  user: string | null;
  /** The views saved for this page, in the order they were saved. */
  views: SavedView[];
  /** Save the settings under a name; a view of the same name on this page is replaced. */
  save: (name: string, settings: Record<string, string>) => 'saved' | 'replaced' | 'full' | 'invalid';
  remove: (name: string) => void;
  persistent: boolean;
}

export function useSavedViews(page: ViewPage): SavedViews {
  const { config } = useClub();
  const user = config ? (config.user.name ?? 'signed-in user') : null;
  const [state, setState] = useState<{ views: SavedView[]; persistent: boolean }>({ views: [], persistent: true });

  useEffect(() => {
    if (user === null) return undefined;
    setState(read(user));
    const onChange = (e: Event) => {
      const detail = (e as CustomEvent<{ user: string; views: SavedView[] }>).detail;
      if (detail?.user === user) setState((s) => ({ ...s, views: detail.views }));
    };
    const onStorage = (e: StorageEvent) => { if (e.key === viewsKey(user)) setState(read(user)); };
    window.addEventListener(CHANGED, onChange);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(CHANGED, onChange);
      window.removeEventListener('storage', onStorage);
    };
  }, [user]);

  const store = useCallback((next: SavedView[]) => {
    if (user === null) return;
    setState({ views: next, persistent: write(user, next) });
  }, [user]);

  const all = state.views;
  return {
    user,
    views: all.filter((v) => v.page === page),
    save: (rawName, settings) => {
      const name = cleanName(rawName);
      if (user === null || !name) return 'invalid';
      const view: SavedView = { name, page, settings: cleanSettings(page, settings) };
      const at = all.findIndex((v) => v.page === page && v.name === name);
      if (at >= 0) { store(all.map((v, i) => (i === at ? view : v))); return 'replaced'; }
      if (all.length >= MAX_VIEWS) return 'full';
      store([...all, view]);
      return 'saved';
    },
    remove: (name) => store(all.filter((v) => !(v.page === page && v.name === name))),
    persistent: state.persistent,
  };
}
