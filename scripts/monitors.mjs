// Creates or updates the HTTP and network availability monitors for this site through the
// Dynatrace platform Synthetic API (/platform/synthetic/v1, early adopter). Run with
// `npm run monitors`, or `npm run monitors -- /api/status` for the monitors whose name ends with
// the argument. Safe to re-run: monitors are matched by name.
const SITE = 'https://synthetic-test-site.vercel.app'
const HOST = new URL(SITE).host
const PREFIX = 'synthetic-test-site · '

const envUrl = process.env.DT_ENV_URL?.replace(/\/+$/, '')
const token = process.env.DT_API_TOKEN
if (!envUrl || !token) fail('Set DT_ENV_URL and DT_API_TOKEN in .env.')
if (!envUrl.startsWith('https://')) fail('DT_ENV_URL must start with https://.')
if (!envUrl.includes('.apps.')) fail('DT_ENV_URL must be the platform host, with ".apps." (e.g. https://abc123.apps.dynatrace.com).')

function fail(message) {
  console.error(message)
  process.exit(1)
}

async function api(method, path, body) {
  const response = await fetch(`${envUrl}/platform/synthetic/v1${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text}`)
  return text ? JSON.parse(text) : undefined
}

const usable = (location) => location.status === 'ENABLED' && !['DELETED', 'COMING_SOON'].includes(location.stage)
const can = (location, ...capabilities) => capabilities.every((capability) => location.capabilities?.includes(capability))

async function hasHealthyNode(location) {
  const { nodes = [] } = await api('GET', `/locations/${location.id}`)
  for (const node of nodes) if ((await api('GET', `/nodes/${node}`)).healthCheckStatus === 'Ok') return true
  return false
}

async function pickLocations() {
  const { locations } = await api('GET', '/locations')
  const sorted = locations.filter(usable).sort((a, b) => a.id.localeCompare(b.id))
  const http = sorted.find((location) => location.type === 'PUBLIC' && can(location, 'HTTP'))
  let nam
  for (const location of sorted.filter((candidate) => candidate.type === 'PRIVATE' && can(candidate, 'TCP', 'DNS'))) {
    if (await hasHealthyNode(location)) {
      nam = location
      break
    }
  }
  if (!http) fail('No enabled public location with HTTP capability.')
  console.log(`HTTP location: ${http.name} (${http.id})`)
  console.log(nam ? `NAM location: ${nam.name} (${nam.id})` : 'NAM: no enabled private location with TCP and DNS and a healthy node; skipping NAM monitors.')
  return { http: http.id, nam: nam?.id }
}

const outageHandling = { globalOutages: true, localOutages: true }

function httpMonitor(path, location, extra = {}) {
  return {
    type: 'HTTP',
    name: `${PREFIX}HTTP ${path.split('?')[0]}`,
    enabled: true,
    frequencyMin: 5,
    locations: [location],
    steps: [
      {
        name: path,
        url: `${SITE}${path}`,
        methodType: 'GET',
        requestTimeout: 10,
        constraints: [{ type: 'HTTP_STATUSES', properties: { operator: '<', value: '400' } }],
        configuration: { followRedirects: true },
      },
    ],
    outageHandling,
    ...extra,
  }
}

function namMonitor(location) {
  const allSucceed = { type: 'SUCCESS_RATE_PERCENT', properties: { operator: '>=', value: '100' } }
  return {
    type: 'NETWORK_AVAILABILITY',
    name: `${PREFIX}NAM vercel host`,
    enabled: true,
    frequencyMin: 5,
    locations: [location],
    steps: [
      { name: 'TCP 443', requestType: 'TCP', targetList: [HOST], properties: { TCP_PORT_RANGES: '443' }, constraints: [allSucceed], requestConfigurations: [{ constraints: [] }] },
      {
        name: 'DNS A',
        requestType: 'DNS',
        targetList: [HOST],
        properties: { DNS_RECORD_TYPES: 'A' },
        constraints: [allSucceed],
        requestConfigurations: [{ constraints: [{ type: 'DNS_STATUS_CODE', properties: { operator: '=', status: 'NOERROR' } }] }],
      },
    ],
    outageHandling,
  }
}

const only = process.argv[2]
const locations = await pickLocations()
const monitors = [
  httpMonitor('/api/status', locations.http),
  httpMonitor('/api/data', locations.http),
  // Thresholds are in seconds for HTTP monitors; the bad path takes 2 to 6 s. Steps count from 1.
  httpMonitor('/api/slow', locations.http, {
    performanceThresholds: { enabled: true, thresholds: [{ type: 'STEP', stepIndex: 1, threshold: 1.5 }] },
  }),
  httpMonitor('/api/redirect?n=5', locations.http),
  ...(locations.nam ? [namMonitor(locations.nam)] : []),
].filter((monitor) => !only || monitor.name.endsWith(only))

// ponytail: the list shows a new monitor only a few seconds after it is created, so a re-run right
// after a create can duplicate it. Wait a minute between runs.
const existing = await api('GET', `/monitors?monitor-selector=${encodeURIComponent('type(HTTP,NETWORK_AVAILABILITY)')}`)
if (existing.nextPageKey) fail('The monitor list has more than one page; matching by name could miss monitors.')
const idByName = new Map(existing.monitors.map((monitor) => [monitor.name, monitor.id]))

let failed = false
for (const monitor of monitors) {
  try {
    const id = idByName.get(monitor.name)
    if (id) await api('PUT', `/monitors/${id}`, monitor)
    const created = id ? undefined : await api('POST', '/monitors', monitor)
    console.log(`${id ? 'updated' : 'created'}: ${monitor.name} (${id ?? created.id})`)
  } catch (error) {
    failed = true
    console.error(`failed: ${monitor.name}\n  ${error.message}`)
  }
}
process.exit(failed ? 1 : 0)
