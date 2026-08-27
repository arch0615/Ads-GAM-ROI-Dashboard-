// Traffic Manager: rules list + review queue.

import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { fmtDateTime } from '../lib/format.js';

const DEFAULT_BODY = JSON.stringify({
  trigger: { window_days: 7, min_spend_usd: 50, filter: { roi_lt: -20 } },
  actions: [{ type: 'pause_campaign' }],
}, null, 2);

export default function TrafficManager() {
  const { activeTenantId, activeRole } = useAuth();
  const canWrite = activeRole === 'admin' || activeRole === 'owner';
  const [tab, setTab] = useState('rules');
  const [rules, setRules] = useState([]);
  const [runs, setRuns] = useState([]);
  const [editing, setEditing] = useState(null); // { id?, name, mode, body }
  const [error, setError] = useState(null);

  async function load() {
    if (!activeTenantId) return;
    try {
      const [r, q] = await Promise.all([
        api(`/api/tenants/${activeTenantId}/rules`),
        api(`/api/tenants/${activeTenantId}/rules/runs`),
      ]);
      setRules(r); setRuns(q);
    } catch (e) { setError(e.message); }
  }
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [activeTenantId]);

  function newRule() {
    setEditing({ name: '', mode: 'dry_run', body: DEFAULT_BODY });
  }

  async function saveRule() {
    if (!editing) return;
    let body;
    try { body = JSON.parse(editing.body); }
    catch { alert('Body must be valid JSON'); return; }
    const payload = { name: editing.name, mode: editing.mode, body };
    try {
      if (editing.id) {
        await api(`/api/tenants/${activeTenantId}/rules/${editing.id}`, { method: 'PATCH', body: payload });
      } else {
        await api(`/api/tenants/${activeTenantId}/rules`, { method: 'POST', body: payload });
      }
      setEditing(null); await load();
    } catch (e) { alert(e.message); }
  }

  async function delRule(id) {
    if (!confirm('Delete this rule?')) return;
    await api(`/api/tenants/${activeTenantId}/rules/${id}`, { method: 'DELETE' });
    await load();
  }
  async function applyRun(id) {
    await api(`/api/tenants/${activeTenantId}/rules/runs/${id}/apply`, { method: 'POST' });
    await load();
  }
  async function dismissRun(id) {
    await api(`/api/tenants/${activeTenantId}/rules/runs/${id}/dismiss`, { method: 'POST' });
    await load();
  }

  return (
    <div>
      <div className="page-header">
        <h2>Traffic Manager</h2>
        <div className="filters">
          <button type="button" className={`pill ${tab === 'rules' ? 'active' : ''}`} onClick={() => setTab('rules')}>
            Rules
          </button>
          <button type="button" className={`pill ${tab === 'queue' ? 'active' : ''}`} onClick={() => setTab('queue')}>
            Review queue ({runs.length})
          </button>
          {canWrite && <button type="button" onClick={newRule}>New rule</button>}
        </div>
      </div>
      {error && <div className="error">{error}</div>}

      {tab === 'rules' && (
        <table className="data-table">
          <thead><tr><th>Name</th><th>Mode</th><th>Trigger</th><th>Actions</th><th /></tr></thead>
          <tbody>
            {rules.length === 0 && <tr><td colSpan="5" className="empty">No rules yet</td></tr>}
            {rules.map((r) => (
              <tr key={r.id}>
                <td>{r.name}</td>
                <td><span className={`pill ${r.mode !== 'off' ? 'active' : ''}`}>{r.mode}</span></td>
                <td><code style={{ fontSize: 12 }}>{JSON.stringify(r.body.trigger)}</code></td>
                <td><code style={{ fontSize: 12 }}>{(r.body.actions || []).map((a) => a.type).join(', ')}</code></td>
                <td className="row-actions">
                  {canWrite && (
                    <>
                      <button type="button" className="btn-sm btn-secondary"
                              onClick={() => setEditing({ id: r.id, name: r.name, mode: r.mode, body: JSON.stringify(r.body, null, 2) })}>
                        Edit
                      </button>
                      <button type="button" className="btn-sm btn-danger" onClick={() => delRule(r.id)}>Delete</button>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {tab === 'queue' && (
        <table className="data-table">
          <thead><tr>
            <th>When</th><th>Rule</th><th>Campaign</th>
            <th>Proposed action</th><th /></tr></thead>
          <tbody>
            {runs.length === 0 && <tr><td colSpan="5" className="empty">No proposed actions</td></tr>}
            {runs.map((r) => (
              <tr key={r.id}>
                <td>{fmtDateTime(r.created_at)}</td>
                <td>{r.rule_name}</td>
                <td>{r.campaign_name || r.campaign_id}</td>
                <td><code style={{ fontSize: 12 }}>{(r.proposed_actions || []).map((a) => a.type).join(', ')}</code></td>
                <td className="row-actions">
                  {canWrite && (
                    <>
                      <button type="button" className="btn-sm" onClick={() => applyRun(r.id)}>Apply</button>
                      <button type="button" className="btn-sm btn-secondary" onClick={() => dismissRun(r.id)}>Dismiss</button>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {editing && (
        <div className="modal-backdrop" onClick={() => setEditing(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>{editing.id ? 'Edit rule' : 'New rule'}</h3>
            <label>Name<input value={editing.name}
                       onChange={(e) => setEditing({ ...editing, name: e.target.value })} /></label>
            <label>Mode
              <select value={editing.mode} onChange={(e) => setEditing({ ...editing, mode: e.target.value })}>
                <option value="off">off</option>
                <option value="dry_run">dry_run (propose only)</option>
                <option value="live">live (execute)</option>
              </select>
            </label>
            <label>Body (JSON)
              <textarea rows={14} style={{ fontFamily: 'monospace', fontSize: 12 }}
                        value={editing.body}
                        onChange={(e) => setEditing({ ...editing, body: e.target.value })} />
            </label>
            <div className="filters" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
              <button type="button" className="btn-secondary" onClick={() => setEditing(null)}>Cancel</button>
              <button type="button" onClick={saveRule}>Save</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
