import { render, screen } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { vi } from 'vitest';
import { Layout } from '../components/Layout';
import { RouteErrorPage } from '../components/RouteError';
import { routes } from '../routes';

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })));
  vi.spyOn(console, 'error').mockImplementation(() => {}); // React logs the error a page throws
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

test('an unknown address shows a not-found page inside the layout, with the way back', async () => {
  render(<RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/no-such-page'] })} />);
  expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
  expect(screen.getByText('/no-such-page')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Go to the overview' })).toHaveAttribute('href', '/');
  expect(screen.getByRole('link', { name: 'Search for a player' })).toHaveAttribute('href', '/players');
  expect(screen.getByRole('link', { name: 'Leaders' })).toBeInTheDocument(); // the navigation is still there
  expect(screen.queryByText(/Hey developer/)).toBeNull();
});

test('an error while rendering a page is shown inside the layout, with reload and the way back', async () => {
  function Broken(): never { throw new Error('Cannot read properties of undefined'); }
  const router = createMemoryRouter(
    [{ element: <Layout />, children: [{ errorElement: <RouteErrorPage />, children: [{ path: '/', element: <Broken /> }] }] }],
    { initialEntries: ['/'] },
  );
  render(<RouterProvider router={router} />);
  expect(await screen.findByRole('heading', { name: 'Something went wrong on this page' })).toBeInTheDocument();
  expect(screen.getByText('Cannot read properties of undefined')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Reload the page' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Leaders' })).toBeInTheDocument();
});
