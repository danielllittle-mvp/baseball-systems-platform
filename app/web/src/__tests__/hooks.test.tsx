import { act, renderHook, waitFor } from '@testing-library/react';
import { useAsync } from '../lib/hooks';

/** A promise the test resolves by hand, to deliver responses out of order. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

test('rapid searches show the latest results even when an older response arrives last', async () => {
  const responses: Record<string, ReturnType<typeof deferred<string[]>>> = {
    hend: deferred<string[]>(),
    henderson: deferred<string[]>(),
  };
  const { result, rerender } = renderHook(({ q }) => useAsync(() => responses[q]!.promise, [q]), {
    initialProps: { q: 'hend' },
  });
  rerender({ q: 'henderson' }); // the user keeps typing before the first search returns

  await act(async () => responses.henderson!.resolve(['Gunnar Henderson', 'Logan Henderson']));
  await waitFor(() => expect(result.current.data).toEqual(['Gunnar Henderson', 'Logan Henderson']));

  await act(async () => responses.hend!.resolve(['Rickey Henderson', 'Dave Henderson', 'Steve Hendrickson']));
  expect(result.current.data).toEqual(['Gunnar Henderson', 'Logan Henderson']); // the stale response is ignored
});
