// AuthContext — remembers the current user + list of tenants + which
// tenant is active. On mount we call /api/auth/me to see if there's a
// session cookie already. Login / logout update the context in place.

import { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { api } from '../lib/api.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [tenants, setTenants] = useState([]);
  const [activeTenantId, setActiveTenantId] = useState(
    () => localStorage.getItem('active_tenant_id') || null,
  );
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const me = await api('/api/auth/me');
      setUser(me.user);
      setTenants(me.tenants);
      // If no active tenant remembered, default to the first one.
      if (!activeTenantId && me.tenants.length > 0) {
        setActiveTenantId(me.tenants[0].id);
        localStorage.setItem('active_tenant_id', me.tenants[0].id);
      }
    } catch {
      setUser(null);
      setTenants([]);
    } finally {
      setLoading(false);
    }
  }, [activeTenantId]);

  useEffect(() => { refresh(); }, [refresh]);

  const login = useCallback(async (email, password) => {
    await api('/api/auth/login', { method: 'POST', body: { email, password } });
    await refresh();
  }, [refresh]);

  const logout = useCallback(async () => {
    await api('/api/auth/logout', { method: 'POST' });
    setUser(null);
    setTenants([]);
    setActiveTenantId(null);
    localStorage.removeItem('active_tenant_id');
  }, []);

  const switchTenant = useCallback((tenantId) => {
    setActiveTenantId(tenantId);
    localStorage.setItem('active_tenant_id', tenantId);
  }, []);

  const activeRole =
    tenants.find((t) => t.id === activeTenantId)?.role || null;

  return (
    <AuthContext.Provider
      value={{ user, tenants, activeTenantId, activeRole, loading, login, logout, switchTenant }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
