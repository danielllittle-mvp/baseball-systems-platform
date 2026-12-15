import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider, createBrowserRouter } from 'react-router-dom';
import { Layout } from './components/Layout';
import { ClubProvider } from './lib/club';
import { AskPage } from './pages/AskPage';
import { ClubsPage } from './pages/ClubsPage';
import { ComparePage } from './pages/ComparePage';
import './index.css';
import { DataHealthPage } from './pages/DataHealthPage';
import { FranchisePage } from './pages/FranchisePage';
import { LeadersPage } from './pages/LeadersPage';
import { OverviewPage } from './pages/OverviewPage';
import { PlayerPage } from './pages/PlayerPage';
import { PlayersPage } from './pages/PlayersPage';
import { StandingsPage } from './pages/StandingsPage';
import { TeamPage } from './pages/TeamPage';
import { WatchlistPage } from './pages/WatchlistPage';

const router = createBrowserRouter([
  {
    element: <Layout />,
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
      { path: '/data-health', element: <DataHealthPage /> },
    ],
  },
]);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ClubProvider>
      <RouterProvider router={router} />
    </ClubProvider>
  </StrictMode>,
);
