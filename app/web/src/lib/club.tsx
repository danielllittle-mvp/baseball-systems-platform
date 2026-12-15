import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, type AppConfig, type FranchiseSummary } from './api';

const STORAGE_KEY = 'baseball-ops.home-club';

interface ClubState {
  /** Franchise whose perspective the UI highlights; null shows a league-wide view. */
  homeClub: FranchiseSummary | null;
  franchises: FranchiseSummary[];
  config: AppConfig | null;
  setHomeClub: (franchiseId: string | null) => void;
}

const ClubContext = createContext<ClubState>({ homeClub: null, franchises: [], config: null, setHomeClub: () => {} });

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
  const [selected, setSelected] = useState<string | null>(readStored());

  useEffect(() => {
    Promise.all([api.config(), api.franchises()])
      .then(([cfg, list]) => {
        setConfig(cfg);
        setFranchises(list);
        setSelected((current) => current ?? cfg.homeFranchiseId);
      })
      .catch(() => setConfig({ homeFranchiseId: null, assistantEnabled: false }));
  }, []);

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
  return <ClubContext.Provider value={{ homeClub, franchises, config, setHomeClub }}>{children}</ClubContext.Provider>;
}

export const useClub = () => useContext(ClubContext);
