import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import site from '../src/index'

// A minute outside the default periodic window (the first 10 minutes of every hour, UTC),
// so only the random share and forced modes decide the path.
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-18T10:30:00Z'))
})
afterEach(() => vi.useRealTimers())

/** Runs a request to the end, skipping the server's delays, and reports how long they would have taken. */
async function get(path: string) {
  const start = Date.now()
  const pending = site.fetch(new Request(`https://test.example${path}`, { redirect: 'manual' }))
  await vi.runAllTimersAsync()
  const response = await pending
  return { response, body: await response.text(), elapsed: Date.now() - start }
}

type Expectation = { status: number | number[]; body: RegExp }

const cases: Array<[path: string, ok: Expectation, bad: Expectation]> = [
  ['/lcp', { status: 200, body: /hero\?delay=0"/ }, { status: 200, body: /hero\?delay=([6-9]\d{3}|10000)"/ }],
  ['/cls', { status: 200, body: /^(?![\s\S]*Late banner)/ }, { status: 200, body: /Late banner/ }],
  ['/backend', { status: 200, body: /api\/data\?mode=ok/ }, { status: 200, body: /api\/data\?mode=bad/ }],
  ['/js-error', { status: 200, body: /^(?![\s\S]*throw new Error)/ }, { status: 200, body: /throw new Error/ }],
  ['/content', { status: 200, body: /All systems normal/ }, { status: 200, body: /Degraded service/ }],
  ['/heavy', { status: 200, body: /tile\?n=29&amp;delay=0"/ }, { status: 200, body: /tile\?n=29&amp;delay=\d{3,4}"/ }],
  ['/checkout/1', { status: 200, body: /id="continue"/ }, { status: 200, body: /^(?![\s\S]*id="continue")/ }],
  ['/checkout/2', { status: 200, body: /id="continue"/ }, { status: 200, body: /^(?![\s\S]*id="continue")/ }],
  ['/checkout/3', { status: 200, body: /Order placed/ }, { status: 200, body: /^(?![\s\S]*Order placed)[\s\S]*Order failed/ }],
  ['/api/status', { status: 200, body: /"status":200/ }, { status: [500, 503], body: /"status":50[03]/ }],
  ['/api/data', { status: 200, body: /"customer"/ }, { status: [500, 502, 503, 504], body: /"error"/ }],
]

describe.each(cases)('%s', (path, ok, bad) => {
  it.each([
    ['ok', ok],
    ['bad', bad],
  ] as const)('takes the %s path when forced', async (mode, expected) => {
    const { response, body } = await get(`${path}?mode=${mode}`)
    expect(response.headers.get('x-scenario')).toBe(mode)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect([expected.status].flat()).toContain(response.status)
    expect(body).toMatch(expected.body)
  })
})

describe('delays', () => {
  it.each([
    ['/ttfb', 3000, 8000],
    ['/api/slow', 2000, 6000],
    ['/timeout', 75_000, 75_000],
  ])('%s holds the response on the bad path only', async (path, min, max) => {
    const bad = await get(`${path}?mode=bad`)
    expect(bad.elapsed).toBeGreaterThanOrEqual(min)
    expect(bad.elapsed).toBeLessThanOrEqual(max)
    expect((await get(`${path}?mode=ok`)).elapsed).toBe(0)
  })

  it('caps an asset delay at 30 s', async () => {
    expect((await get('/asset/hero?delay=999999')).elapsed).toBe(30_000)
  })
})

describe('rate', () => {
  it('never misbehaves at rate 0 and always at rate 1', async () => {
    expect((await get('/content?rate=0')).response.headers.get('x-scenario')).toBe('ok')
    expect((await get('/content?rate=1')).response.headers.get('x-scenario')).toBe('bad')
  })
})

describe('periodic window', () => {
  const scenario = async (path: string) => (await get(path)).response.headers.get('x-scenario')

  it('is bad inside the window and good after it', async () => {
    vi.setSystemTime(new Date('2026-12-18T10:05:00Z'))
    expect(await scenario('/content?rate=0')).toBe('bad')
    vi.setSystemTime(new Date('2026-12-18T10:15:00Z'))
    expect(await scenario('/content?rate=0')).toBe('ok')
  })

  it('follows a custom period and window, and turns off with period=0', async () => {
    vi.setSystemTime(new Date('2026-12-18T10:25:00Z'))
    expect(await scenario('/content?rate=0&period=30&window=5')).toBe('ok')
    vi.setSystemTime(new Date('2026-12-18T10:32:00Z'))
    expect(await scenario('/content?rate=0&period=30&window=5')).toBe('bad')
    expect(await scenario('/content?rate=0&period=0')).toBe('ok')
  })

  it('leaves pages that never misbehave alone', async () => {
    vi.setSystemTime(new Date('2026-12-18T10:05:00Z'))
    expect(await scenario('/')).toBe('ok')
  })

  it('is off for checkout unless asked for', async () => {
    vi.setSystemTime(new Date('2026-12-18T10:05:00Z'))
    expect(await scenario('/checkout/2?rate=0')).toBe('ok')
    expect(await scenario('/checkout/2?rate=0&period=60')).toBe('bad')
  })
})

describe('path bar', () => {
  it('says which path a load took and why', async () => {
    const { body } = await get('/cls?mode=bad')
    expect(body).toContain('This load took the bad path</strong> (forced with ?mode=bad)')
    expect(body).toContain('href="?rate=0">Window only')
  })

  it('does not repeat the text a content check looks for', async () => {
    expect((await get('/content?mode=bad')).body).not.toContain('All systems normal')
  })

  it('carries the path parameters from checkout step 1 to step 2 and drops others', async () => {
    const { body } = await get('/checkout/1?mode=ok&period=60&utm=x')
    expect(body).toContain('href="/checkout/2?mode=ok&amp;period=60"')
  })
})

describe('HTTP helpers', () => {
  it('returns a forced status code', async () => {
    expect((await get('/api/status?code=404')).response.status).toBe(404)
  })

  it('redirects one hop at a time until n reaches 0', async () => {
    const hop = await get('/api/redirect?n=2')
    expect(hop.response.status).toBe(302)
    expect(hop.response.headers.get('location')).toBe('/api/redirect?n=1')
    expect((await get('/api/redirect?n=0')).response.status).toBe(200)
  })

  it('answers unknown paths with 404', async () => {
    expect((await get('/nope')).response.status).toBe(404)
  })
})

describe('pages', () => {
  it('send a nonce-based CSP that matches their inline script', async () => {
    const { response, body } = await get('/backend?mode=ok')
    const csp = response.headers.get('content-security-policy') ?? ''
    const nonce = /'nonce-([\w-]+)'/.exec(csp)?.[1]
    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).not.toContain('unsafe-inline')
    expect(body).toContain(`<script nonce="${nonce}">`)
  })

  it('link every scenario from the index', async () => {
    const { body } = await get('/')
    for (const path of ['/lcp', '/cls', '/ttfb', '/backend', '/checkout/1', '/api/redirect?n=5']) {
      expect(body).toContain(`href="${path}"`)
    }
    expect(body).not.toMatch(/href="\/checkout\/[23]"/)
  })
})
