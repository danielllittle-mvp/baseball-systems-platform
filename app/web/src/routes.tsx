import type { RouteObject } from 'react-router-dom';
import { Layout } from './components/Layout';
import { NotFoundPage, RouteErrorPage } from './components/RouteError';
import { AskPage } from './pages/AskPage';
import { ClubsPage } from './pages/ClubsPage';
import { ComparePage } from './pages/ComparePage';
import { DataHealthPage } from './pages/DataHealthPage';
import { FranchisePage } from './pages/FranchisePage';
import { LeadersPage } from './pages/LeadersPage';
import { MoversPage } from './pages/MoversPage';
import { OverviewPage } from './pages/OverviewPage';
import { PlayerPage } from './pages/PlayerPage';
import { PlayersPage } from './pages/PlayersPage';
import { StandingsPage } from './pages/StandingsPage';
import { TeamPage } from './pages/TeamPage';
import { WatchlistPage } from './pages/WatchlistPage';

/**
 * The application's routes.  Pages sit in a pathless route with its own error element, so an
 * unknown address or an error while rendering a page is shown inside the layout, with the
 * header and navigation still available.  The outer error element covers a failure of the
 * layout itself.
 */
export const routes: RouteObject[] = [
  {
    element: <Layout />,
    errorElement: <RouteErrorPage />,
    children: [
      {
        errorElement: <RouteErrorPage />,
        children: [
          { path: '/', element: <OverviewPage /> },
          { path: '/players', element: <PlayersPage /> },
          { path: '/players/compare', element: <ComparePage /> },
          { path: '/players/:playerId', element: <PlayerPage /> },
          { path: '/watchlist', element: <WatchlistPage /> },
          { path: '/standings', element: <StandingsPage /> },
          { path: '/franchises', element: <ClubsPage /> },
          { path: '/franchises/:franchiseId', element: <FranchisePage /> },
          { path: '/ask', element: <AskPage /> },
          { path: '/teams/:teamId/:season', element: <TeamPage /> },
          { path: '/leaders', element: <LeadersPage /> },
          { path: '/movers', element: <MoversPage /> },
          { path: '/data-health', element: <DataHealthPage /> },
          { path: '*', element: <NotFoundPage /> },
        ],
      },
    ],
  },
];
