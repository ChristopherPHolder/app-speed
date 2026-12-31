import type { TraceMarker } from './trace-report';

type PlacedMarker = {
  readonly label: string;
  /** Position of the line, in percent of the axis. */
  readonly left: number;
  /** The label is written to the left of its line. */
  readonly before: boolean;
  readonly row: number;
};

/** The width of a label in percent of the axis on a phone, where it takes the most room. */
const LABEL_WIDTH = 20;
/** Closer lines than this look like one. */
const SAME_LINE = 0.5;

/** Places the labels of markers, which are often close together, so that none covers another. */
export const placeMarkers = (markers: ReadonlyArray<TraceMarker>, endMs: number): ReadonlyArray<PlacedMarker> => {
  const lines: Array<{ labels: string[]; left: number }> = [];
  for (const { label, at } of [...markers].sort((a, b) => a.at - b.at)) {
    const left = Math.min(100, (at / endMs) * 100);
    const previous = lines.at(-1);
    if (previous && left - previous.left < SAME_LINE) previous.labels.push(label);
    else lines.push({ labels: [label], left });
  }

  /** Where the last label of each row ends. */
  const rowEnds: number[] = [];
  return lines.map(({ labels, left }, index) => {
    const width = LABEL_WIDTH * labels.length;
    // The first label goes to the left, which leaves room for the next one.
    const before = index === 0 || left + width > 100;
    const start = before ? left - width : left;
    const free = rowEnds.findIndex((end) => end <= start);
    const row = free === -1 ? rowEnds.length : free;
    rowEnds[row] = start + width;
    return { label: labels.join(', '), left, before, row };
  });
};
