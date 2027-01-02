import { action, overview, visitAs } from '../support/workspaces';

const auditTitle = 'Deterministic fixture audit';

const auditDraft = (fixtureBaseUrl: string) => ({
  title: 'Draft fixture audit',
  device: 'mobile',
  timeout: 30_000,
  steps: [
    { type: 'customStep', step: 'startNavigation', name: 'Fixture navigation' },
    { type: 'navigate', url: fixtureBaseUrl },
    {
      type: 'click',
      offsetX: 50,
      offsetY: 20,
      selectors: [{ segments: ['#reveal-result'] }],
    },
    {
      type: 'waitForElement',
      count: 1,
      selectors: [{ segments: ['#fixture-state.ready'] }],
      visible: true,
    },
    { type: 'customStep', step: 'endNavigation' },
  ],
});

/** Stands in for a browser with WebMCP, and returns the tools that the page registers. */
const offerWebMcp = () => {
  const tools: Record<string, (args: unknown) => Promise<unknown>> = {};
  cy.on('window:before:load', (win) => {
    Object.defineProperty(win.document, 'modelContext', {
      value: {
        registerTool: ({ name, execute }: { name: string; execute: (args: unknown) => Promise<unknown> }) => {
          tools[name] = execute;
        },
      },
    });
  });
  return tools;
};

