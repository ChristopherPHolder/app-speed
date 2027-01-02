# ADR-0010: Traces are a measurement, not an audit kind

Status: Accepted
Date: 2026-12-31
Amended: 2027-01-02, an audit has one type of measurement ([#315](https://github.com/ChristopherPHolder/app-speed/issues/315))

## Context

App Speed measures browser journeys with Lighthouse only. We want to record Chrome performance traces, and possibly
heap snapshots or coverage later. [#186](https://github.com/ChristopherPHolder/app-speed/issues/186) and
[#187](https://github.com/ChristopherPHolder/app-speed/issues/187) planned traces as a second audit kind, with its own
domain, API, persistence, runner, builder and viewer projects next to `user-flow`.

Most of what those projects would contain is not specific to a trace. An audit combines two things:

- a **journey**: navigate, click, scroll, wait, set a cookie
- **measurements**: what is recorded along the way, today Lighthouse navigations, timespans and snapshots

Only the measurements, their results and their viewers differ. A separate kind would duplicate the rest, and again for
each later addition. It would also give the API, MCP tools and CLI a second audit format.

## Decision

**A trace is a new type of measurement inside the existing `user-flow` audit.** To place a new capability, ask whether
it drives a browser through steps:

| Capability                     | Place in the model                                   |
| ------------------------------ | ---------------------------------------------------- |
| Trace, heap snapshot, coverage | A measurement type in the `user-flow` audit          |
| CrUX field data (#39)          | A new audit kind, because it has no journey          |
| Composite audits (#131)        | Neither: a simpler form that produces a normal audit |

**Results are typed.** A successful run has one or more results, each with a `type` that selects its viewer. All
Lighthouse steps in an audit form one `lighthouse` result, as they do today. Each trace range forms one `trace` result
with its own name, in the order of its steps.

**The type comes from the steps.** The audit definition has no separate type field that could contradict its steps.
Scheduling derives the measurement type and stores it with the shared template, so history can show and filter it
without decoding definitions.

**An audit has one type of measurement.** It uses Lighthouse or records traces, never both. To get both for one journey,
run two audits. This was first decided the other way, and audits could contain both in sequence. That was changed because:

- The two measure under different conditions. By default Lighthouse simulates slow conditions and traces run at full
  speed, so the results of one audit could not be compared.
- Each influenced the next, for example through a warm cache.
- The runner had to restore the throttling of the page after each Lighthouse step, start Lighthouse for audits without
  Lighthouse steps, and merge two kinds of results.

Audits that were stored with both types can still be opened. Only new audits are checked.

**A trace is its own recording.** `startTrace` and `stopTrace` steps delimit a range. An audit needs at least one
measurement of any type.

**Throttling belongs to the audit.** CPU and network throttling is a setting of the audit, like its device, and applies
to every measurement. Without it, traces run at full speed and Lighthouse simulates its device preset. Lighthouse applies
it itself when it measures, so steps between measurements can run at full speed. In a trace audit the runner applies it
once, before the first step.

**Measurements run one after another.** Trace ranges cannot be nested or overlap, because Chrome allows one trace
recording at a time. An audit may contain several measurements of its type in sequence. The portal does not ask for a type
up front: measurement steps are added like other steps, and it names the step that does not fit.

**Trace files are stored separately from results.** The runner sends each trace to the API as a compressed file, not
inside the completion request. A result stores a reference to its file. Traces follow the access rules of their audit
([ADR-0006](ADR-0006-project-audit-isolation.md)) and are kept as long as other results. Traces captured before a later
step fails are kept.

**Measurement types are added explicitly.** Each type keeps its schema, execution and viewer in its own module, and
selection stays exhaustive. There is no plugin system or registry.

## Alternatives

**A separate trace audit kind**, as planned in #187. Rejected for the duplication described above. The boundary from
that work remains: the queue, runner protocol and history are independent of the audit kind, and a kind without a
journey can use them.

**Saving the trace Lighthouse already records.** Lighthouse records one for each navigation and timespan. It is not a
substitute for a dedicated trace: Lighthouse tracks JavaScript usage and network activity while recording, omits
JavaScript CPU samples by default, and normally simulates throttling, so page loads are recorded unthrottled. Its
throttling method also affects its scores, so it cannot be changed for the trace alone. These traces could later help
explain a score.

## Consequences

- One journey, audit format, API and builder cover every measurement type.
- Adding a measurement does not add a route, API group or set of Nx projects.
- Code that assumes every successful run has a Lighthouse result and HTML report must handle runs without one: runner,
  persistence, API, portal, MCP tools and CLI.
- `user-flow` stays the audit kind and URL. It now means a measured browser journey, not a Lighthouse audit.
- The `user-flow` libraries grow. Module separation inside them relies on review, because Nx boundaries do not enforce
  it.
- Earlier steps influence later measurements in the same audit, for example through a warm cache. This already applies
  to Lighthouse user flows.
- Getting a Lighthouse result and a trace of the same journey takes two audits with the same steps.

## Implementation

Tracked in [#186](https://github.com/ChristopherPHolder/app-speed/issues/186): typed results, trace recording, trace
viewer, then the create flow and history.
