// A test target for Dynatrace synthetic monitors, served by one function. Each route degrades one
// metric on a share of requests (`rate`), or always/never with `mode=bad|ok`.

type Context = { url: URL; bad: boolean; nonce: string }
type Route = { rate: number; handle: (context: Context) => Response | Promise<Response> }

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max)
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const between = (min: number, max: number) => Math.round(min + Math.random() * (max - min))

/** An integer query parameter within 0..max, or the fallback when missing or not a number. */
function intParam(url: URL, name: string, fallback: number, max: number) {
  const value = Number.parseInt(url.searchParams.get(name) ?? '', 10)
  return Number.isNaN(value) ? fallback : clamp(value, 0, max)
}

function isBad(url: URL, defaultRate: number) {
  const mode = url.searchParams.get('mode')
  if (mode === 'ok') return false
  if (mode === 'bad') return true
  const rate = Number.parseFloat(url.searchParams.get('rate') ?? '')
  return Math.random() < (Number.isNaN(rate) ? defaultRate : clamp(rate, 0, 1))
}

/** Every response says which path it took and is never cached, so each monitor run reaches the function. */
function respond(context: Context, body: BodyInit | null, init: ResponseInit & { type?: string } = {}) {
  const headers = new Headers(init.headers)
  headers.set('x-scenario', context.bad ? 'bad' : 'ok')
  headers.set('cache-control', 'no-store')
  if (init.type) headers.set('content-type', init.type)
  return new Response(body, { status: init.status ?? 200, headers })
}

const json = (context: Context, data: unknown, status = 200) =>
  respond(context, JSON.stringify(data), { status, type: 'application/json' })

const CSS = `body{margin:0;font:16px/1.5 system-ui,sans-serif;color:#14110f;background:#fff}
header{padding:12px 24px;background:#1d2bd8}header a{color:#fff;font-weight:600;text-decoration:none}
main{max-width:960px;margin:0 auto;padding:24px}h1{font-size:36px;line-height:1.1;margin:0 0 16px}
table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:8px;border-bottom:1px solid #ddd}
.hero{display:block;width:100%;height:auto}.tiles{display:flex;flex-wrap:wrap;gap:8px}
.banner{height:50vh;background:#ff4a1c;color:#fff;padding:24px;font-size:24px}
.button{display:inline-block;padding:12px 20px;background:#1d2bd8;color:#fff;text-decoration:none;border-radius:4px}`

function page(context: Context, title: string, body: string, script = '') {
  const { nonce } = context
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style nonce="${nonce}">${CSS}</style></head><body>
<header><a href="/">Synthetic test site</a></header><main><h1>${title}</h1>${body}</main>
${script ? `<script nonce="${nonce}">${script}</script>` : ''}</body></html>`
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}'`,
    `style-src 'self' 'nonce-${nonce}'`,
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ')
  return respond(context, html, { type: 'text/html; charset=utf-8', headers: { 'content-security-policy': csp } })
}

