# ADR-0012: Cron Audits

Status: Accepted
Date: 2027-01-02

## Context

One audit shows how a page performs now. People also need to see how it develops, and notice when an interaction gets
slower. A single run is a poor basis for that: the same journey, run twice within two minutes, differed by 30 to 40
performance points. [#316](https://github.com/ChristopherPHolder/app-speed/issues/316) compares how other tools repeat
audits and contains the measurements behind the numbers below. It replaces the recurrence part of #222.

## Decision

A **Cron Audit** repeats the journey of one audit every 1 to 168 hours. Each scheduled execution is a **check**. A check
consists of 1, 3, 5 or 7 **samples**, which are normal audit runs. The default is 3 samples every 6 hours.

**Where it starts.** A Cron Audit is created from a successful Lighthouse audit of the same project and pins its
template, so the journey is known to work and cannot change unnoticed. Replacing the journey means choosing another
successful audit. Earlier values stay, and the chart marks the change.

**Value of a check.** For each step and metric, the median of the successful samples is stored, with the lowest and the
highest. A metric that fewer than a majority of the samples measured is a gap, never 0. Values belong to a step and are
not averaged over the journey, because that would hide the interaction that got slower. Lighthouse's `computeMedianRun`
is not used: it needs FCP and TTI, which interactions don't have. The sample closest to all medians represents the
check, and its report opens from the chart.

**Running a check.** A dispatcher in the API looks for due work every `CRON_AUDIT_TICK_MS` (5 seconds). It queues the
next sample only after the previous one is complete, so that someone's own audit waits for at most one run of each Cron
Audit. It stops a check early when a majority can no longer succeed. The queue and the runner did not change. All state
is in the database and unique constraints protect each check and sample, so restarts and two dispatchers at once neither
lose nor repeat work.

**Time.** The first check starts immediately, and the following ones keep its rhythm. A slot is skipped while the
previous check is running. After an outage, one check runs and missed slots are not caught up.

**Failures.** After 3 failed checks in a row (1 to 10) the Cron Audit pauses itself. A successful check resets the
count, and resuming starts a check. Runs that wait because the runner is unavailable are not failures.

**When a value counts as changed.** The usual range is the median of the 10 to 20 earlier checks with the same journey,
Lighthouse version and Chrome major version, plus or minus the largest of 3 scaled median absolute deviations, 5 % and a
minimum per metric. A metric is marked only when the last two checks are outside on the same side. With 3 samples this
found 83 % of simulated 20 % regressions, with false marks in 1 %. It is a hint, and not called significant.

**Access.** Reading needs project access ([ADR-0006](ADR-0006-project-audit-isolation.md)). Creating needs it too.
Changing, pausing and deleting needs a workspace admin or the creator, like sharing in
[ADR-0011](ADR-0011-audit-share-links.md). Public View has no Cron Audits. Nothing starts after a project is deleted. A
project can have `CRON_AUDIT_ACTIVE_LIMIT` (10) active Cron Audits.

**History.** Samples are left out of the history and of `list_audits` unless they are asked for, because they would
outnumber everything else.

## Consequences

- A deleted Cron Audit is no longer available anywhere, but its rows stay in the database. Its runs stay in the history,
  like other runs.
- Results are kept. An hourly Cron Audit with 3 samples stores very roughly 60 GB a year.
- `CRON_AUDIT_TICK_MS` must stay well below the idle timeout of the runner (60 seconds), or the runner shuts down
  between two samples.
- There are no notifications. Someone has to look at the chart, or ask an agent to.
- Apply the Postgres migration `0011_cron_audits` before deploying the API, and deploy the API before the portal. SQLite
  upgrades automatically from schema version 6 to 7.
