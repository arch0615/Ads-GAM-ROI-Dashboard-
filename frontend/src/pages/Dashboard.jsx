// Placeholder shell so the routing works. Every feature (calendar,
// campaigns, placements, traffic manager) will hang off this layout
// in later commits.

import { useAuth } from '../context/AuthContext.jsx';

export default function Dashboard() {
  const { user, tenants, activeTenantId, activeRole, switchTenant, logout } = useAuth();
  const active = tenants.find((t) => t.id === activeTenantId);

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="brand">ROI Dashboard</div>
        <div className="header-right">
          {tenants.length > 1 && (
            <select
              value={activeTenantId || ''}
              onChange={(e) => switchTenant(e.target.value)}
            >
              {tenants.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.role})
                </option>
              ))}
            </select>
          )}
          <span className="muted">{user?.email}</span>
          <button type="button" onClick={logout}>Sign out</button>
        </div>
      </header>

      <main className="app-main">
        <h2>Welcome</h2>
        <p className="muted">
          Tenant: <strong>{active?.name || '—'}</strong> · your role:{' '}
          <strong>{activeRole || '—'}</strong>
        </p>
        <p className="muted">
          The campaign list, calendar, placement cleanup, and traffic
          manager land in the next commits. This is the shell so login
          and routing are testable end-to-end.
        </p>
      </main>
    </div>
  );
}
