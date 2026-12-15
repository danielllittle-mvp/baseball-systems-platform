import { Link, isRouteErrorResponse, useLocation, useRouteError } from 'react-router-dom';

const linkClass = 'rounded border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:border-field hover:text-field';

/** An address with no page: said plainly, with the way back. */
export function NotFoundPage() {
  const { pathname } = useLocation();
  return (
    <div className="mx-auto max-w-xl space-y-4 py-10 text-center">
      <h1 className="text-2xl font-semibold text-slate-900">Page not found</h1>
      <p className="text-sm text-slate-600">
        There is no page at <code className="rounded bg-slate-100 px-1">{pathname}</code>.  The link may be out of date, or the
        address mistyped.
      </p>
      <div className="flex justify-center gap-3">
        <Link to="/" className={linkClass}>Go to the overview</Link>
        <Link to="/players" className={linkClass}>Search for a player</Link>
      </div>
    </div>
  );
}

/** An error while rendering a page.  Shown inside the layout when the layout itself is fine. */
export function RouteErrorPage() {
  const error = useRouteError();
  if (isRouteErrorResponse(error) && error.status === 404) return <NotFoundPage />;
  const message = error instanceof Error ? error.message : isRouteErrorResponse(error) ? error.statusText : String(error);
  return (
    <div role="alert" className="mx-auto max-w-xl space-y-4 py-10 text-center">
      <h1 className="text-2xl font-semibold text-slate-900">Something went wrong on this page</h1>
      <p className="text-sm text-slate-600">The page could not be shown.  Reloading usually helps; if it does not, report the message below.</p>
      <p className="rounded bg-slate-100 px-3 py-2 font-mono text-xs text-slate-700">{message}</p>
      <div className="flex justify-center gap-3">
        <button type="button" className={linkClass} onClick={() => window.location.reload()}>Reload the page</button>
        <Link to="/" className={linkClass}>Go to the overview</Link>
      </div>
    </div>
  );
}
