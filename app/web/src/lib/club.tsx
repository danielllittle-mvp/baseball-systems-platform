import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { ApiError, api, type AppConfig, type FranchiseSummary } from './api';
import { useReleaseVersion } from './hooks';

const STORAGE_KEY = 'baseball-ops.home-club';

interface ClubState {
  /** Franchise whose perspective the UI highlights; null shows a league-wide view. */
  homeClub: FranchiseSummary | null;
  franchises: FranchiseSummary[];
  config: AppConfig | null;
  /** 401: not signed in; 403: signed in without the viewer role; null: fine. */
  accessError: 401 | 403 | null;
  setHomeClub: (franchiseId: string | null) => void;
}

const ClubContext = createContext<ClubState>({ homeClub: null, franchises: [], config: null, accessError: null, setHomeClub: () => {} });

function readStored(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null; // storage can be unavailable (privacy modes, embedded previews)
  }
}

/** The viewer picks any of the 30 clubs; the deployment may set a default.  Nothing is hard-coded. */
export function ClubProvider({ children }: { children: ReactNode }) {
  const [franchises, setFranchises] = useState<FranchiseSummary[]>([]);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [accessError, setAccessError] = useState<401 | 403 | null>(null);
  const release = useReleaseVersion(); // reload configuration (including the release id) after a publish
  const [selected, setSelected] = useState<string | null>(readStored());

  useEffect(() => {
    Promise.all([api.config(), api.franchises()])
      .then(([cfg, list]) => {
        setConfig(cfg);
        setFranchises(list);
        setSelected((current) => current ?? cfg.homeFranchiseId);
        setAccessError(null);
      })
      .catch((err: unknown) => {
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) setAccessError(err.status);
        setConfig({ homeFranchiseId: null, assistantEnabled: false, release: null, user: { name: null, roles: [] } });
      });
  }, [release]);

  const setHomeClub = (franchiseId: string | null) => {
    setSelected(franchiseId);
    try {
      if (franchiseId) localStorage.setItem(STORAGE_KEY, franchiseId);
      else localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* selection still applies for this session */
    }
  };

  const homeClub = franchises.find((f) => f.franchiseId === selected) ?? null;
  return (
    <ClubContext.Provider value={{ homeClub, franchises, config, accessError, setHomeClub }}>{children}</ClubContext.Provider>
  );
}

export const useClub = () => useContext(ClubContext);
