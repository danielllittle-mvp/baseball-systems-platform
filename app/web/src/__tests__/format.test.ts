import { rate, record, signed } from '../lib/format';

test('baseball-style formatting', () => {
  expect(rate(0.3125)).toBe('.313');
  expect(rate(1.05)).toBe('1.050');
  expect(rate(null)).toBe('—');
  expect(signed(12)).toBe('+12');
  expect(record(93, 69)).toBe('93–69');
});
