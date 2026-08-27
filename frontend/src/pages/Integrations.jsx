// Integrations: Google Ads + Google Ad Manager connection lists.

import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { fmtDateTime } from '../lib/format.js';

export default function Integrations() {
  const { activeTenantId } = useAuth();
  const [ads, setAds] = useState([]);
  const [gam, setGam] = useState([]);
  const [error, setError] = useState(null);
  const [showGamForm, setShowGamForm] = useState(false);

  async function load() {
    if (!activeTenantId) return;
    try {
      const [a, g] = await Promise.all([
        api(`/api/tenants/${activeTenantId}/google-accounts`),
        api(`/api/tenants/${activeTenantId}/gam-accounts`),
      ]);
      setAds(a); setGam(g);
    } catch (e) { setError(e.message); }
  }
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [activeTenantId]);

  async function connectAds() {
    try {
      const { url } = await api(`/api/tenants/${activeTenantId}/google-accounts/oauth-url`);
      window.location.href = url;
    } catch (e) { alert(e.message); }
  }

  async function syncAds(id) {
    await api(`/api/tenants/${activeTenantId}/google-accounts/${id}/sync`, { method: 'POST' });
    setTimeout(load, 500);
  }
  async function disconnectAds(id) {
    if (!confirm('Disconnect this account?')) return;
    await api(`/api/tenants/${activeTenantId}/google-accounts/${id}`, { method: 'DELETE' });
    await load();
  }
  async function syncGam(id) {
    await api(`/api/tenants/${activeTenantId}/gam-accounts/${id}/sync`, { method: 'POST' });
    setTimeout(load, 500);
  }
  async function disconnectGam(id) {
    if (!confirm('Disconnect this GAM network?')) return;
    await api(`/api/tenants/${activeTenantId}/gam-accounts/${id}`, { method: 'DELETE' });
    await load();
  }

  return (
    <div>
      <div className="page-header"><h2>Integrations</h2></div>
      {error && <div className="error">{error}</div>}

      <div className="card">
        <div className="card-header">
          <h3>Google Ads</h3>
          <button type="button" onClick={connectAds}>Connect account</button>
        </div>
        <table className="data-table">
          <thead><tr>
            <th>Customer ID</th><th>Name</th><th>Currency</th>
            <th>Type</th><th>Status</th><th>Last synced</th><th /></tr></thead>
          <tbody>
            {ads.length === 0 && <tr><td colSpan="7" className="empty">No accounts connected</td></tr>}
            {ads.map((a) => (
              <tr key={a.id}>
                <td>{a.customer_id}{a.parent_customer_id ? <div className="muted">child of {a.parent_customer_id}</div> : null}</td>
                <td>{a.account_name || '—'}</td>
                <td>{a.currency || '—'}</td>
                <td>{a.is_mcc ? 'MCC' : 'Serving'}</td>
                <td>{a.status}</td>
                <td>{a.last_synced_at ? fmtDateTime(a.last_synced_at) : '—'}</td>
                <td className="row-actions">
                  <button type="button" className="btn-sm" onClick={() => syncAds(a.id)}>Sync</button>
                  <button type="button" className="btn-sm btn-danger" onClick={() => disconnectAds(a.id)}>Disconnect</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="card" style={{ marginTop: 24 }}>
        <div className="card-header">
          <h3>Google Ad Manager</h3>
          <button type="button" onClick={() => setShowGamForm(true)}>Add network</button>
        </div>
        <table className="data-table">
          <thead><tr>
            <th>Network code</th><th>Name</th><th>Currency</th>
            <th>Service account</th><th>Status</th><th>Last synced</th><th /></tr></thead>
          <tbody>
            {gam.length === 0 && <tr><td colSpan="7" className="empty">No GAM networks connected</td></tr>}
            {gam.map((n) => (
              <tr key={n.id}>
                <td>{n.network_code}</td>
                <td>{n.display_name || '—'}</td>
                <td>{n.currency || '—'}</td>
                <td className="muted" title={n.service_account_email}>
                  {(n.service_account_email || '').slice(0, 24)}…
                </td>
                <td>{n.status}</td>
                <td>{n.last_synced_at ? fmtDateTime(n.last_synced_at) : '—'}</td>
                <td className="row-actions">
                  <button type="button" className="btn-sm" onClick={() => syncGam(n.id)}>Sync</button>
                  <button type="button" className="btn-sm btn-danger" onClick={() => disconnectGam(n.id)}>Disconnect</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {showGamForm && <GamForm onClose={() => setShowGamForm(false)} onSaved={() => { setShowGamForm(false); load(); }} />}
    </div>
  );
}

function GamForm({ onClose, onSaved }) {
  const { activeTenantId } = useAuth();
  const [networkCode, setNetworkCode] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [currency, setCurrency] = useState('USD');
  const [jsonText, setJsonText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  async function save() {
    let sa;
    try { sa = JSON.parse(jsonText); }
    catch { setError('Service-account JSON is not valid JSON.'); return; }
    setBusy(true); setError(null);
    try {
      await api(`/api/tenants/${activeTenantId}/gam-accounts`, {
        method: 'POST',
        body: { network_code: networkCode, display_name: displayName, currency, service_account_json: sa },
      });
      onSaved();
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>Add GAM network</h3>
        <label>Network code<input value={networkCode} onChange={(e) => setNetworkCode(e.target.value)} placeholder="e.g. 22953977775" /></label>
        <label>Display name<input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="Optional label" /></label>
        <label>Currency<input value={currency} onChange={(e) => setCurrency(e.target.value)} placeholder="USD" /></label>
        <label>Service-account JSON
          <textarea rows={10} style={{ fontFamily: 'monospace', fontSize: 12 }}
                    placeholder='Paste the JSON downloaded from Google Cloud'
                    value={jsonText}
                    onChange={(e) => setJsonText(e.target.value)} />
        </label>
        {error && <div className="error">{error}</div>}
        <div className="filters" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button type="button" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </div>
    </div>
  );
}
