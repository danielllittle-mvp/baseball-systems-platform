import { Link } from 'react-router-dom';
import { Card, Loading } from '../components/ui';
import { useClub } from '../lib/club';

export function ClubsPage() {
  const { franchises, setHomeClub } = useClub();
  if (franchises.length === 0) return <Loading />;
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold text-slate-900">Clubs</h1>
      <p className="text-sm text-slate-600">Pick a club to view its history, or set it as your club to highlight it across the app.</p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {franchises.map((f) => (
          <Card key={f.franchiseId}>
            <div className="flex items-start justify-between gap-2">
              <div>
                <Link className="font-medium text-field hover:underline" to={`/franchises/${f.franchiseId}`}>{f.franchiseName}</Link>
                <div className="text-xs text-slate-500">
                  {f.firstSeason}–{f.lastSeason} · {f.worldSeriesTitles} titles · {f.pennants} pennants
                </div>
              </div>
              <button type="button" className="rounded border px-2 py-0.5 text-xs hover:border-field"
                onClick={() => setHomeClub(f.franchiseId)}>Set as my club</button>
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}
