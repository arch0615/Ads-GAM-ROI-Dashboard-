// Placement Cleanup: candidate URLs table + bulk negate + settings.

import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { fmtUsd, fmtPct, fmtInt, fmtDateTime } from '../lib/format.js';

export default function Placements() {
  const { activeTenantId, activeRole } = useAuth();
  const canWrite = activeRole === 'admin' || activeRole === 'owner';
  const [data, setData] = useState(null);
  const [actions, setActions] = useState([]);
  const [selected, setSelected] = useState(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  async function load() {
    if (!activeTenantId) return;
    try {
      const [candidates, log] = await Promise.all([
        api(`/api/tenants/${activeTenantId}/placements/candidates`),
        api(`/api/tenants/${activeTenantId}/placements/actions`),
      ]);
      setData(candidates); setActions(log); setSelected(new Set());
    } catch (e) { setError(e.message); }
  }
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [activeTenantId]);

  function toggle(row) {
    setSelected((s) => {
      const key = `${row.campaign_id}||${row.url}`;
      const n = new Set(s);
      if (n.has(key)) n.delete(key); else n.add(key);
      return n;
    });
  }

  async function negateSelected() {
    if (selected.size === 0) return;
    if (!confirm(`Negate ${selected.size} placements?`)) return;
    setBusy(true);
    try {
      const items = [...selected].map((key) => {
        const [campaign_id, url] = key.split('||');
        return { campaign_id, url };
      });
      await api(`/api/tenants/${activeTenantId}/placements/negate`, {
        method: 'POST', body: { items },
      });
      await load();
    } catch (e) { alert(e.message); }
    finally { setBusy(false); }
  }

  async function saveSettings(next) {
    try {
      const s = await api(`/api/tenants/${activeTenantId}/placements/settings`, {
        method: 'PUT', body: next,
      });
      setData((d) => d ? { ...d, settings: s } : d);
    } catch (e) { alert(e.message); }
  }

  return (
    <div>
      <div className="page-header">
        <h2>Placement Cleanup</h2>
        {canWrite && data && (
          <div className="filters">
            <label style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <input
                type="checkbox"
                checked={data.settings.auto_mode}
                onChange={(e) => saveSettings({ auto_mode: e.target.checked })}
              />
              Auto-negate on sync
            </label>
          </div>
        )}
      </div>

      {error && <div className="error">{error}</div>}
      {!data && <div className="muted">Loading…</div>}

      {data && (
        <>
          {canWrite && (
            <div className="filters" style={{ marginBottom: 12 }}>
              <label>Min spend USD
                <input
                  type="number"
                  defaultValue={data.settings.min_spend_usd}
                  onBlur={(e) => saveSettings({ min_spend_usd: Number(e.target.value) })}
                />
              </label>
              <label>ROI cutoff %
                <input
                  type="number"
                  defaultValue={data.settings.roi_cutoff_pct}
                  onBlur={(e) => saveSettings({ roi_cutoff_pct: Number(e.target.value) })}
                />
              </label>
              <label>Lookback days
                <input
                  type="number"
                  defaultValue={data.settings.lookback_days}
                  onBlur={(e) => saveSettings({ lookback_days: Number(e.target.value) })}
                />
              </label>
              <button type="button" onClick={negateSelected} disabled={busy || selected.size === 0}>
                Negate selected ({selected.size})
              </button>
            </div>
          )}

          <table className="data-table">
            <thead><tr>
              {canWrite && <th />}
              <th>URL</th><th>Campaign</th><th>utm_source</th>
              <th className="num">Spend</th><th className="num">Revenue</th>
              <th className="num">ROI</th><th className="num">Impressions</th>
            </tr></thead>
            <tbody>
              {data.candidates.length === 0 && (
                <tr><td colSpan={canWrite ? 8 : 7} className="empty">No losing placements above threshold</td></tr>
              )}
              {data.candidates.map((r) => {
                const key = `${r.campaign_id}||${r.url}`;
                return (
                  <tr key={key}>
                    {canWrite && (
                      <td>
                        <input
                          type="checkbox"
                          checked={selected.has(key)}
                          onChange={() => toggle(r)}
                        />
                      </td>
                    )}
                    <td style={{ maxWidth: 380, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                        title={r.url}>{r.url}</td>
                    <td>{r.campaign_id}</td>
                    <td>{r.utm_source}</td>
                    <td className="num">{fmtUsd(r.spend)}</td>
                    <td className="num">{fmtUsd(r.revenue)}</td>
                    <td className={`num bad`}>{fmtPct(r.roi)}</td>
                    <td className="num">{fmtInt(r.impressions)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          <h3 style={{ marginTop: 32 }}>Recent negations</h3>
          <table className="data-table">
            <thead><tr>
              <th>When</th><th>Campaign</th><th>URL</th><th>Actor</th><th>Result</th>
            </tr></thead>
            <tbody>
              {actions.length === 0 && <tr><td colSpan="5" className="empty">No negations yet</td></tr>}
              {actions.map((a) => (
                <tr key={a.id}>
                  <td>{fmtDateTime(a.created_at)}</td>
                  <td>{a.campaign_id}</td>
                  <td style={{ maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                      title={a.url}>{a.url}</td>
                  <td>{a.actor}</td>
                  <td>{a.ads_response?.ok ? '✓' : (a.ads_response?.error ? 'error' : '—')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
