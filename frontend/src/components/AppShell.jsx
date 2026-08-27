// Persistent layout: sidebar + header. Every authenticated page
// renders inside this. The active route highlights in the sidebar.

import { NavLink, Outlet } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';

const NAV = [
  { to: '/calendar', label: 'Calendar', minRole: 'employee' },
  { to: '/campaigns', label: 'Campaigns', minRole: 'employee' },
  { to: '/placements', label: 'Placements', minRole: 'employee' },
  { to: '/traffic-manager', label: 'Traffic Manager', minRole: 'employee' },
  { to: '/integrations', label: 'Integrations', minRole: 'admin' },
  { to: '/settings/users', label: 'Users', minRole: 'admin' },
];

const RANK = { employee: 1, admin: 2, owner: 3 };

export default function AppShell() {
  const { user, tenants, activeTenantId, activeRole, switchTenant, logout } = useAuth();
  const active = tenants.find((t) => t.id === activeTenantId);
  const canSee = (min) => (RANK[activeRole] || 0) >= (RANK[min] || 0);

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">ROI Dashboard</div>
        <nav className="sidebar-nav">
          {NAV.filter((n) => canSee(n.minRole)).map((n) => (
            <NavLink
              key={n.to}
              to={n.to}
              className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
            >
              {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-footer">
          <NavLink to="/settings/profile" className="nav-item">Profile</NavLink>
          <button type="button" className="link-btn" onClick={logout}>Sign out</button>
        </div>
      </aside>

      <div className="app-body">
        <header className="app-header">
          <div className="tenant-switcher">
            {tenants.length > 1 ? (
              <select
                value={activeTenantId || ''}
                onChange={(e) => switchTenant(e.target.value)}
              >
                {tenants.map((t) => (
                  <option key={t.id} value={t.id}>{t.name}</option>
                ))}
              </select>
            ) : (
              <strong>{active?.name}</strong>
            )}
            <span className="muted">{activeRole}</span>
          </div>
          <div className="header-right">
            <span className="muted">{user?.email}</span>
          </div>
        </header>

        <main className="app-main">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
