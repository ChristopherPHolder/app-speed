import type { Meta, StoryObj } from '@storybook/angular';

import { TraceReportComponent } from './trace-report.component';
import { phoneScreenshots, traceReportFixture } from './trace-report.fixture';

const meta: Meta<TraceReportComponent> = {
  title: 'Patterns/Viewer /Trace',
  component: TraceReportComponent,
  parameters: { layout: 'padded' },
  args: { report: traceReportFixture },
};

export default meta;
type Story = StoryObj<TraceReportComponent>;

/** A page load, with the flame chart at its longest task. */
export const PageLoad: Story = {};

/** Pictures of a phone are narrow, so more of them fit. */
export const PhonePage: Story = {
  args: { report: { ...traceReportFixture, screenshots: phoneScreenshots } },
};

/** A page that loads so fast that its metrics are almost at the same time. */
export const FastPage: Story = {
  args: {
    report: {
      ...traceReportFixture,
      markers: [
        { label: 'FCP', at: 1290 },
        { label: 'LCP', at: 1290 },
        { label: 'Load', at: 1180 },
      ],
    },
  },
};

/** A trace of a click that loads nothing. */
export const Interaction: Story = {
  args: {
    report: {
      ...traceReportFixture,
      metrics: [
        { name: 'INP', value: 312, status: 'warn' },
        { name: 'CLS', value: 0, status: 'pass' },
      ],
      markers: [],
      screenshots: [],
      requests: [],
    },
  },
};