describe('full local audit system', () => {
  it('runs, persists, and reopens a real user-flow audit', function () {
    this.timeout(300_000);
    const fixtureBaseUrl = Cypress.env('fixtureBaseUrl');
    expect(fixtureBaseUrl).to.be.a('string');

    cy.intercept('POST', '/api/audits/user-flow/schedule').as('scheduleAudit');
    cy.intercept('GET', /\/api\/audits\/user-flow\/[0-9a-f-]+\/events$/).as('auditEvents');
    cy.intercept('GET', /\/api\/audits\/user-flow\/[0-9a-f-]+\/result$/).as('auditResult');

    const draft = encodeURIComponent(JSON.stringify(auditDraft(fixtureBaseUrl)));
    cy.visit(`/audits/user-flow?audit-details=${draft}`);

    cy.get('[data-testid="audit-builder-card"]').should('be.visible');
    // The form is taller than the window; its run bar stays on screen instead of waiting at the end.
    cy.window().then((win) => {
      cy.get('.action-bar').should(($bar) => {
        expect($bar[0].getBoundingClientRect().bottom).to.be.at.most(win.innerHeight);
      });
    });
    cy.get('input[name="audit title"]').clear();
    cy.get('input[name="audit title"]').type(auditTitle);
    cy.get('ui-audit-builder-step')
      .eq(1)
      .within(() => {
        cy.contains('mat-label', /^URL$/).closest('mat-form-field').find('input').as('fixtureUrlInput');
        cy.get('@fixtureUrlInput').clear();
        cy.get('@fixtureUrlInput').type(fixtureBaseUrl);
      });
    cy.get('ui-audit-builder-step').eq(2).should('contain.text', 'Click');
    cy.get('ui-audit-builder-step').eq(3).should('contain.text', 'Wait for element');

    cy.get('button.submit-btn').should('be.enabled').click();
    cy.wait('@scheduleAudit').then(({ request, response }) => {
      expect(request.body).to.deep.equal({ ...auditDraft(fixtureBaseUrl), title: auditTitle });
      expect(response?.statusCode).to.equal(200);
      expect(response?.body?.auditId).to.be.a('string');
      cy.wrap(response?.body?.auditId).as('auditId');
    });

    cy.get('[data-testid="audit-progress-status"]', { timeout: 30_000 }).should('be.visible');
    cy.get('[data-testid="audit-builder-card"]').should('be.visible').and('have.class', 'audit-card--readonly');
    cy.get('ui-audit-builder-step').should('not.exist');
    cy.contains('[data-testid="journey-toggle"]', `${auditDraft(fixtureBaseUrl).steps.length} steps`).click();
    cy.get('input[name="audit title"]').should('be.disabled');
    cy.get('[data-testid="journey-toggle"]').click();
    cy.contains('button', 'Fork').should('not.exist');
    cy.wait('@auditResult', { requestTimeout: 240_000, responseTimeout: 240_000 })
      .its('response.body.status')
      .should('equal', 'SUCCESS');
    cy.contains('button', 'Fork', { timeout: 240_000 }).should('be.enabled');
    cy.get('ui-audit-summary', { timeout: 240_000 }).should('be.visible');
    cy.get('ui-audit-summary .summary-title').should('have.length.greaterThan', 0);
    cy.get('ui-audit-summary .score-container').should('be.visible').and('not.be.empty');
    cy.get('@auditEvents.all').should('have.length.at.least', 1);
    cy.get('@auditResult.all').should('have.length.at.least', 1);

    cy.get<string>('@auditId').then((auditId) => {
      cy.location('pathname').should('eq', `/audits/user-flow/${auditId}`);
      cy.intercept('GET', /\/api\/audits\/user-flow\/history(\?.*)?$/).as('history');
      cy.visit('/audits/user-flow/history');
      cy.wait('@history').its('response.statusCode').should('equal', 200);
      cy.contains('button', auditTitle).should('be.visible').click();
      cy.location('pathname').should('eq', `/audits/user-flow/${auditId}`);
      cy.get('ui-audit-summary', { timeout: 30_000 }).should('be.visible');
    });
  });

  it('records a throttled trace and shows it', function () {
    this.timeout(300_000);
    const fixtureBaseUrl = Cypress.env('fixtureBaseUrl');
    const throttling = { latencyMs: 40, downloadKbps: 10_000, uploadKbps: 5_000, cpuSlowdown: 2 };
    const audit = {
      title: 'Traced fixture audit',
      device: 'desktop',
      timeout: 30_000,
      throttling,
      steps: [
        { type: 'customStep', step: 'startTrace', name: 'Page load' },
        { type: 'navigate', url: fixtureBaseUrl },
        { type: 'click', offsetX: 50, offsetY: 20, selectors: [{ segments: ['#reveal-result'] }] },
        { type: 'waitForElement', count: 1, selectors: [{ segments: ['#fixture-state.ready'] }], visible: true },
        { type: 'customStep', step: 'stopTrace' },
      ],
    };

    cy.intercept('POST', '/api/audits/user-flow/schedule').as('scheduleAudit');
    cy.intercept('GET', /\/api\/audits\/user-flow\/[0-9a-f-]+\/traces\/[^/]+$/).as('trace');
    cy.visit(`/audits/user-flow?audit-details=${encodeURIComponent(JSON.stringify(audit))}`);
    cy.get('button.submit-btn').should('be.enabled').click();
    cy.wait('@scheduleAudit').its('request.body.throttling').should('deep.equal', throttling);

    cy.wait('@trace', { requestTimeout: 240_000 }).its('response.statusCode').should('equal', 200);
    cy.get('viewer-trace-report').should('contain.text', 'FCP').and('contain.text', 'Transferred');
    cy.contains('viewer-trace-result', '10 Mbps, 40 ms latency, 2× slower CPU').should('be.visible');
    cy.contains('[data-testid="trace-request"]', 'interaction.js').click();
    cy.get('viewer-trace-request-details').should('contain.text', 'Wait');
    cy.get('viewer-trace-main-thread').should('contain.text', 'Longest tasks');
    cy.get('#trace-frame-details').should('contain.text', 'Total');
    cy.contains('button', 'Download trace').click();
    cy.readFile(`${Cypress.config('downloadsFolder')}/Page-load.json.gz`, null).then(async (file: Uint8Array) => {
      const json = new Blob([new Uint8Array(file)]).stream().pipeThrough(new DecompressionStream('gzip'));
      const { traceEvents } = await new Response(json).json();
      expect(traceEvents.length).to.be.greaterThan(100);
    });
    cy.get('ui-audit-summary').should('not.exist');
  });

  it('opens a shared project audit without an account until sharing stops', function () {
    this.timeout(300_000);
    const fixtureBaseUrl = Cypress.env('fixtureBaseUrl');
    action({ action: 'createWorkspace', name: 'Sharing' }).then(({ id: workspaceId }) => {
      overview().then(({ workspaces }) => {
        const projectId = workspaces.find((workspace) => workspace.id === workspaceId)?.projects[0].id ?? '';
        cy.request<{ auditId: string }>({
          method: 'POST',
          url: '/api/audits/user-flow/schedule',
          headers: { authorization: 'Bearer e2e-admin', 'x-project-id': projectId },
          body: { ...auditDraft(fixtureBaseUrl), title: 'Private fixture audit' },
        }).then(({ body: { auditId } }) => {
          visitAs(`/audits/user-flow/${auditId}?projectId=${projectId}`);
          cy.contains('button', 'Share').click();
          cy.contains('mat-dialog-container', 'Only project members').should('be.visible');
          cy.contains('mat-dialog-container button', 'Create link').click();
          cy.get<HTMLInputElement>('mat-dialog-container input').then(($link) => {
            const link = new URL(String($link.val()));
            expect(link.pathname).to.equal(`/shared/user-flow/${auditId}`);

            visitAs(`/audits/user-flow/${auditId}`, '');
            cy.contains('[role="alert"]', 'Unable to load this audit').should('be.visible');

            visitAs(`${link.pathname}${link.search}`, '');
            cy.contains('h1', 'Private fixture audit').should('be.visible');
            cy.contains('button', 'Sign in').should('be.visible');
            cy.get('ui-audit-summary .score-container', { timeout: 240_000 }).should('be.visible').and('not.be.empty');
            cy.get('main').contains('button', 'Share').should('not.exist');

            visitAs(`/audits/user-flow/${auditId}?projectId=${projectId}`);
            cy.contains('button', 'Shared').click();
            cy.contains('mat-dialog-container button', 'Stop sharing').click();
            cy.contains('mat-dialog-container', 'Only project members').should('be.visible');

            visitAs(`${link.pathname}${link.search}`, '');
            cy.contains('[role="alert"]', "This link doesn't work").should('be.visible');
            action({ action: 'deleteWorkspace', workspaceId });
          });
        });
      });
    });
  });

  it('repeats a project audit, shows the first check and lets an agent in the browser pause it', function () {
    this.timeout(600_000);
    const fixtureBaseUrl = Cypress.env('fixtureBaseUrl');
    const agentTools = offerWebMcp();
    action({ action: 'createWorkspace', name: 'Checkout' }).then(({ id: workspaceId }) => {
      overview().then(({ workspaces }) => {
        const projectId = workspaces.find((workspace) => workspace.id === workspaceId)?.projects[0].id ?? '';
        cy.request<{ auditId: string }>({
          method: 'POST',
          url: '/api/audits/user-flow/schedule',
          headers: { authorization: 'Bearer e2e-admin', 'x-project-id': projectId },
          body: { ...auditDraft(fixtureBaseUrl), title: 'Checkout fixture audit' },
        }).then(({ body: { auditId } }) => {
          visitAs(`/audits/user-flow/${auditId}?projectId=${projectId}`);
          cy.contains('button', 'Repeat', { timeout: 240_000 }).click();
          cy.get('mat-dialog-container').should('contain.text', '365 runs a month').contains('button', 'Start').click();

          cy.location('pathname').should('match', /^\/audits\/cron\/[0-9a-f-]+$/);
          cy.contains('h1', 'Checkout fixture audit').should('be.visible');
          cy.contains('3 of 3 runs', { timeout: 300_000 }).should('be.visible');
          cy.get('lib-cron-audit-page [role="slider"]').should('have.attr', 'aria-valuetext').and('match', /\d/);
          cy.location('pathname').then((path) => {
            const cronAuditId = path.split('/').at(-1);
            cy.wrap(agentTools).should('have.property', 'pause_cron_audit');
            cy.then(() => agentTools['pause_cron_audit']({ cronAuditId, projectId })).should('contain', cronAuditId);
          });
          cy.contains('button', 'Resume').should('be.visible');

          cy.contains('a', 'Open report').click();
          cy.get('ui-audit-summary .score-container', { timeout: 30_000 }).should('be.visible').and('not.be.empty');

          // The runs of the check don't crowd the history.
          cy.intercept('GET', /\/api\/audits\/history\?.*cron=include/).as('history');
          visitAs(`/audits/history?projectId=${projectId}`);
          cy.get('.audit-row').should('have.length', 1);
          cy.contains('mat-chip-option button', 'Include Cron Audits').click();
          cy.wait('@history');
          cy.get('.audit-row').should('have.length', 4);
          action({ action: 'deleteWorkspace', workspaceId });
        });
      });
    });
  });
});
