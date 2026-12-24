import { Route, Routes, useLocation } from 'react-router-dom';
import { Layout } from './components/Layout';
import { Spinner } from './components/ui';
import { useApp } from './state/AppContext';
import { AuthPage, ResetPasswordPage } from './pages/AuthPage';
import { OverviewPage } from './pages/Overview';
import { BusinessesPage } from './pages/Businesses';
import { BusinessDetailPage } from './pages/BusinessDetail';
import { CreateBusinessPage } from './pages/CreateBusiness';
import { TemplatesPage } from './pages/Templates';
import { IntegrationsPage } from './pages/Integrations';
import { WebsiteReviewPage } from './pages/WebsiteReview';
import { WebsiteFixesPage } from './pages/WebsiteFixes';
import { WorkflowsPage } from './pages/Workflows';
import { WorkflowEditorPage } from './pages/WorkflowEditor';
import { AutomationPage } from './pages/Automation';
import { MonitoringPage } from './pages/Monitoring';
import { IncidentsPage } from './pages/Incidents';
import { RecoveryPage } from './pages/Recovery';
import { AnalyticsPage } from './pages/Analytics';
import { SettingsPage } from './pages/Settings';
import { NotFoundPage } from './pages/NotFound';

export function App() {
  const { session, loading } = useApp();
  const location = useLocation();

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Spinner label="Preparing your workspace…" />
      </div>
    );
  }

  if (location.pathname === '/reset-password') return <ResetPasswordPage />;
  if (!session) return <AuthPage />;

  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<OverviewPage />} />
        <Route path="businesses" element={<BusinessesPage />} />
        <Route path="businesses/new" element={<CreateBusinessPage />} />
        <Route path="businesses/:id" element={<BusinessDetailPage />} />
        <Route path="templates" element={<TemplatesPage />} />
        <Route path="integrations" element={<IntegrationsPage />} />
        <Route path="website-review" element={<WebsiteReviewPage />} />
        <Route path="website-fixes" element={<WebsiteFixesPage />} />
        <Route path="workflows" element={<WorkflowsPage />} />
        <Route path="workflows/:id" element={<WorkflowEditorPage />} />
        <Route path="automation" element={<AutomationPage />} />
        <Route path="monitoring" element={<MonitoringPage />} />
        <Route path="incidents" element={<IncidentsPage />} />
        <Route path="incidents/:id" element={<IncidentsPage />} />
        <Route path="recovery" element={<RecoveryPage />} />
        <Route path="analytics" element={<AnalyticsPage />} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
