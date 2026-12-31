import { measurementTypes, withoutFiles } from './measurement';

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

  it('orders the types by their first step', () => {
    expect(
      measurementTypes([
        { type: 'customStep', step: 'startTrace', name: 'Home' },
        { type: 'customStep', step: 'stopTrace' },
        { type: 'customStep', step: 'snapshot' },
        { type: 'customStep', step: 'startTrace' },
        { type: 'customStep', step: 'stopTrace' },
      ]),
    ).toEqual(['trace', 'lighthouse']);
  });

  it('ignores steps that do not measure anything', () => {
    expect(measurementTypes([{ type: 'navigate', url: 'https://example.com' }])).toEqual([]);
  });
});

it('leaves the report out of a Lighthouse result', () => {
  expect(withoutFiles({ type: 'lighthouse', flowResult: { steps: [] }, reportHtml: '<h1>Report</h1>' })).toEqual({
    type: 'lighthouse',
    flowResult: { steps: [] },
  });
});
