import { NavLink, Outlet } from 'react-router-dom';
import { can } from '../lib/api';
import { useClub } from '../lib/club';
import { useWatchlist } from '../lib/watchlist';

// Where the sign-in proxy starts a sign-in (Azure Container Apps authentication by default).
const SIGN_IN_URL = import.meta.env.VITE_SIGN_IN_URL ?? '/.auth/login/aad?post_login_redirect_uri=/';

export function Layout() {
  const { homeClub, franchises, config, accessError, setHomeClub } = useClub();
  const watchlist = useWatchlist();
  const links = [
    { to: '/', label: 'Overview', end: true },
    { to: '/players', label: 'Players' },
    { to: '/watchlist', label: 'Watchlist' },
    { to: '/standings', label: 'Standings' },
    { to: homeClub ? `/franchises/${homeClub.franchiseId}` : '/franchises', label: homeClub ? 'My club' : 'Clubs' },
    { to: '/leaders', label: 'Leaders' },
    { to: '/movers', label: 'Movers' },
    ...(can(config, 'assistant') ? [{ to: '/ask', label: 'Ask the data' }] : []),
    ...(can(config, 'ops') ? [{ to: '/data-health', label: 'Data health' }] : []),
  ];

  return (
    <div className="min-h-screen">
      <header className="bg-field text-white print:hidden">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
          <div>
            <div className="text-sm font-semibold tracking-wide">Baseball Systems Platform</div>
            <div className="text-xs text-white/70">SQL Server to Snowflake · bronze / silver / gold</div>
          </div>
          <nav className="flex flex-wrap gap-1">
            {links.map((l) => (
              <NavLink
                key={l.label}
                to={l.to}
                end={l.end}
                className={({ isActive }) =>
                  `rounded px-3 py-1.5 text-sm ${isActive ? 'bg-gold font-semibold text-field' : 'text-white/85 hover:bg-white/10'}`
                }
              >
                {l.label}
                {l.to === '/watchlist' && watchlist.ids.length > 0 && (
                  <span className="num ml-1 rounded-full bg-white/20 px-1.5 text-xs" aria-label={`${watchlist.ids.length} players`}>{watchlist.ids.length}</span>
                )}
                {l.to === '/ask' && config && !config.assistantEnabled ? ' (off)' : ''}
              </NavLink>
            ))}
          </nav>
          <label className="ml-auto flex items-center gap-2 text-xs text-white/80">
            Club
            <select
              aria-label="Home club"
              className="rounded bg-white/10 px-2 py-1 text-sm text-white"
              value={homeClub?.franchiseId ?? ''}
              onChange={(e) => setHomeClub(e.target.value || null)}
            >
              <option value="" className="text-slate-900">League-wide</option>
              {franchises.map((f) => (
                <option key={f.franchiseId} value={f.franchiseId} className="text-slate-900">{f.franchiseName}</option>
              ))}
            </select>
          </label>
          {config?.user.name && <span className="text-xs text-white/80" title={config.user.roles.join(', ')}>{config.user.name}</span>}
        </div>
      </header>
      <main className="mx-auto max-w-7xl px-4 py-6 print:max-w-none print:p-0">
        {accessError === 401 ? (
          <div role="alert" className="rounded border border-amber-300 bg-amber-50 p-4 text-sm">
            Sign-in is required.  <a className="font-semibold text-field underline" href={SIGN_IN_URL}>Sign in</a> with your
            organization account to continue.
          </div>
        ) : accessError === 403 ? (
          <div role="alert" className="rounded border border-amber-300 bg-amber-50 p-4 text-sm">
            Your account is signed in but does not have access to this application.  Ask an administrator for the viewer role.
          </div>
        ) : (
          <Outlet />
        )}
      </main>
      <footer className="mx-auto max-w-7xl px-4 pb-8 text-xs text-slate-500 print:hidden">
        Data: Lahman Baseball Database and Chadwick Bureau register (public).  Scouting reports are synthetic demonstration
        data.  Not affiliated with any club.
      </footer>
    </div>
  );
}
