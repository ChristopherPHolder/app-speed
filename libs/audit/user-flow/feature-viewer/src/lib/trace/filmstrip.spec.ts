import { countPictures, fillFilmstrip } from './filmstrip';

describe('filmstrip', () => {
  it('shows more pictures when there is more room, and more of a narrow page', () => {
    const phone = 250 / 498;
    const desktop = 500 / 312;
    expect(countPictures(900, phone)).toBe(16);
    expect(countPictures(900, desktop)).toBe(8);
    expect(countPictures(230, phone)).toBe(6);
    expect(countPictures(230, desktop)).toBe(4);
  });

  it('shows the page at the end of each part of the axis', () => {
    const screenshots = [
      { at: 10, src: 'first' },
      { at: 45, src: 'second' },
      { at: 49, src: 'third' },
      { at: 100, src: 'last' },
    ];
    expect(fillFilmstrip(screenshots, 100, 4)).toEqual([
      { at: 25, src: 'first' },
      { at: 50, src: 'third' },
      { at: 75, src: 'third' },
      { at: 100, src: 'last' },
    ]);
  });

  it('starts with the first picture when nothing was recorded before it', () => {
    expect(fillFilmstrip([{ at: 80, src: 'late' }], 100, 2).map(({ src }) => src)).toEqual(['late', 'late']);
    expect(fillFilmstrip([], 100, 2)).toEqual([]);
  });
});
