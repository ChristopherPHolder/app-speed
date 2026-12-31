# @app-speed/audit/user-flow/feature-viewer

Vertical audit viewer module for the portal.

Exports:

- `AuditViewerContainer`
- `AuditSummaryComponent`
- `ViewerDiagnosticComponent`
- `ViewerMarkdownTextComponent`

Internal structure:

- `src/lib/page`: inline result container rendered by `/audits/user-flow/:id`
- `src/lib/summary`: audit overview and score presentation
- `src/lib/steps`: step-level result rendering, filmstrip, and metric summaries
- `src/lib/trace`: Chrome trace results. A web worker turns the downloaded trace into a `TraceReport`, which the metrics,
  activity, waterfall and flame chart components show
- `src/lib/diagnostics`: detailed diagnostic panels and supporting visualizers

The portal shell lazy-loads this module from `@app-speed/audit/user-flow/feature-viewer`.
