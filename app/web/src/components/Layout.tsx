import { NavLink, Outlet } from 'react-router-dom';
import { useClub } from '../lib/club';

export function Layout() {
  const { homeClub, franchises, config, setHomeClub } = useClub();
  const links = [
    { to: '/', label: 'Overview', end: true },
    { to: '/players', label: 'Players' },
    { to: '/standings', label: 'Standings' },
    { to: homeClub ? `/franchises/${homeClub.franchiseId}` : '/franchises', label: homeClub ? 'My club' : 'Clubs' },
    { to: '/leaders', label: 'Leaders' },
    { to: '/ask', label: 'Ask the data' },
    { to: '/data-health', label: 'Data health' },
  ];

  return (
    <div className="min-h-screen">
      <header className="bg-field text-white">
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
        </div>
      </header>
      <main className="mx-auto max-w-7xl px-4 py-6">
        <Outlet />
      </main>
      <footer className="mx-auto max-w-7xl px-4 pb-8 text-xs text-slate-500">
        Data: Lahman Baseball Database and Chadwick Bureau register (public).  Scouting reports are synthetic demonstration
        data.  Not affiliated with any club.
      </footer>
    </div>
  );
}
