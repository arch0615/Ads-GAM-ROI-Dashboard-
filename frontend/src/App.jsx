import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext.jsx';
import AppShell from './components/AppShell.jsx';
import Login from './pages/Login.jsx';
import Calendar from './pages/Calendar.jsx';
import Campaigns from './pages/Campaigns.jsx';
import CampaignDetail from './pages/CampaignDetail.jsx';
import Placements from './pages/Placements.jsx';
import TrafficManager from './pages/TrafficManager.jsx';
import Integrations from './pages/Integrations.jsx';
import Users from './pages/Users.jsx';
import Profile from './pages/Profile.jsx';

function RequireAuth({ children }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return null;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return children;
}

export default function App() {
  return (
    <AuthProvider>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route
          path="/"
          element={
            <RequireAuth>
              <AppShell />
            </RequireAuth>
          }
        >
          <Route index element={<Navigate to="/calendar" replace />} />
          <Route path="calendar" element={<Calendar />} />
          <Route path="campaigns" element={<Campaigns />} />
          <Route path="campaigns/:campaignId" element={<CampaignDetail />} />
          <Route path="placements" element={<Placements />} />
          <Route path="traffic-manager" element={<TrafficManager />} />
          <Route path="integrations" element={<Integrations />} />
          <Route path="settings/users" element={<Users />} />
          <Route path="settings/profile" element={<Profile />} />
          <Route path="*" element={<div><h2>Not found</h2></div>} />
        </Route>
      </Routes>
    </AuthProvider>
  );
}
