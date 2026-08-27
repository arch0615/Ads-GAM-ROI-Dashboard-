// Profile: change own password. Everyone.

import { useState } from 'react';
import { api } from '../lib/api.js';
import { useAuth } from '../context/AuthContext.jsx';

export default function Profile() {
  const { user } = useAuth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [error, setError] = useState(null);

  async function save() {
    setBusy(true); setError(null); setMsg(null);
    try {
      await api('/api/auth/change-password', {
        method: 'POST',
        body: { current_password: current, new_password: next },
      });
      setCurrent(''); setNext(''); setMsg('Password updated.');
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }

  return (
    <div>
      <div className="page-header"><h2>Profile</h2></div>
      <div className="card" style={{ maxWidth: 480, padding: 20 }}>
        <p className="muted">Signed in as <strong>{user?.email}</strong></p>
        <label>Current password<input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} /></label>
        <label>New password (min 6 chars)<input type="password" value={next} onChange={(e) => setNext(e.target.value)} /></label>
        {error && <div className="error">{error}</div>}
        {msg && <div style={{ color: 'var(--ok)' }}>{msg}</div>}
        <div style={{ marginTop: 12 }}>
          <button type="button" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Change password'}</button>
        </div>
      </div>
    </div>
  );
}
