import type { TraceScreenshot } from './trace-report';

/** How wide a picture should be, and how many there are at least when there is no room for that. */
const PORTRAIT = { width: 56, atLeast: 6 };
const LANDSCAPE = { width: 104, atLeast: 4 };

/** How many pictures of a page with this shape (width / height) fit beside each other. */
export const countPictures = (available: number, shape: number): number => {
  const { width, atLeast } = shape < 1 ? PORTRAIT : LANDSCAPE;
  return Math.max(atLeast, Math.floor(available / width));
};

/** Divides the time axis into equal parts and shows the page as it was at the end of each. */
export const fillFilmstrip = (
  screenshots: ReadonlyArray<TraceScreenshot>,
  endMs: number,
  count: number,
): TraceScreenshot[] =>
  Array.from({ length: count }, (_, index) => ((index + 1) * endMs) / count).flatMap((at) => {
    const shot = screenshots.findLast((candidate) => candidate.at <= at) ?? screenshots[0];
    return shot ? [{ at, src: shot.src }] : [];
  });
