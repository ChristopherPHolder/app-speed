# Soft navigation experiment

The experiment is enabled by default, using stock Lighthouse 13.6.0 and
[`@push-based/lighthouse-soft-navigation`](https://github.com/push-based/lighthouse-soft-navigation).
There is no dependency patch or builder toggle.

Use **Start navigation**, the interaction steps, then **End navigation**. A navigation containing an explicit
**Navigate** action uses Lighthouse's native page-load runner. Interaction-driven navigation steps are measured
from the interaction that started the navigation. If a click falls back to a document load, the step
is measured as a page load and is not marked as a soft navigation.
Use a snapshot afterwards to audit the resulting page state.

```json
[
  { "type": "customStep", "step": "startNavigation", "name": "Initial page load" },
  { "type": "navigate", "url": "https://example.com" },
  { "type": "customStep", "step": "endNavigation" },
  { "type": "customStep", "step": "startNavigation", "name": "Product details" },
  { "type": "click", "offsetX": 40, "offsetY": 15, "selectors": [{ "segments": ["#product"] }] },
  { "type": "customStep", "step": "endNavigation" }
]
```

The application result remains `gatherMode: "navigation"` and has `softNavigation: true` on its flow step.
FCP, LCP, Speed Index, TBT, CLS and INP appear in Performance. The viewer displays an amber
**Experimental soft navigation** badge beside **METRICS**. Warnings appear as compact amber rows after the
filmstrip, immediately above the audit category tabs. Exported Lighthouse HTML uses its existing Navigation label.

## Local implementation

`libs/audit/user-flow/runner/src/lib/soft-navigation/` contains the flow adapter and the configuration. Its
[README](../../../libs/audit/user-flow/runner/src/lib/soft-navigation/README.md) covers throttling and limits.
The package measures the navigation with the stock metric audits, informed by
[GoogleChrome/lighthouse#17075](https://github.com/GoogleChrome/lighthouse/pull/17075). Lighthouse is unmodified and
its version stays pinned, because the package and the adapter import Lighthouse internals.

Lighthouse limits INP to timespans, so a local override adds it to soft-navigation steps with its zero
Performance-score weight. Page-load steps do not report it.

This requires Chrome 149 or newer. FCP/LCP use experimental page-load scoring curves. INP is scripted lab
responsiveness for the complete step, not a whole-visit real-user INP value.
Multiple soft navigations produce a warning: FCP/LCP describe the first, while INP covers interactions in the recorded step. Navigation steps also warn when the trace contains multiple
main-frame document loads or a mix of document and soft navigations, recommending a separate step for
each navigation. Iframe loads and placeholder documents do not count.

If a timespan contains a confirmed main-frame soft navigation, its report warns once:

> A soft navigation was detected during this timespan. Use a navigation step to capture FCP and LCP
> alongside INP.

A URL/content update without a detected soft navigation does not trigger this warning. Timespans retain
their native interaction metrics and are not converted automatically. A navigation step
without a detected soft navigation fails the replay with that reason and keeps the completed steps.

## Verification

```shell
pnpm exec nx run audit-user-flow-runner:integration
```

This uncached target runs Puppeteer's Chrome against a local fixture. It checks native page loads,
automatic soft navigation metrics, timespan recommendations, missing detection, programmatic URL updates,
and multiple detections, including consecutive document loads and mixed document/soft navigation steps.
The triggering click blocks for 180 ms; its INP is compared with Chrome's Event
Timing observer and a trace event with the same interaction ID and exact duration. Regression tests cover
an idle delay before a click that fetches delayed content and a click that falls back to a full page load.

The integration target first runs `test-orchestration:install-browser`, an Nx executor that installs the Chrome
build pinned by Puppeteer. This also prepares clean CI runners where the browser is not cached. The fixture
uses the same sandbox flags as the application runner when running in CI.

Set `APP_SPEED_SOFT_NAV_ARTIFACTS` to an absolute directory to retain real flow result JSON, exported HTML,
and `triggering-interaction.json`. Screenshots use this captured data through fixture API responses;
database persistence is not exercised in the screenshot session.

![Interaction-driven navigation without a feature toggle](screenshots/soft-navigation-builder.png)

![Soft navigation metrics marked as experimental](screenshots/soft-navigation-results.png)

![Timespan warning recommending a navigation step](screenshots/timespan-soft-navigation-warning.png)

![Warning for several navigations in one navigation step](screenshots/multiple-navigation-warning.png)
