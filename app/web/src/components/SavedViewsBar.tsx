import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { MAX_NAME, MAX_VIEWS, cleanName, sameSettings, useSavedViews, viewHref, type ViewPage } from '../lib/savedViews';

/**
 * Open, save and delete named views of a page's settings (season, side, statistic, minimum and
 * so on).  `current` is the page's effective settings, so a view opened from the bare address
 * still saves what is on screen.
 */
export function SavedViewsBar({ page, current }: { page: ViewPage; current: Record<string, string> }) {
  const saved = useSavedViews(page);
  const navigate = useNavigate();
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  if (saved.user === null) return null;
  const active = saved.views.find((v) => sameSettings(page, v.settings, current));

  const submit = () => {
    const result = saved.save(name, current);
    if (result === 'invalid') { setMessage('Give the view a name.'); return; }
    if (result === 'full') { setMessage(`At most ${MAX_VIEWS} views can be saved; delete one first.`); return; }
    setMessage(`${result === 'replaced' ? 'Replaced' : 'Saved'} "${cleanName(name)}".`);
    setNaming(false);
    setName('');
  };

  return (
    <div className="flex flex-wrap items-center gap-2 text-sm" aria-label="Saved views" role="group">
      <label className="flex items-center gap-2 text-slate-600">
        Saved views
        <select className="rounded-md border border-slate-300 bg-white px-2 py-1 text-sm text-slate-900"
          value={active?.name ?? ''} disabled={saved.views.length === 0}
          onChange={(e) => {
            const v = saved.views.find((x) => x.name === e.target.value);
            if (v) { setMessage(null); navigate(viewHref(v)); }
          }}>
          <option value="" disabled>{saved.views.length === 0 ? 'None yet' : 'Open a saved view…'}</option>
          {saved.views.map((v) => <option key={v.name} value={v.name}>{v.name}</option>)}
        </select>
      </label>
      {active && (
        <button type="button" className="rounded border bg-white px-2 py-1 text-slate-700 hover:bg-slate-50"
          onClick={() => { saved.remove(active.name); setMessage(`Deleted "${active.name}".`); }}
          aria-label={`Delete saved view ${active.name}`}>Delete</button>
      )}
      {naming ? (
        <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <input aria-label="View name" autoFocus maxLength={MAX_NAME} value={name} onChange={(e) => setName(e.target.value)}
            placeholder="e.g. 2025 OPS, 300 PA" className="w-48 rounded-md border border-slate-300 px-2 py-1" />
          <button type="submit" className="rounded bg-field px-2 py-1 text-white">Save</button>
          <button type="button" className="rounded border bg-white px-2 py-1" onClick={() => { setNaming(false); setName(''); }}>Cancel</button>
        </form>
      ) : (
        <button type="button" className="rounded border bg-white px-2 py-1 text-slate-700 hover:bg-slate-50"
          onClick={() => { setNaming(true); setMessage(null); setName(active?.name ?? ''); }}>Save this view</button>
      )}
      <span role="status" className="text-xs text-slate-500">
        {message ?? ''}
        {!saved.persistent && ' This browser is not keeping data, so saved views last for this visit only.'}
      </span>
    </div>
  );
}
