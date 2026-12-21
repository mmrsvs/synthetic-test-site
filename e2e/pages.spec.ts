// Loads each scenario page in Chrome and checks the effect it exists for, on both paths. Every
// test forces its path with ?mode=, so the hourly window and the random share never decide it.
import { errors, expect, test, type Page } from '@playwright/test'

type LcpEntry = PerformanceEntry & { element: Element | null }
type ShiftEntry = PerformanceEntry & { value: number; hadRecentInput: boolean }

/** The latest LCP entry, read from the buffered observer in the page. */
const latestLcp = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<{ tag?: string; ms: number } | null>((resolve) => {
        new PerformanceObserver((list) => {
          const entry = list.getEntries().at(-1) as LcpEntry
          resolve({ tag: entry.element?.tagName, ms: entry.startTime })
        }).observe({ type: 'largest-contentful-paint', buffered: true })
        setTimeout(() => resolve(null), 200)
      }),
  )

/** LCP in ms once the hero image is the LCP element; its entry can land a frame after load. */
async function heroLcp(page: Page) {
  await expect.poll(async () => (await latestLcp(page))?.tag, { timeout: 20_000 }).toBe('IMG')
  return (await latestLcp(page))!.ms
}

const layoutShift = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        new PerformanceObserver((list) => {
          const shifts = list.getEntries() as ShiftEntry[]
          resolve(shifts.reduce((sum, shift) => sum + (shift.hadRecentInput ? 0 : shift.value), 0))
        }).observe({ type: 'layout-shift', buffered: true })
        setTimeout(() => resolve(0), 200)
      }),
  )

const navigationTiming = (page: Page) =>
  page.evaluate(() => (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).toJSON() as PerformanceNavigationTiming)

/**
 * When the real response headers arrived, in ms. Vercel sends browsers an empty 103 Early Hints
 * response first, and Chrome counts that as responseStart (the browser's TTFB), so the delay only
 * shows here. Without a 103, as on the local server, both are the same.
 */
const finalResponseStart = (page: Page) =>
  page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming & { finalResponseHeadersStart?: number }
    return nav.finalResponseHeadersStart || nav.responseStart
  })

/** Load time in ms; loadEventEnd stays 0 until the load handlers finish, so wait for it first. */
async function loadTime(page: Page) {
  await expect.poll(async () => (await navigationTiming(page)).loadEventEnd).toBeGreaterThan(0)
  return (await navigationTiming(page)).loadEventEnd
}

test.describe('/lcp', () => {
  test('bad path: the hero image is the LCP element and paints after 6 s', async ({ page }) => {
    await page.goto('/lcp?mode=bad')
    expect(await heroLcp(page)).toBeGreaterThanOrEqual(6000)
  })

  test('good path: the hero image paints within 2.5 s', async ({ page }) => {
    await page.goto('/lcp?mode=ok')
    expect(await heroLcp(page)).toBeLessThan(2500)
  })
})

test.describe('/cls', () => {
  test('bad path: the late banners shift the layout by 0.25 or more', async ({ page }) => {
    await page.goto('/cls?mode=bad')
    await page.waitForTimeout(2500)
    await expect(page.locator('.banner')).toHaveCount(2)
    expect(await layoutShift(page)).toBeGreaterThanOrEqual(0.25)
  })

  test('bad path: still 0.25 or more at 1920 x 1080, a common desktop monitor size', async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 })
    await page.goto('/cls?mode=bad')
    await page.waitForTimeout(2500)
    expect(await layoutShift(page)).toBeGreaterThanOrEqual(0.25)
  })

  test('good path: nothing shifts', async ({ page }) => {
    await page.goto('/cls?mode=ok')
    await page.waitForTimeout(2500)
    expect(await layoutShift(page)).toBeLessThan(0.01)
  })
})

test.describe('/ttfb', () => {
  test('bad path: the response arrives after 3 s', async ({ page }) => {
    await page.goto('/ttfb?mode=bad')
    expect(await finalResponseStart(page)).toBeGreaterThanOrEqual(3000)
  })

  test('good path: the response arrives within 1 s', async ({ page }) => {
    await page.goto('/ttfb?mode=ok')
    expect(await finalResponseStart(page)).toBeLessThan(1000)
  })
})

