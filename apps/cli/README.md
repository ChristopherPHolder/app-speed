# app-speed

Measure a user journey on your own machine from a JSON file, with Lighthouse or Chrome performance traces. It uses
the same steps and configuration as [App Speed](https://appspeed.dev), and uploads nothing to it.

## Run an audit

Describe the audit in a file, for example `home.json`:

```json
{
  "title": "Example home page",
  "device": "mobile",
  "steps": [
    { "type": "customStep", "step": "startNavigation", "name": "Home page" },
    { "type": "navigate", "url": "https://example.com" },
    { "type": "customStep", "step": "endNavigation" }
  ]
}
```

Then run it:

```bash
npx app-speed audit home.json
```

```text
Home page
  Performance 100 · Accessibility 96 · Best practices 100 · SEO 80
  FCP 0.8 s · LCP 0.8 s · TBT 10 ms · CLS 0 · Speed Index 0.8 s · TTI 0.9 s

Report  app-speed-results/example-home-page/report.html
Result  app-speed-results/example-home-page/result.json
```

Running the same audit again replaces its results. Use `--output` to keep them apart.

Scores depend on your machine and network, so they can differ from the scores of the same audit on App Speed.

## Describe an audit

| Field        | Value                                                                 |
| ------------ | --------------------------------------------------------------------- |
| `title`      | Name of the audit                                                     |
| `device`     | `mobile` or `desktop`                                                 |
| `timeout`    | Optional time limit for each step in milliseconds, `30000` by default |
| `throttling` | Optional slower network and CPU for the whole audit                   |
| `steps`      | Browser steps, in order                                               |

Browser steps such as `navigate`, `click` and `change` are named after the steps in the
[Chrome DevTools Recorder](https://developer.chrome.com/docs/devtools/recorder). Selectors are written differently from
a Recorder export, as objects with `segments`:

```json
{ "type": "click", "selectors": [{ "segments": ["#checkout"] }], "offsetX": 1, "offsetY": 1 }
```

Add at least one of these `customStep` steps to choose what is measured. A file has Lighthouse steps or traces, not
both:

- `startNavigation` and `endNavigation` measure a page load with Lighthouse.
- `startTimespan` and `endTimespan` measure the interactions between them with Lighthouse.
- `snapshot` audits the page with Lighthouse as it is at that moment.
- `startTrace` and `stopTrace` record a Chrome performance trace of everything between them. Open the saved
  `trace-1.json.gz` in the Performance panel of Chrome DevTools. Traces cannot overlap.

### Throttling

```json
{ "throttling": { "latencyMs": 150, "downloadKbps": 1600, "uploadKbps": 750, "cpuSlowdown": 4 } }
```

`0` means no limit, and a `cpuSlowdown` of `1` is the full speed of your machine. Without `throttling`, Lighthouse
simulates the network and CPU of its device preset, and traces run at full speed.

## Options

| Option                 | Purpose                                                                         |
| ---------------------- | ------------------------------------------------------------------------------- |
| `-o`, `--output <dir>` | Folder for the results                                                          |
| `--json`               | Print the summary as JSON. Progress and errors go to stderr                     |
| `--headed`             | Show the browser, to debug a step                                               |
| `--no-sandbox`         | Turn off Chrome's sandbox, which some containers need. Only for sites you trust |

| Exit code | Meaning                                                         |
| --------- | --------------------------------------------------------------- |
| `0`       | The audit completed, whatever its scores                        |
| `1`       | The file or an option is invalid                                |
| `2`       | The audit failed. Results of the steps that completed are saved |

## Requirements

Node.js 22.19 or later, and the version of Chrome that Puppeteer uses. Package managers that run install scripts download
Chrome with the package. If yours does not, the CLI prints the command that installs it.
