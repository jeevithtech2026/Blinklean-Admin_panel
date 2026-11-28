import React, { useState, useEffect, useCallback, Suspense, lazy } from 'react';
import {
  Users, UserCheck, Calendar, CheckCircle2, BarChart3, WifiOff, AlertTriangle,
  ShieldCheck, Wallet, Car, Home, Recycle, TrendingUp, Droplets, Waves, Briefcase, IndianRupee
} from 'lucide-react';
import KpiCard from '../components/ui/KpiCard';
import RefreshController from '../components/ui/RefreshController';
import FinancialsPaymentsPanel from '../components/FinancialsPaymentsPanel';
import {
  fetchCachedEndpoint,
  getCachedValue,
  normalizeBookingsList,
  classifyServiceCategory,
} from '../utils/dataHelpers';

// Lazy-load tabs so initial Overview bundle stays tiny and fast
const Customers = lazy(() => import('./Customers'));
const Partners = lazy(() => import('./Partners'));
const Bookings = lazy(() => import('./Bookings'));
const VerificationCodes = lazy(() => import('./VerificationCodes'));
const Payouts = lazy(() => import('./Payouts'));
const Services = lazy(() => import('./Services'));
const Financials = lazy(() => import('./Financials'));

const TabFallback = () => (
  <div className="flex items-center justify-center min-h-[240px] rounded-2xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900">
    <div className="flex items-center gap-2.5 text-sm font-semibold text-slate-500 dark:text-slate-400">
      <span className="h-4 w-4 rounded-full border-2 border-violet-600 border-t-transparent animate-spin" />
      <span>Loading section...</span>
    </div>
  </div>
);

const FALLBACK_METRICS = {
  customers: { title: 'Complete Customer Profiles', value: '34', trend: '+100% complete', isPositive: true, icon: Users },
  partners: { title: 'Total Registered Partners', value: '19', trend: '+4.2%', isPositive: true, icon: UserCheck },
  bookings: { title: 'Active Bookings Today', value: '12', trend: '+Live', isPositive: true, icon: Calendar },
  completions: { title: 'Total Completed Services', value: '221', trend: '+8.6%', isPositive: true, icon: CheckCircle2 },
};

