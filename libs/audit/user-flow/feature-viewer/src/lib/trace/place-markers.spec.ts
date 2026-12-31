import { placeMarkers } from './place-markers';

describe('placeMarkers', () => {
  it('writes the first label to the left and the others to the right', () => {
    expect(
      placeMarkers(
        [
          { label: 'FCP', at: 400 },
          { label: 'LCP', at: 450 },
          { label: 'Load', at: 750 },
        ],
        1000,
      ),
    ).toEqual([
      { label: 'FCP', left: 40, before: true, row: 0 },
      { label: 'LCP', left: 45, before: false, row: 0 },
      { label: 'Load', left: 75, before: false, row: 0 },
    ]);
  });

  it('writes metrics with the same time together, in order of time', () => {
    const placed = placeMarkers(
      [
        { label: 'FCP', at: 129 },
        { label: 'LCP', at: 129 },
        { label: 'Load', at: 118 },
      ],
      190,
    );
    expect(placed.map(({ label, before, row }) => ({ label, before, row }))).toEqual([
      { label: 'Load', before: true, row: 0 },
      { label: 'FCP, LCP', before: true, row: 1 },
    ]);
  });

  it('moves a label that would cover another to the next row', () => {
    const placed = placeMarkers(
      [
        { label: 'FCP', at: 400 },
        { label: 'LCP', at: 450 },
        { label: 'Load', at: 500 },
      ],
      1000,
    );
    expect(placed.map(({ row }) => row)).toEqual([0, 0, 1]);
  });

  it('keeps labels inside the chart', () => {
    const [, load] = placeMarkers(
      [
        { label: 'LCP', at: 100 },
        { label: 'Load', at: 990 },
      ],
      1000,
    );
    expect(load).toMatchObject({ before: true, row: 0 });
  });
});
