import { measurementTypes } from './measurement';

describe('measurementTypes', () => {
  it('derives one type from any number of Lighthouse steps', () => {
    expect(
      measurementTypes([
        { type: 'customStep', step: 'startNavigation' },
        { type: 'navigate', url: 'https://example.com' },
        { type: 'customStep', step: 'endNavigation' },
        { type: 'customStep', step: 'snapshot' },
      ]),
    ).toEqual(['lighthouse']);
  });

  it('ignores steps that do not measure anything', () => {
    expect(measurementTypes([{ type: 'navigate', url: 'https://example.com' }])).toEqual([]);
  });
});
