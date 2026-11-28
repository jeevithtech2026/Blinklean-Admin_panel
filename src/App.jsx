import React, { Suspense, lazy } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import { NotificationProvider } from './context/NotificationContext';
import { ThemeProvider } from './context/ThemeContext';
import ErrorBoundary from './components/ErrorBoundary';
import ProtectedRoute from './components/ProtectedRoute';
import DashboardLayout from './layouts/DashboardLayout';
import Login from './pages/Login';

// Route-level code splitting for fast initial load
const Dashboard = lazy(() => import('./pages/Dashboard'));
const Partners = lazy(() => import('./pages/Partners'));
const Bookings = lazy(() => import('./pages/Bookings'));
const Financials = lazy(() => import('./pages/Financials'));
const Payouts = lazy(() => import('./pages/Payouts'));
const Customers = lazy(() => import('./pages/Customers'));
const Services = lazy(() => import('./pages/Services'));
const Coupons = lazy(() => import('./pages/Coupons'));
const VerificationCodes = lazy(() => import('./pages/VerificationCodes'));
const Feedbacks = lazy(() => import('./pages/Feedbacks'));
const PartnerTracking = lazy(() => import('./pages/PartnerTracking'));
const LogisticsAnalytics = lazy(() => import('./pages/LogisticsAnalytics'));
const AuditLogs = lazy(() => import('./pages/AuditLogs'));
const DisasterRecovery = lazy(() => import('./pages/DisasterRecovery'));
const PerformanceAudit = lazy(() => import('./pages/PerformanceAudit'));
const DataRetention = lazy(() => import('./pages/DataRetention'));
const RateLimiting = lazy(() => import('./pages/RateLimiting'));
const SecurityAudit = lazy(() => import('./pages/SecurityAudit'));
const WebhookSettings = lazy(() => import('./pages/WebhookSettings'));

const PageLoader = () => (
  <div className="flex items-center justify-center min-h-[280px] text-slate-500 dark:text-slate-400">
    <div className="flex items-center gap-2.5 text-sm font-semibold">
      <span className="h-4 w-4 rounded-full border-2 border-violet-600 border-t-transparent animate-spin" />
      <span>Loading view...</span>
    </div>
  </div>
);

function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider>
        <NotificationProvider>
          <AuthProvider>
            <BrowserRouter>
              <Suspense fallback={<PageLoader />}>
                <Routes>
                  {/* Public Login Route */}
                  <Route path="/login" element={<Login />} />

                  {/* Protected Administrative Dashboard Routes */}
                  <Route
                    path="/dashboard"
                    element={
                      <ProtectedRoute>
                        <DashboardLayout />
                      </ProtectedRoute>
                    }
                  >
                    {/* Nested Dashboard Sub-pages */}
                    <Route index element={<Dashboard />} />
                    <Route path="customers" element={<Customers />} />
                    <Route path="users" element={<Customers />} />
                    <Route path="partners" element={<Partners />} />
                    <Route path="bookings" element={<Bookings />} />
                    <Route path="financials" element={<Financials />} />
                    <Route path="payouts" element={<Payouts />} />
                    <Route path="services" element={<Services />} />
                    <Route path="coupons" element={<Coupons />} />
                    <Route path="verification-codes" element={<VerificationCodes />} />
                    <Route path="feedbacks" element={<Feedbacks />} />
                    <Route path="tracking" element={<PartnerTracking />} />
                    <Route path="logistics" element={<LogisticsAnalytics />} />
                    <Route path="audit-logs" element={<AuditLogs />} />
                    <Route path="disaster-recovery" element={<DisasterRecovery />} />
                    <Route path="performance" element={<PerformanceAudit />} />
                    <Route path="retention" element={<DataRetention />} />
                    <Route path="rate-limiting" element={<RateLimiting />} />
                    <Route path="security-audit" element={<SecurityAudit />} />
                    <Route path="webhooks" element={<WebhookSettings />} />
                  </Route>

                  {/* Fallback Catch-All Redirect */}
                  <Route path="*" element={<Navigate to="/dashboard" replace />} />
                </Routes>
              </Suspense>
            </BrowserRouter>
          </AuthProvider>
        </NotificationProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}

export default App;
