import { innings, pythag, rate, record, signed } from '../lib/format';

test('baseball-style formatting', () => {
  expect(rate(0.3125)).toBe('.313');
  expect(rate(1.05)).toBe('1.050');
  expect(rate(null)).toBe('—');
  expect(signed(12)).toBe('+12');
  expect(record(93, 69)).toBe('93–69');
});

test('innings use baseball notation: the digit after the point counts outs', () => {
  expect(innings(18)).toBe('6.0');
  expect(innings(19)).toBe('6.1');
  expect(innings(20)).toBe('6.2');
  expect(innings(21)).toBe('7.0');
  expect(innings(0)).toBe('0.0');
  expect(innings(null)).toBe('—');
});

test('signed numbers use a true minus sign, and zero has no sign', () => {
  expect(signed(-6)).toBe('−6');
  expect(signed(0)).toBe('0');
  expect(signed(77)).toBe('+77');
});

test('Pythagorean wins always show one decimal, so a column lines up', () => {
  expect(pythag(73)).toBe('73.0');
  expect(pythag(80.3)).toBe('80.3');
  expect(pythag(null)).toBe('—');
});
