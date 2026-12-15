import { RELEASE_EVENT, api } from '../lib/api';

function respondWith(release: string) {
  globalThis.fetch = vi.fn(async () =>
    new Response(JSON.stringify([2025]), { status: 200, headers: { 'X-Gold-Release': release } }),
  ) as typeof fetch;
}

test('pages are told to reload when responses come from a newer GOLD release', async () => {
  const seen = vi.fn();
  window.addEventListener(RELEASE_EVENT, seen);
  respondWith('20261214T060000');
  await api.seasons();
  await api.seasons();
  expect(seen).not.toHaveBeenCalled(); // first release seen, then the same release
  respondWith('20261214T133000');
  await api.seasons();
  expect(seen).toHaveBeenCalledTimes(1); // a publish happened: reload everything on screen
  await api.seasons();
  expect(seen).toHaveBeenCalledTimes(1);
  window.removeEventListener(RELEASE_EVENT, seen);
});
