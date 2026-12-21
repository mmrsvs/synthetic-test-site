# Synthetic test site

A small site on Vercel for Dynatrace synthetic monitors to test against. Live at https://synthetic-test-site.vercel.app. Each page degrades one metric on a share of requests, so the Synthetic app gets real failures and slow runs from a target you control.

## Run, test and deploy

```bash
npm install            # also turns on the pre-push hook
npm run dev            # http://localhost:3100, plain Node, no login
npm test               # handler tests (Vitest)
HEADLESS=true npm run test:browser   # browser tests in your installed Google Chrome, headless
npm run typecheck
npm run deploy         # builds here and uploads to production, without a push (needs `npx vercel login`)
```

A push to `main` deploys to production, and a push to any other branch makes a preview deployment behind Vercel's sign-in. Vercel builds these on its own servers.

### Tests

- `test/` checks the HTML and headers each route returns, the path choice, the window and the random share.
- `e2e/` loads every scenario page in Chrome on both paths and checks the effect it exists for. For example LCP of 6 s or more, CLS of 0.25 or more (also at 1920 x 1080), the backend loader that never ends, the JS error and the clickpath. It starts its own server on port 3101.
- The `/timeout` test waits 61 s and is tagged `@slow`.
- `HEADLESS=true BASE_URL=https://synthetic-test-site.vercel.app npm run test:browser -- --grep-invert @slow` runs the browser tests against the live site, which also covers what Vercel changes, such as compression. Treat it as a manual check: the good-path time limits can fail when Vercel starts the function cold.

There is no CI, because GitHub's runners can't reach Dynatrace's internal npm registry, which the lock file uses and the company rules require. Instead, `.githooks/pre-push` runs the typecheck, the handler tests and the browser tests except `@slow` before every push, in about 15 s. It tests the working tree. `git push --no-verify` skips it.

### How it's built

One function, `api/index.ts`, serves every path through the rewrite in `vercel.json` and hands the request to `src/index.ts`. `scripts/serve.mjs` does the same on plain Node for local work. The function needs no packages to run. The project's environment variable `NPM_CONFIG_OMIT=dev` makes npm on Vercel skip the dev-only packages, because the lock file points at Dynatrace's internal registry, which Vercel can't reach. A new runtime dependency would break that build; keep the function dependency-free.

## Controlling a page

By default a scenario page takes its bad path for the **first 10 minutes of every hour (UTC)** and on **20% of other loads at random**. That's about 1 in 3 loads, and on a 5-minute monitor every hour starts with two bad runs in a row. The checkout steps are the exception: they have no window by default (`period=0`), and each step rolls its own 20%, so about half of all checkouts fail at an unpredictable step.

| Parameter | Effect | Default |
|---|---|---|
| `period=60` | Length of the repeating cycle in minutes, counted on the UTC clock. `0` turns the window off | 60 |
| `window=10` | Bad minutes at the start of each cycle | `period / 6`, rounded up |
| `rate=0.2` | Share of loads outside the window that take the bad path, 0 to 1. `0` turns it off | 0.2 |
| `mode=bad` / `mode=ok` | Always / never take the bad path, ignoring the others. Use it to check a monitor by hand | none |

Each page shows a bar saying which path this load took and why, with links to force a path. Every response also carries `x-scenario: ok|bad` and `cache-control: no-store`. The checkout flow carries these parameters from step to step.

## Scenarios

| Route | Breaks | Bad path |
|---|---|---|
| `/` | nothing | Index of scenarios; a stable baseline |
| `/lcp` | Largest Contentful Paint | Hero image held 6–10 s |
| `/cls` | Cumulative Layout Shift | Two banners a full window high are inserted above all the content, 1.5 s and 2 s after load |
| `/ttfb` | Time to first byte | HTML held 3–8 s. On Vercel, browsers see the first byte after about 0.3 s (see below) |
| `/backend` | Silent backend failure | `/api/data` returns a random 5xx; the page shows no error, its loader just never ends. On the good path it shows a table of mock orders and "Data loaded" |
| `/js-error` | JavaScript errors | Uncaught error 0.5 s after load |
| `/content` | Content validation | "All systems normal" is replaced by "Degraded service" |
| `/timeout` | Availability (timeout) | HTML held 75 s, past the browser monitor's 60 s page-load wait |
| `/heavy` | Load time, waterfall | 30 images, each held 0.2–1.5 s |
| `/checkout/1` → `/2` → `/3` | Clickpath step | A small shop checkout (cart → payment → confirmation) entered at `/checkout/1` only; each button to the next step is `#continue`. Any step can fail on its own: the cart can't load, the payment service is unavailable (both with no button), or the confirmation says "Order failed". About half of all runs |
| `/api/status` | HTTP status | 500 or 503. `?code=404` always returns that code |
| `/api/data` | HTTP status | A random 500, 502, 503 or 504 |
| `/api/slow` | HTTP response time | JSON held 2–6 s |
| `/api/redirect?n=5` | Redirects | A chain of n hops (0–20), every request |