test.describe('/backend', () => {
  test('bad path: /api/data answers a 5xx and the page keeps loading', async ({ page }) => {
    const data = page.waitForResponse((response) => response.url().includes('/api/data'))
    await page.goto('/backend?mode=bad')
    expect([500, 502, 503, 504]).toContain((await data).status())
    await page.waitForTimeout(2000)
    await expect(page.locator('#status')).toHaveText('Loading…')
    await expect(page.locator('#data')).toBeHidden()
  })

  test('good path: /api/data answers 200 and the page shows the data', async ({ page }) => {
    const data = page.waitForResponse((response) => response.url().includes('/api/data'))
    await page.goto('/backend?mode=ok')
    expect((await data).status()).toBe(200)
    await expect(page.locator('#status')).toHaveText('Data loaded')
    await expect(page.locator('#data tbody tr')).toHaveCount(3)
  })
})

test.describe('/js-error', () => {
  test('bad path: an uncaught error fires after load', async ({ page }) => {
    const error = page.waitForEvent('pageerror')
    await page.goto('/js-error?mode=bad')
    expect((await error).message).toContain('Synthetic test error')
  })

  test('good path: no error fires', async ({ page }) => {
    const pageErrors: Error[] = []
    page.on('pageerror', (error) => pageErrors.push(error))
    await page.goto('/js-error?mode=ok')
    await page.waitForTimeout(1500)
    expect(pageErrors).toEqual([])
  })
})

test.describe('/content', () => {
  test('bad path: the expected text is gone and the degraded text shows', async ({ page }) => {
    await page.goto('/content?mode=bad')
    await expect(page.getByText('Degraded service')).toBeVisible()
    await expect(page.locator('body')).not.toContainText('All systems normal')
  })

  test('good path: the expected text shows', async ({ page }) => {
    await page.goto('/content?mode=ok')
    await expect(page.getByText('All systems normal')).toBeVisible()
  })
})

test.describe('/heavy', () => {
  test('bad path: the page takes 1 s or more to load', async ({ page }) => {
    await page.goto('/heavy?mode=bad')
    expect(await loadTime(page)).toBeGreaterThanOrEqual(1000)
  })

  test('good path: the page loads within 1 s', async ({ page }) => {
    await page.goto('/heavy?mode=ok')
    expect(await loadTime(page)).toBeLessThan(1000)
  })
})

test.describe('/checkout', () => {
  for (const step of [1, 2]) {
    test(`bad path: step ${step} has no way on`, async ({ page }) => {
      await page.goto(`/checkout/${step}?mode=bad`)
      await expect(page.getByRole('heading', { name: `Checkout step ${step}` })).toBeVisible()
      await expect(page.locator('#continue')).toHaveCount(0)
    })
  }

  test('bad path: step 3 reports the order failed', async ({ page }) => {
    await page.goto('/checkout/3?mode=bad')
    await expect(page.locator('#result')).toHaveText('Order failed')
  })

  test('good path: the clickpath reaches the order', async ({ page }) => {
    await page.goto('/checkout/1?mode=ok')
    await page.locator('#continue').click()
    await page.locator('#continue').click()
    await expect(page.getByText('Order placed')).toBeVisible()
  })
})

test.describe('/timeout', () => {
  test('bad path: the page outlasts a 60 s page-load wait', { tag: '@slow' }, async ({ page }) => {
    const outcome = await page.goto('/timeout?mode=bad', { timeout: 61_000 }).catch((thrown: unknown) => thrown)
    expect(outcome).toBeInstanceOf(errors.TimeoutError)
  })

  test('good path: the page loads', async ({ page }) => {
    expect((await page.goto('/timeout?mode=ok'))?.status()).toBe(200)
  })
})

// /timeout is left out: its bad path holds the page for 75 s.
const BAR_PAGES = ['/lcp', '/cls', '/ttfb', '/backend', '/js-error', '/content', '/heavy', '/checkout/1', '/checkout/2', '/checkout/3']

test.describe('path bar', () => {
  for (const path of BAR_PAGES) {
    for (const mode of ['bad', 'ok'] as const) {
      test(`${path} says it took the ${mode} path`, async ({ page }) => {
        const response = await page.goto(`${path}?mode=${mode}`, { waitUntil: 'domcontentloaded' })
        expect(response?.headers()['x-scenario']).toBe(mode)
        const bar = page.locator('.path')
        await expect(bar).toContainText(`This load took the ${mode === 'bad' ? 'bad' : 'good'} path`)
        if (mode === 'bad') await expect(bar).toHaveClass(/\bbad\b/)
        else await expect(bar).not.toHaveClass(/\bbad\b/)
      })
    }
  }
})
