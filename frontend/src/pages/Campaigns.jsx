// Campaigns list. Columns follow Julio's spec: Name (with health
// tag), Status, Spend, Revenue, Profit, ROI, Impressions, Clicks,
// Conversions, Target CPA (editable), Actions.

import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { fmtUsd, fmtInt, fmtPct, todayIso, daysAgoIso } from '../lib/format.js';

export default function Campaigns() {
  const { activeTenantId, activeRole } = useAuth();
  const [from, setFrom] = useState(daysAgoIso(6));
  const [to, setTo] = useState(todayIso());
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [editing, setEditing] = useState({}); // campaign_id -> string
  const canWrite = activeRole === 'admin' || activeRole === 'owner';

  async function load() {
    if (!activeTenantId) return;
    setLoading(true); setError(null);
    try {
      const d = await api(`/api/tenants/${activeTenantId}/campaigns?from=${from}&to=${to}`);
      setRows(d.campaigns);
    } catch (e) { setError(e.message); }
    finally { setLoading(false); }
  }
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [activeTenantId, from, to]);

  async function saveCpa(row) {
    const raw = editing[row.campaign_id];
    if (raw == null || raw === '') return;
    const dollars = Number(raw);
    if (!Number.isFinite(dollars) || dollars < 0) return;
    const micros = Math.round(dollars * 1_000_000);
    try {
      await api(`/api/tenants/${activeTenantId}/campaigns/${row.campaign_id}`, {
        method: 'PATCH', body: { target_cpa_micros: micros },
      });
      setEditing((e) => ({ ...e, [row.campaign_id]: undefined }));
      await load();
    } catch (e) { alert(e.message); }
  }

  async function restart(row) {
    if (!confirm(`Restart "${row.name}"?`)) return;
    try {
      await api(`/api/tenants/${activeTenantId}/campaigns/${row.campaign_id}/restart`, { method: 'POST' });
      await load();
    } catch (e) { alert(e.message); }
  }

  return (
    <div>
      <div className="page-header">
        <h2>Campaigns</h2>
        <div className="filters">
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          <span>→</span>
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
      </div>
      {error && <div className="error">{error}</div>}
      {loading && <div className="muted">Loading…</div>}
      <div style={{ overflowX: 'auto' }}>
        <table className="data-table">
          <thead>
            <tr>
              <th>Campaign</th>
              <th>Status</th>
              <th className="num">Spend</th>
              <th className="num">Revenue</th>
              <th className="num">Profit</th>
              <th className="num">ROI</th>
              <th className="num">Impr</th>
              <th className="num">Clicks</th>
              <th className="num">Conv</th>
              <th className="num">Target CPA</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && !loading && (
              <tr><td colSpan="11" className="empty">No campaigns synced yet</td></tr>
            )}
            {rows.map((r) => (
              <tr key={r.campaign_id}>
                <td>
                  <Link to={`/campaigns/${r.campaign_id}`}>{r.name || r.campaign_id}</Link>
                  <div className="muted">{r.channel_type} · {r.campaign_id}</div>
                </td>
                <td><span className={`pill ${r.status === 'ENABLED' ? 'active' : ''}`}>{r.status}</span></td>
                <td className="num">{fmtUsd(r.spend)}</td>
                <td className="num">{fmtUsd(r.revenue)}</td>
                <td className={`num ${r.profit >= 0 ? 'ok' : 'bad'}`}>{fmtUsd(r.profit)}</td>
                <td className={`num ${r.roi != null && r.roi >= 0 ? 'ok' : 'bad'}`}>{fmtPct(r.roi)}</td>
                <td className="num">{fmtInt(r.impressions)}</td>
                <td className="num">{fmtInt(r.clicks)}</td>
                <td className="num">{fmtInt(r.conversions)}</td>
                <td className="num">
                  {canWrite ? (
                    <input
                      type="number"
                      step="0.01"
                      style={{ width: 90, textAlign: 'right' }}
                      placeholder={r.target_cpa_micros ? (r.target_cpa_micros / 1_000_000).toFixed(2) : '—'}
                      value={editing[r.campaign_id] ?? ''}
                      onChange={(e) => setEditing((s) => ({ ...s, [r.campaign_id]: e.target.value }))}
                      onBlur={() => saveCpa(r)}
                      onKeyDown={(e) => e.key === 'Enter' && e.target.blur()}
                    />
                  ) : (
                    r.target_cpa_micros ? fmtUsd(r.target_cpa_micros / 1_000_000) : '—'
                  )}
                </td>
                <td>
                  {canWrite && r.status === 'PAUSED' && (
                    <button type="button" className="btn-sm btn-secondary" onClick={() => restart(r)}>Restart</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
