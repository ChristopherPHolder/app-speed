import { withoutFiles } from './measurement';

it('leaves the report out of a Lighthouse result', () => {
  expect(withoutFiles({ type: 'lighthouse', flowResult: { steps: [] }, reportHtml: '<h1>Report</h1>' })).toEqual({
    type: 'lighthouse',
    flowResult: { steps: [] },
  });
});
