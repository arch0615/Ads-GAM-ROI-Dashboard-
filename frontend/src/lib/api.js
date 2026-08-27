// Thin fetch wrapper. Uses same-origin credentials so the session
// cookie set by the API travels on every request. Throws { status,
// error } on non-2xx so caller code can `try/catch` cleanly.

export async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/json',
      ...(opts.headers || {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  const data = text ? safeParse(text) : null;
  if (!res.ok) {
    const err = new Error(data?.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.body = data;
    throw err;
  }
  return data;
}

function safeParse(s) {
  try { return JSON.parse(s); } catch { return null; }
}
