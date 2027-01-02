import type { Meta, StoryObj } from '@storybook/angular';

import { TrendChartComponent } from './trend-chart.component';
import type { TrendChartPoint } from './trend-chart.types';

const HOUR = 3_600_000;
const start = new Date(2026, 8, 7, 6).getTime();
const series = (values: ReadonlyArray<number | null>, spread: number, hours = 6): ReadonlyArray<TrendChartPoint> =>
  values.map((value, index) => {
    const at = start + index * hours * HOUR;
    if (value === null) return { id: `${index}`, at, value, failed: true };
    return {
      id: `${index}`,
      at,
      value,
      low: value - spread * (0.3 + ((index * 7) % 9) / 9),
      high: value + spread * (0.3 + ((index * 5) % 11) / 11),
    };
  });
const interaction = series(
  [
    112,
    118,
    109,
    115,
    121,
    113,
    117,
    110,
    116,
    119,
    112,
    114,
    108,
    118,
    null,
    115,
    111,
    120,
    114,
    117,
    113,
    116,
    110,
    118,
    115,
    112,
    181,
    188,
  ],
  12,
);

const meta: Meta<TrendChartComponent> = {
  title: 'Components/Trend chart',
  component: TrendChartComponent,
  args: {
    label: 'INP of Open cart',
    points: interaction,
    range: { low: 90, high: 140 },
    markers: [{ at: start + 75 * HOUR, label: 'Lighthouse 13.6' }],
    format: (value: number) => `${Math.round(value)} ms`,
    valueLabel: 'Median',
    spreadLabel: 'Lowest to highest run',
    failureLabel: 'Failed check',
  },
  parameters: {
    layout: 'padded',
    docs: {
      description: {
        component:
          'One value over time with the spread of its measurements, its usual range and markers for what may have ' +
          'caused a change. Gaps are never bridged. Hover previews a point, a click or the arrow keys select it. ' +
          'Use `compact` inside a tile that names the value itself.',
      },
    },
  },
};

export default meta;
type Story = StoryObj<TrendChartComponent>;

export const Default: Story = {};

/** A fixed scale, for scores from 0 to 100. */
export const Score: Story = {
  args: {
    label: 'Performance of Open shop',
    points: series([71, 70, 72, 69, 73, 71, 70, 72, 71, 70, 71, 73], 2),
    range: { low: 68, high: 75 },
    max: 100,
    markers: [],
    format: (value: number) => `${Math.round(value)}`,
  },
};

/** Ninety days of hourly checks. The dots merge into the line. */
export const Dense: Story = {
  args: {
    points: series(
      Array.from({ length: 2160 }, (_, index) => 115 + 9 * Math.sin(index / 40) + ((index * 13) % 7)),
      8,
      1,
    ),
    markers: [
      { at: start + 400 * HOUR, label: 'Lighthouse 13.6' },
      { at: start + 1300 * HOUR, label: 'Chrome 152' },
    ],
  },
};

/** The first value. There is no usual range to compare it with. */
export const FirstValue: Story = { args: { points: interaction.slice(0, 1), range: null, markers: [] } };

export const Compact: Story = {
  args: { compact: true },
  render: (args) => ({
    props: args,
    template: `<div style="width: 200px"><ui-trend-chart compact [label]="label" [points]="points" [range]="range" /></div>`,
  }),
};
