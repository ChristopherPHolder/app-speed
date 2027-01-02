import type { Meta, StoryObj } from '@storybook/angular';
import { AuditHistoryTableComponent } from './audit-history-table.component';
import { AuditRunSummary, DEFAULT_AUDIT_RUN_FILTER } from '../api/audit-history.models';

const sampleRuns: ReadonlyArray<AuditRunSummary> = [
  {
    kind: 'user-flow',
    auditId: 'audit-001',
    measurementTypes: ['lighthouse'],
    title: 'Homepage performance audit',
    status: 'SCHEDULED',
    resultStatus: null,
    queuePosition: 1,
    createdAt: '2026-03-07T08:00:00.000Z',
    startedAt: null,
    completedAt: null,
    durationMs: null,
  },
  {
    kind: 'user-flow',
    auditId: 'audit-002',
    measurementTypes: ['trace'],
    title: 'Checkout flow trace',
    status: 'IN_PROGRESS',
    resultStatus: null,
    queuePosition: null,
    createdAt: '2026-03-07T07:42:00.000Z',
    startedAt: '2026-03-07T07:45:00.000Z',
    completedAt: null,
    durationMs: null,
  },
  {
    kind: 'user-flow',
    auditId: 'audit-003',
    measurementTypes: ['trace'],
    title: 'Search journey trace',
    status: 'COMPLETE',
    resultStatus: 'SUCCESS',
    queuePosition: null,
    createdAt: '2026-03-07T06:30:00.000Z',
    startedAt: '2026-03-07T06:32:00.000Z',
    completedAt: '2026-03-07T06:33:18.000Z',
    durationMs: 78000,
  },
];

const meta: Meta<AuditHistoryTableComponent> = {
  title: 'Patterns/Audit History/Table',
  component: AuditHistoryTableComponent,
  args: {
    runs: sampleRuns,
    loading: false,
    errorMessage: null,
    activeStatuses: [...DEFAULT_AUDIT_RUN_FILTER],
    hasPreviousPage: false,
    hasNextPage: true,
  },
  parameters: {
    layout: 'padded',
  },
};

export default meta;
type Story = StoryObj<AuditHistoryTableComponent>;

export const Default: Story = {};

/** Only audits that record traces. */
export const TracesOnly: Story = {
  args: { runs: sampleRuns.slice(1), measurementType: 'trace', hasNextPage: false },
};

export const Loading: Story = {
  args: {
    loading: true,
  },
};

export const Empty: Story = {
  args: {
    runs: [],
    hasNextPage: false,
  },
};

export const Error: Story = {
  args: {
    errorMessage: 'Unable to load audit history. Please try again.',
  },
};

const checkoutRun: AuditRunSummary = {
  ...sampleRuns[2],
  title: 'Checkout journey',
  measurementTypes: ['lighthouse'],
  cronAuditId: 'cron-1',
};

/** Runs of Cron Audits carry a mark, because they stand between the audits people started. */
export const WithCronAudits: Story = {
  args: {
    includeCronAudits: true,
    runs: [sampleRuns[0], { ...checkoutRun, auditId: 'audit-004' }, { ...checkoutRun, auditId: 'audit-005' }],
  },
};

export const ScheduledByAiClients: Story = {
  args: {
    runs: [
      { ...sampleRuns[0], source: 'mcp', clientName: 'Claude' },
      { ...sampleRuns[1], source: 'mcp', clientName: 'ChatGPT' },
      { ...sampleRuns[2], source: 'portal', clientName: null },
    ],
  },
};
