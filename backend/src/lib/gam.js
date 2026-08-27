// Google Ad Manager v202411 REST client.
//
// Auth is by service-account JWT bearer: sign a JWT with the SA's
// private key, exchange it for an access_token at oauth2.googleapis.com,
// then hit https://admanager.googleapis.com/v1/networks/... with a
// Bearer token.
//
// GAM's Report Service is async: create → run → poll operation →
// fetchRows. See runReport() below.

const crypto = require('crypto');

const GAM_BASE = 'https://admanager.googleapis.com/v1';
const OAUTH_TOKEN = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/admanager';

// Serialise GAM calls a bit — the Report API has tight quotas and
// bursty callers get 429'd. 350ms is enough breathing room to keep
// our concurrent bursts under the rate limit.
let gamQueue = Promise.resolve();
const MIN_INTERVAL_MS = 350;
let lastCallAt = 0;

function b64url(buf) {
  return Buffer.from(buf)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function buildJwt(sa) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT' };
  const claim = {
    iss: sa.client_email,
    scope: SCOPE,
    aud: OAUTH_TOKEN,
    iat: now,
    exp: now + 3600,
  };
  const unsigned = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claim))}`;
  const key = sa.private_key.replace(/\\n/g, '\n');
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsigned);
  signer.end();
  const sig = signer.sign(key);
  return `${unsigned}.${b64url(sig)}`;
}

async function getAccessToken(sa) {
  const jwt = buildJwt(sa);
  const res = await fetch(OAUTH_TOKEN, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`GAM token: ${data.error || res.status}`);
  }
  return data.access_token;
}

async function gamFetch(url, init) {
  await gamQueue;
  let release;
  gamQueue = new Promise((r) => (release = r));
  try {
    const since = Date.now() - lastCallAt;
    if (since < MIN_INTERVAL_MS) {
      await new Promise((r) => setTimeout(r, MIN_INTERVAL_MS - since));
    }
    lastCallAt = Date.now();
    return await fetch(url, init);
  } finally {
    release();
  }
}

async function gamJson(url, init) {
  const res = await gamFetch(url, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`GAM ${res.status}: ${data?.error?.message || 'unknown'}`);
    err.details = data;
    throw err;
  }
  return data;
}

// Report Service. Runs a HISTORICAL report and returns a flat rows
// array. `dateRange` is `{ fixed: { startDate, endDate } }` where each
// date is `{ year, month, day }`.
async function runReport({ networkCode, accessToken, dimensions, metrics, dateRange }) {
  const auth = { Authorization: `Bearer ${accessToken}` };
  // 1. Create a DRAFT report
  const created = await gamJson(`${GAM_BASE}/networks/${networkCode}/reports`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({
      visibility: 'DRAFT',
      reportDefinition: { reportType: 'HISTORICAL', dimensions, metrics, dateRange },
    }),
  });
  const reportName = created.name;
  if (!reportName) throw new Error('GAM create: no report name in response');

  // 2. Kick off a run
  const opJson = await gamJson(`${GAM_BASE}/${reportName}:run`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({}),
  });
  const opName = opJson.name;
  if (!opName) throw new Error('GAM run: no operation name');

  // 3. Poll (up to 60 s)
  let resultName;
  for (let i = 0; i < 30; i += 1) {
    await new Promise((r) => setTimeout(r, 2000));
    const op = await gamJson(`${GAM_BASE}/${opName}`, { headers: auth });
    if (op.done) {
      if (op.error) {
        throw new Error(`GAM report op: ${op.error.message}`);
      }
      resultName = op.response?.reportResult?.name || op.response?.name;
      break;
    }
  }
  if (!resultName) throw new Error('GAM report timed out (60s)');

  // 4. fetchRows (paged)
  const allRows = [];
  let pageToken;
  do {
    const u = new URL(`${GAM_BASE}/${resultName}:fetchRows`);
    if (pageToken) u.searchParams.set('pageToken', pageToken);
    u.searchParams.set('pageSize', '1000');
    const page = await gamJson(u.toString(), { headers: auth });
    for (const r of page.rows || []) {
      allRows.push(r);
    }
    pageToken = page.nextPageToken;
  } while (pageToken);

  return allRows;
}

// GAM revenue is returned in "micros" (whole units × 1_000_000) with a
// currency code metadata. Small helper: turn a metric row's value into
// a plain float.
function metricValue(v) {
  if (!v) return 0;
  if (v.intValue != null) return Number(v.intValue);
  if (v.microValue != null) return Number(v.microValue) / 1_000_000;
  if (v.doubleValue != null) return Number(v.doubleValue);
  return 0;
}

function dimensionValue(v) {
  if (!v) return '';
  if (v.stringValue != null) return String(v.stringValue);
  if (v.intValue != null) return String(v.intValue);
  return '';
}

module.exports = { getAccessToken, runReport, metricValue, dimensionValue };
