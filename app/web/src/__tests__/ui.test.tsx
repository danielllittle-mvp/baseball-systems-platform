import { render } from '@testing-library/react';
import { Card } from '../components/ui';

test('a card can shrink below its content, so a wide table scrolls inside it on a phone', () => {
  // Without min-w-0, a card in a grid grows to its widest table and pushes the page sideways
  // (the Data health page did).  Layout is not computed in tests; this guards the class, and
  // the page widths were checked in a browser at 390 pixels.
  const { container } = render(<Card title="Wide"><table><tbody><tr><td>x</td></tr></tbody></table></Card>);
  expect(container.querySelector('section')!.className).toMatch(/\bmin-w-0\b/);
});