const svg = (width: number, height: number, fill: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="${fill}"/></svg>`

// Chrome leaves an image out of LCP when it has under 0.05 bits per pixel after
// compression, and hosts compress SVG. Random cell colours keep the hero above that
// (about 14 KB with brotli for 1200 x 600 px) where a regular pattern would not.
const HERO = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="600" viewBox="0 0 1200 600">${Array.from(
  { length: 80 * 40 },
  (_, cell) =>
    `<rect x="${(cell % 80) * 15}" y="${Math.floor(cell / 80) * 15}" width="15" height="15" fill="#${Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0')}"/>`,
).join('')}</svg>`

/** An image the server holds for `delay` ms (capped at 30 s), to push LCP or load time out. */
async function asset(context: Context, image: string) {
  await sleep(intParam(context.url, 'delay', 0, 30_000))
  return respond(context, image, { type: 'image/svg+xml' })
}

const SCENARIOS: Array<[path: string, breaks: string]> = [
  ['/lcp', 'Largest Contentful Paint: hero image held 6–10 s'],
  ['/cls', 'Cumulative Layout Shift: banner pushes the content down after 1.5 s'],
  ['/ttfb', 'Time to first byte: HTML held 3–8 s'],
  ['/backend', 'Failed backend request: /api/data returns 500, page shows "Failed to load"'],
  ['/js-error', 'JavaScript error: uncaught error after load'],
  ['/content', 'Content validation: "All systems normal" is missing'],
  ['/timeout', 'Timeout: HTML held 75 s'],
  ['/heavy', 'Load time: 30 images, each held up to 1.5 s'],
  ['/checkout/1', 'Clickpath: "Continue" button missing on step 2'],
  ['/api/status', 'HTTP status: 500 or 503 (?code= forces one)'],
  ['/api/data', 'HTTP status: 500'],
  ['/api/slow', 'HTTP response time: JSON held 2–6 s'],
  ['/api/redirect?n=5', 'Redirects: a chain of n hops (always)'],
]

const index = (context: Context) =>
  page(
    context,
    'Synthetic test site',
    `<p>Each page degrades one metric on 20% of requests. Add <code>?rate=0.5</code> to change the share,
<code>?mode=bad</code> or <code>?mode=ok</code> to force a path. The <code>x-scenario</code> header says which path a response took.</p>
<table><thead><tr><th>Page</th><th>What breaks</th></tr></thead><tbody>
${SCENARIOS.map(([path, breaks]) => `<tr><td><a href="${path}">${path}</a></td><td>${breaks}</td></tr>`).join('')}
</tbody></table>`,
  )

const checkout = (step: number) => (context: Context) => {
  const next = step < 3 && !(step === 2 && context.bad)
  const body =
    step === 3
      ? '<p id="result">Order placed</p>'
      : `<p>Step ${step} of 3.</p>${next ? `<a id="continue" class="button" href="/checkout/${step + 1}">Continue</a>` : ''}`
  return page(context, `Checkout step ${step}`, body)
}

const ROUTES: Record<string, Route> = {
  '/': { rate: 0, handle: index },
  '/lcp': {
    rate: 0.2,
    handle: (context) =>
      page(
        context,
        'Largest Contentful Paint',
        `<img class="hero" src="/asset/hero?delay=${context.bad ? between(6000, 10_000) : 0}" width="1200" height="600" alt="Hero banner">`,
      ),
  },
  '/cls': {
    rate: 0.2,
    handle: (context) =>
      page(
        context,
        'Cumulative Layout Shift',
        `<div id="top"></div><p>${'Content that moves when the banner arrives. '.repeat(40)}</p>`,
        context.bad
          ? `setTimeout(() => { const banner = document.createElement('div'); banner.className = 'banner'; banner.textContent = 'Late banner'; document.getElementById('top').append(banner) }, 1500)`
          : '',
      ),
  },
  '/ttfb': {
    rate: 0.2,
    handle: async (context) => {
      if (context.bad) await sleep(between(3000, 8000))
      return page(context, 'Time to first byte', '<p>Page served.</p>')
    },
  },
  '/backend': {
    rate: 0.2,
    handle: (context) =>
      page(
        context,
        'Backend requests',
        '<p id="status">Loading…</p>',
        `fetch('/api/data?mode=${context.bad ? 'bad' : 'ok'}')
  .then((response) => { if (!response.ok) throw new Error('HTTP ' + response.status); return response.json() })
  .then(() => { document.getElementById('status').textContent = 'Data loaded' })
  .catch(() => { document.getElementById('status').textContent = 'Failed to load' })`,
      ),
  },
  '/js-error': {
    rate: 0.2,
    handle: (context) =>
      page(
        context,
        'JavaScript errors',
        '<p>Page loaded.</p>',
        context.bad ? `setTimeout(() => { throw new Error('Synthetic test error') }, 500)` : '',
      ),
  },
  '/content': {
    rate: 0.2,
    handle: (context) =>
      page(context, 'Content check', `<p id="state">${context.bad ? 'Degraded service' : 'All systems normal'}</p>`),
  },
  '/timeout': {
    rate: 0.2,
    handle: async (context) => {
      // Longer than the browser monitor's 60 s page-load wait.
      if (context.bad) await sleep(75_000)
      return page(context, 'Timeout', '<p>Page served.</p>')
    },
  },
  '/heavy': {
    rate: 0.2,
    handle: (context) => {
      const tiles = Array.from(
        { length: 30 },
        (_, tile) =>
          `<img src="/asset/tile?n=${tile}&delay=${context.bad ? between(200, 1500) : 0}" width="120" height="80" alt="Tile ${tile + 1}">`,
      )
      return page(context, 'Heavy page', `<div class="tiles">${tiles.join('')}</div>`)
    },
  },
  '/checkout/1': { rate: 0, handle: checkout(1) },
  '/checkout/2': { rate: 0.2, handle: checkout(2) },
  '/checkout/3': { rate: 0, handle: checkout(3) },
  '/api/status': {
    rate: 0.2,
    handle: (context) => {
      const forced = intParam(context.url, 'code', 0, 599)
      if (forced >= 200) return json(context, { status: forced }, forced)
      const status = context.bad ? (Math.random() < 0.5 ? 500 : 503) : 200
      return json(context, { status }, status)
    },
  },
  '/api/data': {
    rate: 0.2,
    handle: (context) =>
      context.bad ? json(context, { error: 'Backend unavailable' }, 500) : json(context, { items: [1, 2, 3] }),
  },
  '/api/slow': {
    rate: 0.2,
    handle: async (context) => {
      if (context.bad) await sleep(between(2000, 6000))
      return json(context, { ok: true })
    },
  },
  '/api/redirect': {
    rate: 0,
    handle: (context) => {
      const hops = intParam(context.url, 'n', 0, 20)
      if (hops === 0) return json(context, { arrived: true })
      return respond(context, null, { status: 302, headers: { location: `/api/redirect?n=${hops - 1}` } })
    },
  },
  '/asset/hero': { rate: 0, handle: (context) => asset(context, HERO) },
  '/asset/tile': { rate: 0, handle: (context) => asset(context, svg(120, 80, '#ff4a1c')) },
}

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const route = ROUTES[url.pathname]
    if (!route) return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } })
    return route.handle({ url, bad: isBad(url, route.rate), nonce: crypto.randomUUID() })
  },
}
