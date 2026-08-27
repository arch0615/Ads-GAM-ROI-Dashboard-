// Thin wrapper around the Google OAuth 2.0 endpoints + Google Ads API
// v18 REST surface we need. We deliberately don't pull in
// google-ads-api / google-ads-node — those drag in gRPC and a big
// dep tree, and the surface we use here is small:
//
//   1. buildAuthUrl(state)         → URL for the consent screen
//   2. exchangeCode(code)          → { refresh_token, access_token }
//   3. refreshAccessToken(rt)      → { access_token, expires_in }
//   4. listAccessibleCustomers(at) → array of "customers/NNNNN"
//   5. gaqlSearchStream(...)       → GAQL against a specific customer
//   6. mutateCampaignBudget(...)   → set a campaign's CPA target/budget
//   7. mutateCampaignStatus(...)   → PAUSED / ENABLED
//   8. mutateNegativeKeywords(...) → negate a placement URL

const ADS_API_VERSION = 'v18';
const ADS_API_ROOT = `https://googleads.googleapis.com/${ADS_API_VERSION}`;
const OAUTH_AUTHORIZE = 'https://accounts.google.com/o/oauth2/v2/auth';
const OAUTH_TOKEN = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/adwords';

function requireEnv() {
  const clientId = process.env.GOOGLE_ADS_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_ADS_CLIENT_SECRET;
  const developerToken = process.env.GOOGLE_ADS_DEVELOPER_TOKEN;
  const redirectUri = process.env.GOOGLE_ADS_REDIRECT_URI;
  if (!clientId || !clientSecret || !developerToken || !redirectUri) {
    const err = new Error('Google Ads integration not configured');
    err.status = 503;
    err.publicMessage =
      'Google Ads integration not configured on the server. Check GOOGLE_ADS_* env vars.';
    throw err;
  }
  return { clientId, clientSecret, developerToken, redirectUri };
}

function buildAuthUrl(state) {
  const { clientId, redirectUri } = requireEnv();
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPE,
    // access_type=offline + prompt=consent guarantees we get a
    // refresh_token even for accounts that have granted consent
    // before. Without prompt=consent Google will skip the consent
    // step and NOT issue a refresh_token on subsequent authorisations.
    access_type: 'offline',
    include_granted_scopes: 'true',
    prompt: 'consent',
    state,
  });
  return `${OAUTH_AUTHORIZE}?${params.toString()}`;
}

async function exchangeCode(code) {
  const { clientId, clientSecret, redirectUri } = requireEnv();
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    code,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
  });
  const res = await fetch(OAUTH_TOKEN, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      `token exchange failed: ${data.error || res.status}${data.error_description ? ` (${data.error_description})` : ''}`,
    );
  }
  if (!data.refresh_token) {
    throw new Error(
      'Google did not return a refresh_token. The user may have previously authorised this app without prompt=consent; revoke access in myaccount.google.com/permissions and retry.',
    );
  }
  return {
    refreshToken: data.refresh_token,
    accessToken: data.access_token,
    expiresIn: data.expires_in,
  };
}

async function refreshAccessToken(refreshToken) {
  const { clientId, clientSecret } = requireEnv();
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });
  const res = await fetch(OAUTH_TOKEN, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`refresh failed: ${data.error || res.status}`);
  }
  return { accessToken: data.access_token, expiresIn: data.expires_in };
}

function stripDashes(cid) {
  return String(cid).replace(/-/g, '');
}

function adsHeaders(accessToken, loginCustomerId) {
  const { developerToken } = requireEnv();
  const h = {
    Authorization: `Bearer ${accessToken}`,
    'developer-token': developerToken,
  };
  if (loginCustomerId) h['login-customer-id'] = stripDashes(loginCustomerId);
  return h;
}

async function adsGet(path, accessToken, loginCustomerId) {
  const res = await fetch(`${ADS_API_ROOT}${path}`, {
    headers: adsHeaders(accessToken, loginCustomerId),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(
      `Google Ads GET ${path}: ${data?.error?.message || res.status}`,
    );
    err.details = data;
    throw err;
  }
  return data;
}

async function listAccessibleCustomers(accessToken) {
  const data = await adsGet('/customers:listAccessibleCustomers', accessToken);
  return (data.resourceNames || []).map((rn) => rn.split('/')[1]);
}

// Paged GAQL search. Iterates nextPageToken so the caller gets every
// row. Cap set to 100 pages (10M rows at Google's 10k/page) — safety
// belt against runaway queries.
async function gaqlSearch({ customerId, accessToken, loginCustomerId, query }) {
  const url = `${ADS_API_ROOT}/customers/${stripDashes(customerId)}/googleAds:search`;
  const headers = { ...adsHeaders(accessToken, loginCustomerId), 'content-type': 'application/json' };
  const out = [];
  let pageToken;
  for (let page = 0; page < 100; page += 1) {
    const body = pageToken ? { query, pageToken } : { query };
    const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(
        `Google Ads search: ${data?.error?.message || res.status}`,
      );
      err.details = data;
      throw err;
    }
    if (Array.isArray(data.results)) out.push(...data.results);
    if (!data.nextPageToken) break;
    pageToken = data.nextPageToken;
  }
  return out;
}

// Generic mutate. `resource` is e.g. 'campaigns', 'campaignCriteria'.
async function mutate({ customerId, accessToken, loginCustomerId, resource, operations }) {
  const url = `${ADS_API_ROOT}/customers/${stripDashes(customerId)}/${resource}:mutate`;
  const headers = { ...adsHeaders(accessToken, loginCustomerId), 'content-type': 'application/json' };
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ operations, partialFailure: true }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(
      `Google Ads mutate ${resource}: ${data?.error?.message || res.status}`,
    );
    err.details = data;
    throw err;
  }
  return {
    results: data.results || [],
    partialFailureError: data.partialFailureError || null,
  };
}

module.exports = {
  buildAuthUrl,
  exchangeCode,
  refreshAccessToken,
  listAccessibleCustomers,
  gaqlSearch,
  mutate,
  stripDashes,
};
