// A test target for Dynatrace synthetic monitors, served by one function. Each route degrades one
// metric in a repeating time window (`period`, `window`) and on a random share of other loads
// (`rate`), or always/never (`mode=bad|ok`).

type Route = {
  rate: number
  /** Default for ?period= when not 60 minutes; 0 leaves only the random share. */
  period?: number
  /** What the bad path breaks; routes with it are listed on the index and pages show the path bar. */
  breaks?: string
  /** Where the index links to, when not the route itself. */
  link?: string
  /** On a flow's later steps, the page the flow starts at; the index lists only that one. */
  entry?: string
  handle: (context: Context) => Response | Promise<Response>
}
type Context = { url: URL; route: Route; bad: boolean; how: string; nonce: string }

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max)
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const between = (min: number, max: number) => Math.round(min + Math.random() * (max - min))

/** An integer query parameter within 0..max, or the fallback when missing or not a number. */
function intParam(url: URL, name: string, fallback: number, max: number) {
  const value = Number.parseInt(url.searchParams.get(name) ?? '', 10)
  return Number.isNaN(value) ? fallback : clamp(value, 0, max)
}

/**
 * Whether this request takes the bad path, and a sentence on why: inside the periodic window,
 * or picked at random outside it. A route with a default rate of 0 never misbehaves.
 */
function decide(url: URL, { rate: defaultRate, period: defaultPeriod = 60 }: Route) {
  const mode = url.searchParams.get('mode')
  if (mode === 'ok' || mode === 'bad') return { bad: mode === 'bad', how: `forced with ?mode=${mode}` }
  if (defaultRate === 0) return { bad: false, how: 'this page never misbehaves' }

  const period = intParam(url, 'period', defaultPeriod, 24 * 60)
  const windowMinutes = intParam(url, 'window', Math.ceil(period / 6), period)
  // Minutes counted from the Unix epoch, so a 60-minute period starts on the hour (UTC).
  const inWindow = period > 0 && Math.floor(Date.now() / 60_000) % period < windowMinutes
  const rateParam = Number.parseFloat(url.searchParams.get('rate') ?? '')
  const rate = Number.isNaN(rateParam) ? defaultRate : clamp(rateParam, 0, 1)
  const picked = !inWindow && Math.random() < rate

  const why = inWindow ? 'inside the periodic window' : picked ? 'picked at random' : 'outside the window and not picked at random'
  const windowRule =
    period > 0 && windowMinutes > 0 ? `bad for the first ${windowMinutes} of every ${period} minutes UTC` : 'no periodic window'
  return { bad: inWindow || picked, how: `${why}; ${windowRule}, plus ${Math.round(rate * 100)}% of other loads at random` }
}

