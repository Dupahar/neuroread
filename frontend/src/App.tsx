import { Navigate, Route, Routes } from 'react-router-dom';
import { homeFor, useAuth } from './auth';
import { AppShell, NotFound, RequireAuth, RequireRole } from './components/Layout';
import { PageLoader } from './components/ui';
import { AccountPage } from './pages/AccountPage';
import { AdminPage } from './pages/AdminPage';
import { InvitePage, LoginPage, ResetPasswordPage, SetupPage, TwoFactorPage } from './pages/AuthPages';
import { DashboardPage } from './pages/DashboardPage';
import { StudyPage } from './pages/StudyPage';
import { UploadPage } from './pages/UploadPage';
import { VerifyPage } from './pages/VerifyPage';
import { WorklistPage } from './pages/WorklistPage';

function Home() {
  const { user } = useAuth();
  if (!user) return <PageLoader />;
  if (user.role === 'neurologist') return <Navigate to={homeFor(user.role)} replace />;
  return <DashboardPage />;
}

export function App() {
  return (
    <Routes>
      {/* public */}
      <Route path="/setup" element={<SetupPage />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/invite/:token" element={<InvitePage />} />
      <Route path="/reset/:token" element={<ResetPasswordPage />} />
      <Route path="/verify" element={<VerifyPage />} />
      <Route path="/verify/:code" element={<VerifyPage />} />

      {/* signed in (2FA set-up and account reachable even before mandatory 2FA is done) */}
      <Route element={<RequireAuth allow2faPending />}>
        <Route element={<AppShell />}>
          <Route path="/security/2fa" element={<TwoFactorPage />} />
          <Route path="/account" element={<AccountPage />} />
        </Route>
      </Route>

      {/* signed in with full access */}
      <Route element={<RequireAuth />}>
        <Route element={<AppShell />}>
          <Route path="/" element={<Home />} />
          <Route
            path="/studies/new"
            element={
              <RequireRole roles={['technician', 'clinic_admin', 'admin']}>
                <UploadPage />
              </RequireRole>
            }
          />
          <Route path="/studies/:code" element={<StudyPage />} />
          <Route
            path="/worklist"
            element={
              <RequireRole roles={['neurologist', 'admin']}>
                <WorklistPage />
              </RequireRole>
            }
          />
          <Route
            path="/admin/*"
            element={
              <RequireRole roles={['admin', 'clinic_admin']}>
                <AdminPage />
              </RequireRole>
            }
          />
          <Route path="*" element={<NotFound />} />
        </Route>
      </Route>
    </Routes>
  );
}
