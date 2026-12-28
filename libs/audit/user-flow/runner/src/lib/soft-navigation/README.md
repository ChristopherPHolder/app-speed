# Soft-navigation measurement

[`@push-based/lighthouse-soft-navigation`](https://github.com/push-based/lighthouse-soft-navigation) lets
Lighthouse's navigation runner measure a same-document navigation. This folder connects it to replayed flows:

- `audits.ts` builds the Lighthouse configuration and adds INP to soft-navigation steps, which the package leaves
  to timespans.
- `flow.ts` runs the navigation steps, sets their throttling, and marks the results that were soft navigations.
- `warnings.ts` holds the warnings for navigations recorded in the wrong kind of step.

## Throttling

| Step                                          | Method     | Metrics                                         |
| --------------------------------------------- | ---------- | ----------------------------------------------- |
| Navigation with an explicit `navigate` action | `simulate` | Estimated from an unthrottled load              |
| Navigation triggered by an interaction        | `devtools` | Observed while Chrome throttles network and CPU |

Simulated throttling starts at the document request, which a soft navigation does not have. The package only
recognises a soft navigation after the step's throttling is set, so `navigationPlan` reads the recording and
`ExperimentalUserFlow` sets `devtools` before the step starts. The rates come from the device preset:

- Mobile: 562.5 ms request latency, 1.47 Mbps down, 675 Kbps up and a 4x CPU slowdown.
- Desktop: none. Lighthouse's desktop preset leaves its DevTools rates at 0 and its CPU multiplier at 1.

Simulated and observed values are not directly comparable.

## Limits

- Lighthouse counts its limits from the start of the step: 30 s to the first paint and 45 s to load. An audit
  timeout above 30 s extends both.
- With observed throttling Lighthouse waits for at least 5.25 s of network and CPU quiet before it ends a step.
- A step without a detected soft navigation fails, and the replay with it. Completed steps are kept.
- An interaction that loads a document is measured as a page load, with `devtools` throttling and without INP.
- A failed step leaves Lighthouse attached to the page. Close the page instead of recording another step on it.
