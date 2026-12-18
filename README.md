# Synthetic test site

A small site on Vercel for Dynatrace synthetic monitors to test against. Live at https://synthetic-test-site.vercel.app. Each page degrades one metric on a share of requests, so the Synthetic app gets real failures and slow runs from a target you control.

## Run and deploy

```bash
npm install
npm test
npm run typecheck
npx vercel login   # once per machine, for the two commands below
npm run dev        # http://localhost:3000
npm run deploy     # builds here and uploads to production, without a push
```

A push to `main` deploys to production, and a push to any other branch makes a preview deployment behind Vercel's sign-in. Vercel builds these on its own servers.

One function, `api/index.ts`, serves every path through the rewrite in `vercel.json` and hands the request to `src/index.ts`. It needs no packages to run. The project's environment variable `NPM_CONFIG_OMIT=dev` makes npm on Vercel skip the dev-only packages, because the lock file points at Dynatrace's internal registry, which Vercel can't reach. A new runtime dependency would break that build; keep the function dependency-free.

## Controlling a page

By default a scenario page takes its bad path for the **first 10 minutes of every hour (UTC)** and on **20% of other loads at random**. That's about 1 in 3 loads, and on a 5-minute monitor every hour starts with two bad runs in a row.

| Parameter | Effect | Default |
|---|---|---|
| `period=60` | Length of the repeating cycle in minutes, counted on the UTC clock. `0` turns the window off | 60 |
| `window=10` | Bad minutes at the start of each cycle | `period / 6`, rounded up |
| `rate=0.2` | Share of loads outside the window that take the bad path, 0 to 1. `0` turns it off | 0.2 |
| `mode=bad` / `mode=ok` | Always / never take the bad path, ignoring the others. Use it to check a monitor by hand | none |

Each page shows a bar saying which path this load took and why, with links to force a path. Every response also carries `x-scenario: ok|bad` and `cache-control: no-store`. The checkout flow carries these parameters from step 1 to step 2.

## Scenarios

| Route | Breaks | Bad path |
|---|---|---|
| `/` | nothing | Index of scenarios; a stable baseline |
| `/lcp` | Largest Contentful Paint | Hero image held 6–10 s |
| `/cls` | Cumulative Layout Shift | A banner half the window high is inserted above the content 1.5 s after load |
| `/ttfb` | Time to first byte | HTML held 3–8 s |
| `/backend` | Failed backend request | `/api/data` returns 500; the page shows "Failed to load" instead of "Data loaded" |
| `/js-error` | JavaScript errors | Uncaught error 0.5 s after load |
| `/content` | Content validation | "All systems normal" is replaced by "Degraded service" |
| `/timeout` | Availability (timeout) | HTML held 75 s, past the browser monitor's 60 s page-load wait |
| `/heavy` | Load time, waterfall | 30 images, each held 0.2–1.5 s |
| `/checkout/1` → `/2` → `/3` | Clickpath step | No "Continue" button (`#continue`) on step 2. Step 2 decides the path |
| `/api/status` | HTTP status | 500 or 503. `?code=404` always returns that code |
| `/api/data` | HTTP status | 500 |
| `/api/slow` | HTTP response time | JSON held 2–6 s |
| `/api/redirect?n=5` | Redirects | A chain of n hops (0–20), every request |

Not covered: certificate expiry (Vercel manages the vercel.app certificate), Total Blocking Time (synthetic doesn't collect it) and logins.

## Monitors to aim at it

Settings on every monitor:

- Turn **retry on error** off. It is on by default and only the second result counts, which hides one-off failures.
- Turn **Bypass Content Security Policy** on, since the site sends a CSP.
- Run from a public location, every 5 minutes.
- Pick the pattern with the URL: the bare URL for the default, `?rate=0` for clean hourly incidents only, `?period=0` for scattered failures only.

| Target | Monitor | Validation |
|---|---|---|
| `/` | Browser, single URL | none (baseline) |
| `/lcp`, `/cls`, `/ttfb`, `/heavy` | Browser, single URL | Performance threshold on the step |
| `/backend` | Browser, single URL | Visible text "Data loaded" |
| `/js-error` | Browser, single URL | none |
| `/content` | Browser, single URL | Visible text "All systems normal" |
| `/timeout` | Browser, single URL | none |
| `/checkout/1` | Browser, clickpath | Click `#continue` on steps 1 and 2, then check "Order placed" |
| `/api/status`, `/api/data` | HTTP | Status code 200 |
| `/api/slow` | HTTP | Response time threshold |
| `/api/redirect?n=5` | HTTP | none; read `redirects_count` |
| `synthetic-test-site.vercel.app` | Network availability (TCP 443, DNS) | Private (ActiveGate) location only |

### What fails a run

A browser run fails on a main document 4xx/5xx, a failed content validation, an element that isn't found, or the 60 s page-load wait. A failed XHR or fetch doesn't fail it, which is why `/backend` needs the content check. Performance thresholds raise slowdown problems without failing the run. The docs don't say whether a JavaScript error alone fails a run; `/js-error` answers that.

## Where the results land in Grail

| What | Where |
|---|---|
| Availability, executions, duration | `dt.synthetic.browser.*`, `dt.synthetic.http.*`, `dt.synthetic.multi_protocol.*` metrics |
| Each run and step, with the failure | `fetch dt.synthetic.events`: `result.state`, `result.status.message`, `result.failed_step.name` |
| HTTP phases | `dt.synthetic.http.dns`, `.tcp_connect_time`, `.tls_handshake_time`, `.time_to_first_byte`, `.redirects_count` |
| LCP, CLS, FCP, TTFB of browser runs | `fetch user.events \| filter dt.rum.user_type == "synthetic"`: `web_vitals.largest_contentful_paint`, `.cumulative_layout_shift`, `.first_contentful_paint`, `.time_to_first_byte` |

Sources: [browser monitor metrics](https://docs.dynatrace.com/latest/observe/synthetic/metrics/browser-monitor-metrics.md), [waiting and validation](https://docs.dynatrace.com/latest/observe/synthetic/synthetic-app/steps-waiting-time-validation-thresholds.md), [HTTP monitor metrics](https://docs.dynatrace.com/latest/observe/synthetic/metrics/http-monitor-metrics.md), [network availability monitors](https://docs.dynatrace.com/docs/observe/digital-experience/synthetic-monitoring/general-information/network-availability-monitors), [RUM metrics](https://docs.dynatrace.com/latest/observe/digital-experience/analyze-and-alert/built-in-metrics.md).
