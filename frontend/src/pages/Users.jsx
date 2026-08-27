// User management. Admin-only. Invite, change role, reset password,
// remove.

import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { fmtDateTime } from '../lib/format.js';

export default function Users() {
  const { activeTenantId, user: me, activeRole } = useAuth();
  const isOwner = activeRole === 'owner';
  const [rows, setRows] = useState([]);
  const [error, setError] = useState(null);
  const [inviting, setInviting] = useState(false);

  async function load() {
    if (!activeTenantId) return;
    try {
      const d = await api(`/api/tenants/${activeTenantId}/users`);
      setRows(d);
    } catch (e) { setError(e.message); }
  }
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [activeTenantId]);

  async function changeRole(id, next) {
    if (!confirm(`Set role to "${next}"?`)) return;
    try {
      await api(`/api/tenants/${activeTenantId}/users/${id}`, { method: 'PATCH', body: { role: next } });
      await load();
    } catch (e) { alert(e.message); }
  }

  async function resetPassword(id, email) {
    const p = prompt(`New password for ${email} (min 8 chars):`);
    if (!p) return;
    try {
      await api(`/api/tenants/${activeTenantId}/users/${id}`, { method: 'PATCH', body: { password: p } });
      alert('Password updated.');
    } catch (e) { alert(e.message); }
  }

  async function remove(id) {
    if (!confirm('Remove this user from the tenant?')) return;
    try {
      await api(`/api/tenants/${activeTenantId}/users/${id}`, { method: 'DELETE' });
      await load();
    } catch (e) { alert(e.message); }
  }

  return (
    <div>
      <div className="page-header">
        <h2>Users</h2>
        <button type="button" onClick={() => setInviting(true)}>Invite user</button>
      </div>
      {error && <div className="error">{error}</div>}

      <table className="data-table">
        <thead><tr>
          <th>Email</th><th>Display name</th><th>Role</th>
          <th>Last login</th><th /></tr></thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan="5" className="empty">No users</td></tr>}
          {rows.map((u) => (
            <tr key={u.id}>
              <td>{u.email} {u.id === me?.id && <span className="muted">(you)</span>}</td>
              <td>{u.display_name || '—'}</td>
              <td>
                <select
                  value={u.role}
                  disabled={u.id === me?.id}
                  onChange={(e) => changeRole(u.id, e.target.value)}
                >
                  <option value="employee">employee</option>
                  <option value="admin">admin</option>
                  {(isOwner || u.role === 'owner') && <option value="owner">owner</option>}
                </select>
              </td>
              <td>{u.last_login_at ? fmtDateTime(u.last_login_at) : '—'}</td>
              <td className="row-actions">
                <button type="button" className="btn-sm btn-secondary" onClick={() => resetPassword(u.id, u.email)}>Reset password</button>
                {u.id !== me?.id && (
                  <button type="button" className="btn-sm btn-danger" onClick={() => remove(u.id)}>Remove</button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {inviting && <InviteForm onClose={() => setInviting(false)} onSaved={() => { setInviting(false); load(); }} />}
    </div>
  );
}

function InviteForm({ onClose, onSaved }) {
  const { activeTenantId, activeRole } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [role, setRole] = useState('employee');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  async function save() {
    setBusy(true); setError(null);
    try {
      await api(`/api/tenants/${activeTenantId}/users`, {
        method: 'POST',
        body: { email, password, display_name: displayName, role },
      });
      onSaved();
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>Invite user</h3>
        <label>Email<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus /></label>
        <label>Display name<input value={displayName} onChange={(e) => setDisplayName(e.target.value)} /></label>
        <label>Initial password (min 8 chars — new users only)
          <input type="text" value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        <label>Role
          <select value={role} onChange={(e) => setRole(e.target.value)}>
            <option value="employee">employee</option>
            <option value="admin">admin</option>
            {activeRole === 'owner' && <option value="owner">owner</option>}
          </select>
        </label>
        {error && <div className="error">{error}</div>}
        <div className="filters" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button type="button" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Invite'}</button>
        </div>
      </div>
    </div>
  );
}
