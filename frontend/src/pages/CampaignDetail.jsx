import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api } from '../lib/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { fmtUsd, fmtPct, fmtDate, fmtDateTime } from '../lib/format.js';

export default function CampaignDetail() {
  const { campaignId } = useParams();
  const { activeTenantId } = useAuth();
  const [detail, setDetail] = useState(null);
  const [history, setHistory] = useState([]);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!activeTenantId) return;
    setError(null);
    Promise.all([
      api(`/api/tenants/${activeTenantId}/campaigns/${campaignId}`),
      api(`/api/tenants/${activeTenantId}/campaigns/${campaignId}/history`),
    ])
      .then(([d, h]) => { setDetail(d); setHistory(h); })
      .catch((e) => setError(e.message));
  }, [activeTenantId, campaignId]);

  if (error) return <div className="error">{error}</div>;
  if (!detail) return <div className="muted">Loading…</div>;

  const c = detail.campaign;
  const totalSpend = detail.series.reduce((a, d) => a + Number(d.spend), 0);
  const totalRevenue = detail.series.reduce((a, d) => a + Number(d.revenue), 0);
  const profit = totalRevenue - totalSpend;
  const roi = totalSpend > 0 ? ((totalRevenue - totalSpend) / totalSpend) * 100 : null;

  return (
    <div>
      <div className="page-header">
        <div>
          <h2>{c.name || c.campaign_id}</h2>
          <div className="muted">{c.channel_type} · {c.status} · {c.campaign_id}</div>
        </div>
      </div>

      <div className="kpi-strip">
        <Kpi label="Spend"   value={fmtUsd(totalSpend)} />
        <Kpi label="Revenue" value={fmtUsd(totalRevenue)} />
        <Kpi label="Profit"  value={fmtUsd(profit)}    tone={profit >= 0 ? 'ok' : 'bad'} />
        <Kpi label="ROI"     value={fmtPct(roi)}       tone={roi != null && roi >= 0 ? 'ok' : 'bad'} />
      </div>

      <h3>Daily</h3>
      <table className="data-table">
        <thead><tr>
          <th>Date</th><th className="num">Spend</th><th className="num">Revenue</th>
          <th className="num">Profit</th><th className="num">ROI</th>
        </tr></thead>
        <tbody>
          {detail.series.map((d) => (
            <tr key={d.date}>
              <td>{fmtDate(d.date)}</td>
              <td className="num">{fmtUsd(d.spend)}</td>
              <td className="num">{fmtUsd(d.revenue)}</td>
              <td className={`num ${d.profit >= 0 ? 'ok' : 'bad'}`}>{fmtUsd(d.profit)}</td>
              <td className={`num ${d.roi != null && d.roi >= 0 ? 'ok' : 'bad'}`}>{fmtPct(d.roi)}</td>
            </tr>
          ))}
          {detail.series.length === 0 && (
            <tr><td colSpan="5" className="empty">No metrics yet</td></tr>
          )}
        </tbody>
      </table>

      <h3 style={{ marginTop: 32 }}>History</h3>
      <table className="data-table">
        <thead><tr>
          <th>When</th><th>Action</th><th>Actor</th><th>Details</th>
        </tr></thead>
        <tbody>
          {history.length === 0 && <tr><td colSpan="4" className="empty">No actions recorded</td></tr>}
          {history.map((h) => (
            <tr key={h.id}>
              <td>{fmtDateTime(h.created_at)}</td>
              <td>{h.action}</td>
              <td>{h.actor}</td>
              <td><code style={{ fontSize: 12 }}>{JSON.stringify(h.payload)}</code></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Kpi({ label, value, tone }) {
  return (
    <div className={`kpi ${tone || ''}`}>
      <div className="kpi-label">{label}</div>
      <div className="kpi-value">{value}</div>
    </div>
  );
}