Not covered: certificate expiry (Vercel manages the vercel.app certificate), Total Blocking Time (synthetic doesn't collect it) and logins.

### TTFB on Vercel

Vercel answers browsers with an empty `103 Early Hints` response after about 0.3 s, then sends the real response once the delay is over. Chrome counts the 103 as the first byte, and so does the standard browser TTFB ([web.dev](https://web.dev/articles/ttfb), [MDN](https://developer.mozilla.org/en-US/docs/Glossary/Time_To_First_Byte)). So in a browser, `/ttfb` slows FCP, LCP and load time, but its TTFB reads about 0.3 s. The delay shows in `finalResponseHeadersStart`, which the browser test checks. HTTP monitors and curl get no 103 and see the full delay. Whether Dynatrace's browser TTFB counts the 103 is not checked yet; the first `/ttfb` browser monitor will show it. Vercel has no setting to turn the 103 off that we know of.

## Monitors to aim at it

Settings on every monitor:

- Browser monitors: turn **retry on error** off. It is on by default and only the second result counts, which hides one-off failures. HTTP and network availability monitors don't have it.
- Browser monitors: turn **Bypass Content Security Policy** on, since the site sends a CSP.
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

### Creating them through the API

`npm run monitors` creates or updates the four HTTP monitors from the table through the platform Synthetic API (`/platform/synthetic/v1`, early adopter). It also creates the network availability monitor if the tenant has a private location with a healthy node. Browser monitors are still created by hand.

1. Create a platform token for the tenant's account and environment with `synthetic:monitors:read`, `synthetic:monitors:write` and `synthetic:locations:read`. Give it an expiry date and revoke it after use.
2. Put it in `.env` (gitignored):
   ```
   DT_ENV_URL=https://<tenant>.apps.dynatrace.com
   DT_API_TOKEN=<platform token>
   ```
3. Run `npm run monitors`, or `npm run monitors -- /api/status` for one monitor. Monitors are matched by name, so a re-run updates them. A new monitor appears in the list a few seconds after it's created, so wait a minute between runs.

### What fails a run

A browser run fails on a main document 4xx/5xx, a failed content validation, an element that isn't found, or the 60 s page-load wait. A failed XHR or fetch doesn't fail it, and `/backend` shows no error on the page either, which is why it needs the content check. Performance thresholds raise slowdown problems without failing the run. The docs don't say whether a JavaScript error alone fails a run; `/js-error` answers that.

## Where the results land in Grail

| What | Where |
|---|---|
| Availability, executions, duration | `dt.synthetic.browser.*`, `dt.synthetic.http.*`, `dt.synthetic.multi_protocol.*` metrics |
| Each run and step, with the failure | `fetch dt.synthetic.events`: `result.state`, `result.status.message`, `result.failed_step.name` |
| HTTP phases | `dt.synthetic.http.dns`, `.tcp_connect_time`, `.tls_handshake_time`, `.time_to_first_byte`, `.redirects_count` |
| LCP, CLS, FCP, TTFB of browser runs | `fetch user.events \| filter dt.rum.user_type == "synthetic"`: `web_vitals.largest_contentful_paint`, `.cumulative_layout_shift`, `.first_contentful_paint`, `.time_to_first_byte` |

Sources: [browser monitor metrics](https://docs.dynatrace.com/latest/observe/synthetic/metrics/browser-monitor-metrics.md), [waiting and validation](https://docs.dynatrace.com/latest/observe/synthetic/synthetic-app/steps-waiting-time-validation-thresholds.md), [HTTP monitor metrics](https://docs.dynatrace.com/latest/observe/synthetic/metrics/http-monitor-metrics.md), [network availability monitors](https://docs.dynatrace.com/docs/observe/digital-experience/synthetic-monitoring/general-information/network-availability-monitors), [RUM metrics](https://docs.dynatrace.com/latest/observe/digital-experience/analyze-and-alert/built-in-metrics.md).
