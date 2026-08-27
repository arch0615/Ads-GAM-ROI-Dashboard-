// Financial Calendar. Grid: rows = days, columns = spend / revenue /
// profit / ROI. Filter bar at top.

import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { fmtUsd, fmtPct, fmtDate, todayIso, daysAgoIso } from '../lib/format.js';

const PRESETS = [
  { key: 'today',   label: 'Today',        from: () => todayIso(),   to: () => todayIso() },
  { key: 'yest',    label: 'Yesterday',    from: () => daysAgoIso(1), to: () => daysAgoIso(1) },
  { key: 'last7',   label: 'Last 7 days',  from: () => daysAgoIso(6), to: () => todayIso() },
  { key: 'last30',  label: 'Last 30 days', from: () => daysAgoIso(29), to: () => todayIso() },
];

export default function Calendar() {
  const { activeTenantId } = useAuth();
  const [preset, setPreset] = useState('last7');
  const [from, setFrom] = useState(daysAgoIso(6));
  const [to, setTo] = useState(todayIso());
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!activeTenantId) return;
    setLoading(true);
    setError(null);
    const qs = new URLSearchParams({ from, to });
    api(`/api/tenants/${activeTenantId}/calendar?${qs}`)
      .then((d) => setData(d))
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [activeTenantId, from, to]);

  function applyPreset(k) {
    const p = PRESETS.find((x) => x.key === k);
    if (!p) return;
    setPreset(k);
    setFrom(p.from());
    setTo(p.to());
  }

  return (
    <div>
      <div className="page-header">
        <h2>Calendar</h2>
        <div className="filters">
          {PRESETS.map((p) => (
            <button
              key={p.key}
              type="button"
              className={`pill ${preset === p.key ? 'active' : ''}`}
              onClick={() => applyPreset(p.key)}
            >
              {p.label}
            </button>
          ))}
          <input
            type="date"
            value={from}
            onChange={(e) => { setPreset('custom'); setFrom(e.target.value); }}
          />
          <span>→</span>
          <input
            type="date"
            value={to}
            onChange={(e) => { setPreset('custom'); setTo(e.target.value); }}
          />
        </div>
      </div>

      {error && <div className="error">{error}</div>}
      {loading && <div className="muted">Loading…</div>}

      {data && (
        <>
          <div className="kpi-strip">
            <Kpi label="Spend"   value={fmtUsd(data.totals.spend)} />
            <Kpi label="Revenue" value={fmtUsd(data.totals.revenue)} />
            <Kpi label="Profit"  value={fmtUsd(data.totals.profit)} tone={data.totals.profit >= 0 ? 'ok' : 'bad'} />
            <Kpi label="ROI"     value={fmtPct(data.totals.roi)}    tone={data.totals.roi != null && data.totals.roi >= 0 ? 'ok' : 'bad'} />
          </div>

          <table className="data-table">
            <thead>
              <tr>
                <th>Date</th>
                <th className="num">Spend</th>
                <th className="num">Revenue</th>
                <th className="num">Profit</th>
                <th className="num">ROI</th>
              </tr>
            </thead>
            <tbody>
              {data.days.length === 0 && (
                <tr><td colSpan="5" className="empty">No data in this window</td></tr>
              )}
              {data.days.map((d) => (
                <tr key={d.date}>
                  <td>{fmtDate(d.date)}</td>
                  <td className="num">{fmtUsd(d.spend)}</td>
                  <td className="num">{fmtUsd(d.revenue)}</td>
                  <td className={`num ${d.profit >= 0 ? 'ok' : 'bad'}`}>{fmtUsd(d.profit)}</td>
                  <td className={`num ${d.roi != null && d.roi >= 0 ? 'ok' : 'bad'}`}>{fmtPct(d.roi)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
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
