import { fireEvent, render, screen, within } from '@testing-library/react';
import { DataTable } from '../components/DataTable';

const rows = [
  { id: 'a', name: 'Alpha', avg: 0.301 },
  { id: 'b', name: 'Bravo', avg: null },
  { id: 'c', name: 'Charlie', avg: 0.275 },
];

test('sorts by a column and keeps nulls last in both directions', () => {
  render(
    <DataTable rows={rows} rowKey={(r) => r.id}
      columns={[{ key: 'name', header: 'Name', value: (r) => r.name }, { key: 'avg', header: 'AVG', value: (r) => r.avg }]} />,
  );
  const names = () => screen.getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[0]!.textContent);
  fireEvent.click(screen.getByRole('button', { name: 'AVG' }));
  expect(names()).toEqual(['Alpha', 'Charlie', 'Bravo']);
  fireEvent.click(screen.getByRole('button', { name: /AVG/ }));
  expect(names()).toEqual(['Charlie', 'Alpha', 'Bravo']);
});