/** The query parameters that choose a path, to carry from one page of a flow to the next. */
function pathParams(url: URL) {
  const kept = new URLSearchParams([...url.searchParams].filter(([name]) => ['mode', 'rate', 'period', 'window'].includes(name)))
  return kept.size ? `?${kept.toString().replaceAll('&', '&amp;')}` : ''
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
.fill{min-height:100vh}.banner{height:100vh;background:#ff4a1c;color:#fff;padding:24px;font-size:24px}
.button{display:inline-block;padding:12px 20px;background:#1d2bd8;color:#fff;text-decoration:none;border-radius:4px}
.path{margin:0 0 24px;padding:12px 16px;border-left:6px solid #1a7f37;background:#eef7f0;font-size:15px}
.path.bad{border-color:#ff4a1c;background:#fff1ec}.path p{margin:0 0 4px}.path a{margin-right:12px}
.loader::before{content:'';display:inline-block;width:14px;height:14px;margin-right:8px;vertical-align:-2px;border:3px solid #ddd;border-top-color:#1d2bd8;border-radius:50%;animation:spin 1s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}`

/** Says which path this load took, why, and how to force one. Static, so it never shifts the layout. */
function pathBar({ url, route, bad, how }: Context) {
  if (!route.breaks) return ''
  return `<div class="path${bad ? ' bad' : ''}"><p><strong>This load took the ${bad ? 'bad' : 'good'} path</strong> (${how}).</p>
<p>The bad path breaks ${route.breaks}.</p>
<p><a href="?mode=bad">Force bad</a><a href="?mode=ok">Force good</a><a href="?rate=0">Window only</a><a href="?period=0">Random only</a><a href="${url.pathname}">Default</a></p></div>`
}

function page(context: Context, title: string, body: string, script = '') {
  const { nonce } = context
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style nonce="${nonce}">${CSS}</style></head><body>
<header><a href="/">Synthetic test site</a></header><main>${pathBar(context)}<h1>${title}</h1>${body}</main>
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

const index = (context: Context) => {
  const rows = Object.entries(ROUTES)
    .filter(([, route]) => route.breaks && !route.entry)
    .map(([path, route]) => `<tr><td><a href="${route.link ?? path}">${route.link ?? path}</a></td><td>${route.breaks}</td></tr>`)
  return page(
    context,
    'Synthetic test site',
    `<p>Each page has a bad path that degrades one metric. By default a page takes it for the first 10 minutes of every hour (UTC)
and on 20% of other loads at random, so about 1 in 3 loads. Change the window with <code>?period=</code> and <code>?window=</code> (minutes,
<code>period=0</code> turns it off), the random share with <code>?rate=</code> (<code>0</code> turns it off), or force a path with
<code>?mode=bad</code> / <code>?mode=ok</code>. Each page says which path it took, and so does the <code>x-scenario</code> response header.
The checkout steps have no window: each fails on 20% of loads on its own, so about half of all checkouts fail.</p>
<table><thead><tr><th>Page</th><th>What the bad path breaks</th></tr></thead><tbody>${rows.join('')}</tbody></table>`,
  )
}

// A small shop's checkout. Every button to the next step has the id `continue`, for the monitor's clicks.
const CHECKOUT_STEPS = [
  {
    title: 'Cart',
    ok: '<table><tbody><tr><td>1 × Synthetic T-shirt</td><td>€25.00</td></tr><tr><th>Total</th><th>€25.00</th></tr></tbody></table>',
    bad: '<p>Your cart could not be loaded.</p>',
    button: 'Continue to payment',
  },
  {
    title: 'Payment',
    ok: '<p>Ship to: 1 Sample Street, Sampletown</p><p>Pay on delivery. Total €25.00</p>',
    bad: '<p>Payment service unavailable. Try again later.</p>',
    button: 'Place order',
  },
  { title: 'Confirmation', ok: '<p id="result">Order placed</p>', bad: '<p id="result">Order failed</p>' },
]

/** A checkout step. Each step rolls its own path, so any of them can break a run. */
const checkout = (step: number) => (context: Context) => {
  const { title, ok, bad, button } = CHECKOUT_STEPS[step - 1]
  const next =
    button && !context.bad
      ? `<p><a id="continue" class="button" href="/checkout/${step + 1}${pathParams(context.url)}">${button}</a></p>`
      : ''
  return page(context, `Checkout step ${step}: ${title}`, (context.bad ? bad : ok) + next)
}

// Checkout has no hourly window by default, so its failures can't be predicted.
const CHECKOUT = { rate: 0.2, period: 0 }

/** Mock rows /api/data returns on its good path and /backend renders. */
const ORDERS = [
  { id: 1001, customer: 'Northwind Traders', total: 129.5, status: 'Shipped' },
  { id: 1002, customer: 'Contoso Ltd', total: 42, status: 'Processing' },
  { id: 1003, customer: 'Fabrikam Inc', total: 310.75, status: 'Delivered' },
]

const ROUTES: Record<string, Route> = {
  '/': { rate: 0, handle: index },
  '/lcp': {
    rate: 0.2,
    breaks: 'Largest Contentful Paint: the hero image is held 6–10 s',
    handle: (context) =>
      page(
        context,
        'Largest Contentful Paint',
        `<img class="hero" src="/asset/hero?delay=${context.bad ? between(6000, 10_000) : 0}" width="1200" height="600" alt="Hero banner">`,
      ),
  },
  '/cls': {
    rate: 0.2,
    // A shift scores by how much of the window moves and how far, against the window's larger
    // side. Full-height banners above content at least a window high, two of them 0.5 s apart so
    // Chrome adds them up, keep the score well above 0.25 on wide desktop windows too.
    breaks: 'Cumulative Layout Shift: two banners push the content down 1.5 s and 2 s after load',
    handle: (context) =>
      page(
        context,
        'Cumulative Layout Shift',
        `<p class="fill">${'Content that moves when the banner arrives. '.repeat(40)}</p>`,
        context.bad
          ? `const addBanner = () => { const banner = document.createElement('div'); banner.className = 'banner'; banner.textContent = 'Late banner'; document.querySelector('main').prepend(banner) }
setTimeout(addBanner, 1500)
setTimeout(addBanner, 2000)`
          : '',
      ),
  },
  '/ttfb': {
    rate: 0.2,
    breaks: 'time to first byte: the HTML is held 3–8 s',
    handle: async (context) => {
      if (context.bad) await sleep(between(3000, 8000))
      return page(context, 'Time to first byte', '<p>Page served.</p>')
    },
  },
  '/backend': {
    rate: 0.2,
    // Never quote the loaded text here: the bar would then pass a content check on the bad path.
    breaks: 'a backend request: /api/data returns a 5xx and the page keeps showing its loader',
    handle: (context) =>
      page(
        context,
        'Backend requests',
        `<p id="status" class="loader">Loading…</p>
<table id="data" hidden><thead><tr><th>Order</th><th>Customer</th><th>Total</th><th>Status</th></tr></thead><tbody></tbody></table>`,
        // A failed request is swallowed on purpose: the page never says it failed, the loader just stays.
        `const show = ({ orders }) => {
  const rows = document.querySelector('#data tbody')
  for (const order of orders) {
    const row = rows.insertRow()
    for (const value of [order.id, order.customer, order.total.toFixed(2), order.status]) row.insertCell().textContent = value
  }
  document.getElementById('data').hidden = false
  const status = document.getElementById('status')
  status.classList.remove('loader')
  status.textContent = 'Data loaded'
}
fetch('/api/data?mode=${context.bad ? 'bad' : 'ok'}')
  .then((response) => { if (response.ok) return response.json().then(show) })
  .catch(() => {})`,
      ),
  },
  '/js-error': {
    rate: 0.2,
    breaks: 'JavaScript: an uncaught error is thrown after load',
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
    // Never quote the status text here: the bar would then pass a content check on the bad path.
    breaks: 'content validation: the expected status text is replaced',
    handle: (context) =>
      page(context, 'Content check', `<p id="state">${context.bad ? 'Degraded service' : 'All systems normal'}</p>`),
  },
  '/timeout': {
    rate: 0.2,
    breaks: 'availability: the HTML is held 75 s, past the browser monitor’s 60 s wait',
    handle: async (context) => {
      if (context.bad) await sleep(75_000)
      return page(context, 'Timeout', '<p>Page served.</p>')
    },
  },
  '/heavy': {
    rate: 0.2,
    breaks: 'load time: 30 images are each held up to 1.5 s',
    handle: (context) => {
      const tiles = Array.from(
        { length: 30 },
        (_, tile) =>
          `<img src="/asset/tile?n=${tile}&amp;delay=${context.bad ? between(200, 1500) : 0}" width="120" height="80" alt="Tile ${tile + 1}">`,
      )
      return page(context, 'Heavy page', `<div class="tiles">${tiles.join('')}</div>`)
    },
  },
  // Never quote the success text in these: the bar would then pass a content check on the bad path.
  '/checkout/1': {
    ...CHECKOUT,
    breaks: 'a clickpath: each of the 3 steps can fail on its own; this one can’t load the cart',
    handle: checkout(1),
  },
  '/checkout/2': { ...CHECKOUT, entry: '/checkout/1', breaks: 'a clickpath: step 2 can’t take the payment', handle: checkout(2) },
  '/checkout/3': { ...CHECKOUT, entry: '/checkout/1', breaks: 'a clickpath: step 3 reports that the order failed', handle: checkout(3) },
  '/api/status': {
    rate: 0.2,
    breaks: 'the HTTP status: 500 or 503 (?code= forces one)',
    handle: (context) => {
      const forced = intParam(context.url, 'code', 0, 599)
      if (forced >= 200) return json(context, { status: forced }, forced)
      const status = context.bad ? (Math.random() < 0.5 ? 500 : 503) : 200
      return json(context, { status }, status)
    },
  },
  '/api/data': {
    rate: 0.2,
    breaks: 'the HTTP status: a random 500, 502, 503 or 504',
    handle: (context) =>
      context.bad
        ? json(context, { error: 'Backend unavailable' }, [500, 502, 503, 504][Math.floor(Math.random() * 4)])
        : json(context, { orders: ORDERS }),
  },
  '/api/slow': {
    rate: 0.2,
    breaks: 'HTTP response time: the JSON is held 2–6 s',
    handle: async (context) => {
      if (context.bad) await sleep(between(2000, 6000))
      return json(context, { ok: true })
    },
  },
  '/api/redirect': {
    rate: 0,
    link: '/api/redirect?n=5',
    breaks: 'nothing; every request redirects n times (0–20)',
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
    return route.handle({ url, route, ...decide(url, route), nonce: crypto.randomUUID() })
  },
}