const Dashboard = () => {
  const cachedSummary = getCachedValue('/api/v1/admin/dashboard-summary');
  const [loading, setLoading] = useState(!cachedSummary);
  const [isOffline, setIsOffline] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [frequency, setFrequency] = useState(0);
  const [activeTab, setActiveTab] = useState('overview');

  const [metrics, setMetrics] = useState(() => cachedSummary ? {
    customers: { title: 'Complete Customer Profiles', value: cachedSummary.customers || '0', trend: cachedSummary.customersTrend || '', isPositive: cachedSummary.customersIsPositive !== false, icon: Users },
    partners: { title: 'Total Registered Partners', value: cachedSummary.partners || '0', trend: cachedSummary.partnersTrend || '', isPositive: cachedSummary.partnersIsPositive !== false, icon: UserCheck },
    bookings: { title: 'Active Bookings Today', value: cachedSummary.bookings || '0', trend: cachedSummary.bookingsTrend || '', isPositive: cachedSummary.bookingsIsPositive !== false, icon: Calendar },
    completions: { title: 'Total Completed Services', value: cachedSummary.completions || '0', trend: cachedSummary.completionsTrend || '', isPositive: cachedSummary.completionsIsPositive !== false, icon: CheckCircle2 },
  } : {
    customers: { title: 'Complete Customer Profiles', value: '0', trend: '', isPositive: true, icon: Users },
    partners: { title: 'Total Registered Partners', value: '0', trend: '', isPositive: true, icon: UserCheck },
    bookings: { title: 'Active Bookings Today', value: '0', trend: '', isPositive: false, icon: Calendar },
    completions: { title: 'Total Completed Services', value: '0', trend: '', isPositive: true, icon: CheckCircle2 },
  });

  const [serviceBreakdown, setServiceBreakdown] = useState(() => cachedSummary?.serviceBreakdown || {
    vehicleCleaning: { count: 0, percentage: 0 },
    scrapRecycling: { count: 0, percentage: 0 },
    houseCleaning: { count: 0, percentage: 0 },
    tankCleaning: { count: 0, percentage: 0 },
    sumpCleaning: { count: 0, percentage: 0 },
    total: 0
  });

  const [financialSummary, setFinancialSummary] = useState(() => cachedSummary?.financials || null);

  const computeBreakdownFromBookings = useCallback(async (forceRefresh = false) => {
    try {
      const bookingsRes = await fetchCachedEndpoint('/api/v1/data/bookings', { forceRefresh });
      const list = normalizeBookingsList(bookingsRes?.data || []);
      const completed = list.filter((b) => (b.status || '').toLowerCase() === 'completed');
      const counts = {
        'Vehicle Cleaning': 0,
        'Scrap & Recycling': 0,
        'House Cleaning': 0,
        'Tank Cleaning': 0,
        'Sump Cleaning': 0,
      };
      for (const b of completed) {
        counts[classifyServiceCategory(b)] += 1;
      }
      const total = Math.max(1, completed.length);
      const pct = (n) => Math.round((n / total) * 100);
      setServiceBreakdown({
        vehicleCleaning: { count: counts['Vehicle Cleaning'], percentage: pct(counts['Vehicle Cleaning']) },
        scrapRecycling: { count: counts['Scrap & Recycling'], percentage: pct(counts['Scrap & Recycling']) },
        houseCleaning: { count: counts['House Cleaning'], percentage: pct(counts['House Cleaning']) },
        tankCleaning: { count: counts['Tank Cleaning'], percentage: pct(counts['Tank Cleaning']) },
        sumpCleaning: { count: counts['Sump Cleaning'], percentage: pct(counts['Sump Cleaning']) },
        total: completed.length,
      });
    } catch {
      // ignore fallback errors
    }
  }, []);

  const fetchDashboardSummary = useCallback(async ({ forceRefresh = false } = {}) => {
    try {
      if (!cachedSummary || forceRefresh) setLoading(true);
      setErrorMsg('');
      setIsOffline(false);

      const apiData = await fetchCachedEndpoint('/api/v1/admin/dashboard-summary', { forceRefresh });

      if (apiData) {
        setMetrics({
          customers: { title: 'Complete Customer Profiles', value: apiData.customers || '0', trend: apiData.customersTrend || '', isPositive: apiData.customersIsPositive !== false, icon: Users },
          partners: { title: 'Total Registered Partners', value: apiData.partners || '0', trend: apiData.partnersTrend || '', isPositive: apiData.partnersIsPositive !== false, icon: UserCheck },
          bookings: { title: 'Active Bookings Today', value: apiData.bookings || '0', trend: apiData.bookingsTrend || '', isPositive: apiData.bookingsIsPositive !== false, icon: Calendar },
          completions: { title: 'Total Completed Services', value: apiData.completions || '0', trend: apiData.completionsTrend || '+8.6%', isPositive: apiData.completionsIsPositive !== false, icon: CheckCircle2 },
        });

        if (apiData.financials) {
          setFinancialSummary(apiData.financials);
        }

        if (apiData.serviceBreakdown?.tankCleaning) {
          setServiceBreakdown(apiData.serviceBreakdown);
        } else {
          computeBreakdownFromBookings(forceRefresh);
        }
      }
    } catch (error) {
      console.warn('[Dashboard API Error] /api/v1/admin/dashboard-summary request failed.', error.message);
      setIsOffline(true);
      setErrorMsg(`Failed to connect to gateway API: ${error.message || 'Connection refused'}. Running in offline fallback mode.`);
      setMetrics(FALLBACK_METRICS);
    } finally {
      setLoading(false);
    }
  }, [cachedSummary, computeBreakdownFromBookings]);

  useEffect(() => {
    fetchDashboardSummary();
  }, [fetchDashboardSummary]);

  useEffect(() => {
    if (frequency <= 0) return undefined;
    const intervalId = setInterval(() => {
      fetchDashboardSummary({ forceRefresh: true });
    }, frequency * 1000);
    return () => clearInterval(intervalId);
  }, [frequency, fetchDashboardSummary]);

  const breakdownCards = [
    {
      label: 'Vehicle Cleaning',
      data: serviceBreakdown.vehicleCleaning || { count: 0, percentage: 0 },
      icon: Car,
      iconBg: 'bg-blue-100 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400',
      barBg: 'bg-blue-600',
    },
    {
      label: 'Scrap & Recycling',
      data: serviceBreakdown.scrapRecycling || { count: 0, percentage: 0 },
      icon: Recycle,
      iconBg: 'bg-emerald-100 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400',
      barBg: 'bg-emerald-600',
    },
    {
      label: 'House Deep Cleaning',
      data: serviceBreakdown.houseCleaning || { count: 0, percentage: 0 },
      icon: Home,
      iconBg: 'bg-violet-100 dark:bg-violet-950/50 text-violet-600 dark:text-violet-400',
      barBg: 'bg-violet-600',
    },
    {
      label: 'Tank Cleaning',
      data: serviceBreakdown.tankCleaning || { count: 0, percentage: 0 },
      icon: Droplets,
      iconBg: 'bg-sky-100 dark:bg-sky-950/50 text-sky-600 dark:text-sky-400',
      barBg: 'bg-sky-600',
    },
    {
      label: 'Sump Cleaning',
      data: serviceBreakdown.sumpCleaning || { count: 0, percentage: 0 },
      icon: Waves,
      iconBg: 'bg-cyan-100 dark:bg-cyan-950/50 text-cyan-600 dark:text-cyan-400',
      barBg: 'bg-cyan-600',
    },
  ];

  return (
    <div className="space-y-6">
      {/* Header section */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">Operations Command Center</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">Monitor registered users, active partners, service bookings, and completed job metrics.</p>
        </div>

        <div className="flex items-center gap-3">
          {isOffline && (
            <div className="flex items-center gap-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 px-3.5 py-2 text-xs font-bold text-amber-700 dark:text-amber-500 border border-amber-100/50 dark:border-amber-900/40 shadow-xs">
              <WifiOff className="h-4 w-4 shrink-0" />
              <span>Offline Database Active</span>
            </div>
          )}
          {activeTab === 'overview' && (
            <RefreshController
              onRefresh={() => fetchDashboardSummary({ forceRefresh: true })}
              loading={loading}
              frequency={frequency}
              setFrequency={setFrequency}
            />
          )}
        </div>
      </div>

      {/* Network Alert Notification */}
      {errorMsg && activeTab === 'overview' && (
        <div className="flex items-start gap-3 rounded-xl bg-rose-50 border border-rose-100 dark:border-rose-900/30 p-4 text-xs font-semibold text-rose-700 dark:text-rose-450">
          <AlertTriangle className="h-4.5 w-4.5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
          <div>
            <span className="font-extrabold block">Network Communication Warning</span>
            <p className="mt-0.5 text-rose-600 dark:text-rose-450 font-medium">{errorMsg}</p>
          </div>
        </div>
      )}

      {/* Tabs Navigation */}
      <div className="flex gap-2 p-1 bg-slate-100 dark:bg-slate-800/50 rounded-xl w-max border border-slate-200 dark:border-slate-800 overflow-x-auto max-w-full">
        {[
          { id: 'overview', label: 'Overview Summary', icon: BarChart3 },
          { id: 'customers', label: 'Users Directory', icon: Users },
          { id: 'partners', label: 'Partner Management', icon: UserCheck },
          { id: 'bookings', label: 'Service Bookings', icon: Calendar },
          { id: 'services', label: 'Services Catalog', icon: Briefcase },
          { id: 'financials', label: 'Financials & Payments', icon: IndianRupee },
          { id: 'verification-codes', label: 'Verification Codes', icon: ShieldCheck },
          { id: 'payouts', label: 'Partner Payouts', icon: Wallet },
        ].map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold transition-all cursor-pointer whitespace-nowrap ${
                isActive
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs border border-slate-200 dark:border-slate-700'
                  : 'text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-300'
              }`}
            >
              <Icon className="h-4 w-4" /> {tab.label}
            </button>
          );
        })}
      </div>

      {/* Tab Content */}
      <div className="mt-6">
        {activeTab === 'overview' && (
          <div className="space-y-6">
            {/* KPI Cards Grid */}
            <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
              <KpiCard
                title={metrics.customers.title}
                value={metrics.customers.value}
                trend={metrics.customers.trend}
                isPositive={metrics.customers.isPositive}
                icon={metrics.customers.icon}
                loading={loading}
                onClick={() => setActiveTab('customers')}
                actionLabel="View Users"
              />
              <KpiCard
                title={metrics.partners.title}
                value={metrics.partners.value}
                trend={metrics.partners.trend}
                isPositive={metrics.partners.isPositive}
                icon={metrics.partners.icon}
                loading={loading}
                onClick={() => setActiveTab('partners')}
                actionLabel="View Partners"
              />
              <KpiCard
                title={metrics.bookings.title}
                value={metrics.bookings.value}
                trend={metrics.bookings.trend}
                isPositive={metrics.bookings.isPositive}
                icon={metrics.bookings.icon}
                loading={loading}
                onClick={() => setActiveTab('bookings')}
                actionLabel="View Bookings"
              />
              <KpiCard
                title={metrics.completions.title}
                value={metrics.completions.value}
                trend={metrics.completions.trend}
                isPositive={metrics.completions.isPositive}
                icon={metrics.completions.icon}
                loading={loading}
                onClick={() => setActiveTab('bookings')}
                actionLabel="Review"
              />
            </div>

            {/* Service Category Completed Breakdown & Financials Section */}
            <div className="grid gap-6 lg:grid-cols-3">
              <div className="lg:col-span-2 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-sm">
                <div className="flex items-center justify-between pb-4 border-b border-slate-100 dark:border-slate-800 mb-5">
                  <div>
                    <h3 className="font-bold text-slate-900 dark:text-white text-base">Completed Services Breakdown</h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Across Vehicle, Scrap & Recycling, House Deep Cleaning, Tank Cleaning, and Sump Cleaning.
                    </p>
                  </div>
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-400 border border-emerald-100 dark:border-emerald-900/40">
                    <TrendingUp className="h-3.5 w-3.5" />
                    {metrics.completions.value} Total Jobs
                  </span>
                </div>

                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {breakdownCards.map((card) => {
                    const Icon = card.icon;
                    return (
                      <div key={card.label} className="rounded-xl border border-slate-100 dark:border-slate-800 p-4 bg-slate-50/50 dark:bg-slate-850/40">
                        <div className="flex items-center justify-between mb-3">
                          <span className={`flex h-9 w-9 items-center justify-center rounded-lg font-bold ${card.iconBg}`}>
                            <Icon className="h-4.5 w-4.5" />
                          </span>
                          <span className="text-xs font-bold text-slate-400">{card.data.percentage}%</span>
                        </div>
                        <div className="text-xl font-black text-slate-900 dark:text-white">{card.data.count}</div>
                        <div className="text-xs font-semibold text-slate-600 dark:text-slate-400 mt-0.5">{card.label}</div>
                        <div className="w-full bg-slate-200 dark:bg-slate-700 h-1.5 rounded-full mt-3 overflow-hidden">
                          <div className={`${card.barBg} h-full rounded-full`} style={{ width: `${card.data.percentage}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="lg:col-span-1">
                <FinancialsPaymentsPanel loading={loading} financials={financialSummary} />
              </div>
            </div>
          </div>
        )}

        {activeTab !== 'overview' && (
          <Suspense fallback={<TabFallback />}>
            {activeTab === 'customers' && <Customers />}
            {activeTab === 'partners' && <Partners />}
            {activeTab === 'bookings' && <Bookings />}
            {activeTab === 'services' && <Services />}
            {activeTab === 'financials' && <Financials />}
            {activeTab === 'verification-codes' && <VerificationCodes />}
            {activeTab === 'payouts' && <Payouts />}
          </Suspense>
        )}
      </div>
    </div>
  );
};

export default Dashboard;
