import { axisTicks, fileName, formatBytes, formatDuration } from './trace-format';

it.each([
  [0.123, '0.12 ms'],
  [25.93, '25.9 ms'],
  [138.4, '138 ms'],
  [2118, '2.12 s'],
])('formats a duration of %d ms', (ms, expected) => {
  expect(formatDuration(ms)).toBe(expected);
});

it.each([
  [900, '900 B'],
  [24_300, '24 kB'],
  [3_100_000, '3.1 MB'],
])('formats %d bytes', (bytes, expected) => {
  expect(formatBytes(bytes)).toBe(expected);
});

it.each([
  ['https://shop.example/js/app.js?v=1', 'app.js'],
  ['https://shop.example/', 'shop.example'],
  ['https://shop.example/a%20b.png', 'a b.png'],
  ['https://shop.example/100%', '100%'],
])('names %s', (url, expected) => {
  expect(fileName(url)).toBe(expected);
});

describe('axisTicks', () => {
  it('uses round times in the unit of the range', () => {
    expect(axisTicks(0, 2850, 6).map(({ label }) => label)).toEqual([
      '0 s',
      '0.5 s',
      '1.0 s',
      '1.5 s',
      '2.0 s',
      '2.5 s',
    ]);
    expect(axisTicks(2058.7, 2086.7, 6).map(({ label }) => label)).toEqual([
      '2060 ms',
      '2065 ms',
      '2070 ms',
      '2075 ms',
      '2080 ms',
    ]);
    expect(axisTicks(1.02, 1.52, 5).map(({ label }) => label)).toEqual(['1.1 ms', '1.2 ms', '1.3 ms', '1.4 ms']);
  });
});
