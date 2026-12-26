import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Calendar, RefreshCw, AlertTriangle, WifiOff, ListOrdered, CheckCircle,
  Clock, Radio, XCircle, CalendarClock, Truck, Recycle, Mail
} from 'lucide-react';
import BookingsTable from '../components/BookingsTable';
import BookingFilter from '../components/BookingFilter';
import { useNotification } from '../context/NotificationContext';
import {
  fetchCachedEndpoint,
  getCachedValue,
  normalizeBookingsList,
  classifyServiceCategory,
  isScrapBooking,
  isActiveBookingStatus,
  formatInr,
  formatIstDateTime,
} from '../utils/dataHelpers';

const AUTO_REFRESH_INTERVAL_MS = 12 * 1000; // 12s (within 10-15s requirement)

const Bookings = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const { ingestBookingSnapshot, showNotification } = useNotification();

  const cachedBookings = getCachedValue('/api/v1/data/bookings');
  const cachedPartners = getCachedValue('/api/v1/data/partners');

  const [bookings, setBookings] = useState(() =>
    cachedBookings?.data ? normalizeBookingsList(cachedBookings.data) : []
  );
  const [partners, setPartners] = useState(() => cachedPartners?.data || []);
  const [loading, setLoading] = useState(!cachedBookings?.data);
  const [refreshing, setRefreshing] = useState(false);
  const [isOffline, setIsOffline] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [statusFilter, setStatusFilter] = useState('all');
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [lastSyncedAt, setLastSyncedAt] = useState(null);
  const [adminEmailConfig, setAdminEmailConfig] = useState({
    enabled: true,
    recipients: ['jeevith@blinklean.com', 'sunil@blinklean.com'],
  });
  const bookingsCountRef = useRef(bookings.length);
  const fetchSeqRef = useRef(0);
  const lastMutationTsRef = useRef(0);

  useEffect(() => {
    bookingsCountRef.current = bookings.length;
  }, [bookings.length]);

  const fetchBookings = useCallback(async ({ forceRefresh = false, silent = false } = {}) => {
    const seq = ++fetchSeqRef.current;
    const startedAt = Date.now();
    try {
      if (!silent && bookingsCountRef.current === 0) setLoading(true);
      if (forceRefresh && !silent) setRefreshing(true);
      if (!silent) setErrorMsg('');

      const resData = await fetchCachedEndpoint('/api/v1/data/bookings', { forceRefresh });
      // Drop stale responses that started before a newer request or before a local mutation finished
      if (seq !== fetchSeqRef.current || startedAt < lastMutationTsRef.current) {
        return null;
      }
      const normalized = normalizeBookingsList(Array.isArray(resData?.data) ? resData.data : []);
      if (resData?.adminEmailConfig) {
        setAdminEmailConfig(resData.adminEmailConfig);
      }
      setBookings(normalized);
      setIsOffline(false);
      setErrorMsg('');
      setLastSyncedAt(new Date().toISOString());
      ingestBookingSnapshot(normalized, { silentInitial: true });
      return normalized;
    } catch (error) {
      if (seq !== fetchSeqRef.current) return null;
      console.warn('[Bookings API Error] /api/v1/data/bookings failed.', error.message);
      setIsOffline(true);
      setErrorMsg(
        `Unable to sync bookings from AWS (${error.response?.data?.error || error.message || 'Network error'}).`
      );
      return null;
    } finally {
      if (seq === fetchSeqRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [ingestBookingSnapshot]);

  const fetchPartners = useCallback(async ({ forceRefresh = false } = {}) => {
    try {
      const res = await fetchCachedEndpoint('/api/v1/data/partners', { forceRefresh });
      if (Array.isArray(res?.data)) {
        setPartners(res.data);
      }
    } catch (err) {
      console.warn('[Partners API Warning] Could not load partners for assignment:', err.message);
    }
  }, []);

  useEffect(() => {
    // Show cached snapshot immediately if present, then always fetch authoritative AWS data
    fetchBookings({ forceRefresh: true, silent: Boolean(cachedBookings?.data) });
    fetchPartners({ forceRefresh: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetchBookings, fetchPartners]);

  // Real-time auto-refresh every 12 seconds + tab refocus / visibilitychange
  useEffect(() => {
    if (!autoRefresh) return undefined;

    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        fetchBookings({ forceRefresh: true, silent: true });
      }
    }, AUTO_REFRESH_INTERVAL_MS);

    const handleFocus = () => {
      fetchBookings({ forceRefresh: true, silent: true });
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        fetchBookings({ forceRefresh: true, silent: true });
      }
    };

    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [autoRefresh, fetchBookings]);

  const handleBookingDeleted = (bookingId) => {
    setBookings((prev) => prev.filter((b) => b.bookingId !== bookingId));
    showNotification(`Booking ${bookingId} deleted.`, 'info');
  };

  const handleBookingUpdated = useCallback((updatedRaw) => {
    if (!updatedRaw) return;
    const targetId = updatedRaw.bookingId || updatedRaw.id;
    if (!targetId) return;
    lastMutationTsRef.current = Date.now();
    setBookings((prev) => {
      const next = prev.map((item) =>
        item.bookingId === targetId
          ? normalizeBookingsList([{ ...item, ...updatedRaw }])[0] || item
          : item
      );
      ingestBookingSnapshot(next, { silentInitial: true });
      return next;
    });
  }, [ingestBookingSnapshot]);

  // Service type counts across all loaded AWS bookings
  const serviceCounts = useMemo(() => {
    const counts = {
      All: bookings.length,
      'Scrap & Recycling': 0,
      'Other Services': 0,
      'House Cleaning': 0,
      'Vehicle Cleaning': 0,
      'Tank Cleaning': 0,
      'Sump Cleaning': 0,
    };
    for (const b of bookings) {
      if (isScrapBooking(b)) {
        counts['Scrap & Recycling'] += 1;
      } else {
        counts['Other Services'] += 1;
        const v = classifyServiceCategory(b);
        if (counts[v] !== undefined) counts[v] += 1;
      }
    }
    return counts;
  }, [bookings]);

  const categoryBookings = useMemo(() => {
    return bookings.filter((b) => {
      if (selectedCategory === 'All') return true;
      if (selectedCategory === 'Scrap & Recycling') return isScrapBooking(b);
      if (selectedCategory === 'Other Services') return !isScrapBooking(b);
      return classifyServiceCategory(b) === selectedCategory;
    });
  }, [bookings, selectedCategory]);

  // KPI metrics reflecting current service type selection
  const kpis = useMemo(() => {
    let pending = 0;
    let accepted = 0;
    let scheduled = 0;
    let enRoute = 0;
    let arrived = 0;
    let inProgress = 0;
    let completed = 0;
    let rejected = 0;
    let cancelled = 0;
    let active = 0;
    let paidAmount = 0;

    for (const b of categoryBookings) {
      const st = b.status;
      if (st === 'pending') pending += 1;
      else if (st === 'accepted') accepted += 1;
      else if (st === 'scheduled') scheduled += 1;
      else if (st === 'enRoute') enRoute += 1;
      else if (st === 'reached' || st === 'arrived') arrived += 1;
      else if (st === 'inProgress' || st === 'assessmentCompleted') inProgress += 1;
      else if (st === 'completed') completed += 1;
      else if (st === 'rejected') rejected += 1;
      else if (st === 'cancelled') cancelled += 1;

      if (isActiveBookingStatus(st)) active += 1;
      if (b.isPaid) paidAmount += Number(b.amount) || 0;
    }

    return {
      total: categoryBookings.length,
      pending,
      accepted,
      scheduled,
      enRoute,
      arrived,
      inProgress,
      completed,
      rejected,
      cancelled,
      active,
      paidAmount,
    };
  }, [categoryBookings]);

  const lastSyncedFmt = lastSyncedAt
    ? formatIstDateTime(lastSyncedAt, { includeSeconds: true })
    : null;

  const focusBookingId = searchParams.get('bookingId') || '';
  const clearFocusBookingId = useCallback(() => {
    if (searchParams.has('bookingId')) {
      const next = new URLSearchParams(searchParams);
      next.delete('bookingId');
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  return (
    <div className="space-y-6">
      {/* Header section */}
      <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              Service Bookings Management
            </h1>
            <button
              type="button"
              onClick={() => setAutoRefresh((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-bold border transition-colors cursor-pointer ${
                autoRefresh
                  ? 'bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-500 border-slate-200 dark:border-slate-700'
              }`}
              title="Toggle 12s live AWS sync (also refreshes on tab focus)"
            >
              <Radio className={`h-3 w-3 ${autoRefresh ? 'animate-pulse text-emerald-500' : ''}`} />
              {autoRefresh ? 'Live Sync (12s)' : 'Live Sync PAUSED'}
            </button>
          </div>
          <div className="flex items-center gap-3 flex-wrap mt-1 text-xs text-slate-500 dark:text-slate-400">
            <span>AWS-only real-time workflow for Scrap &amp; Recycling and all cleaning services.</span>
            {lastSyncedFmt && (
              <span className="inline-flex items-center gap-1 font-semibold text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-800/80 px-2 py-0.5 rounded-md border border-slate-200/70 dark:border-slate-700/70">
                <Clock className="h-3 w-3 text-emerald-500" />
                Last synced: {lastSyncedFmt.time}
              </span>
            )}
            <span
              className={`inline-flex items-center gap-1 font-semibold px-2 py-0.5 rounded-md border ${
                adminEmailConfig.enabled
                  ? 'bg-indigo-50 dark:bg-indigo-950/30 text-indigo-700 dark:text-indigo-300 border-indigo-200/70 dark:border-indigo-800/70'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-500 border-slate-200 dark:border-slate-700'
              }`}
              title={`Automatic new-booking emails via AWS SES: ${(adminEmailConfig.recipients || []).join(', ')}`}
            >
              <Mail className="h-3 w-3" />
              {adminEmailConfig.enabled
                ? `Auto-mail: ${(adminEmailConfig.recipients || []).join(', ')}`
                : 'Auto-mail OFF'}
            </span>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-start gap-3 xl:justify-end">
          <BookingFilter
            selectedCategory={selectedCategory}
            onChange={setSelectedCategory}
            serviceCounts={serviceCounts}
          />

          <div className="flex items-center gap-2 shrink-0">
            {isOffline && (
              <div className="flex items-center gap-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-xs font-bold text-amber-700 dark:text-amber-400 border border-amber-200 dark:border-amber-800/70 shadow-xs">
                <WifiOff className="h-4 w-4 shrink-0" />
                <span>Sync Issue</span>
              </div>
            )}
            <button
              type="button"
              onClick={() => {
                fetchBookings({ forceRefresh: true });
                fetchPartners({ forceRefresh: true });
              }}
              disabled={loading || refreshing}
              className="flex items-center gap-2 rounded-xl bg-white dark:bg-slate-900 px-4 py-2 text-sm font-semibold text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors shadow-xs cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${loading || refreshing ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>
      </div>

      {/* Network Alert Notification */}
      {errorMsg && (
        <div className="flex items-start justify-between gap-3 rounded-xl bg-rose-50 dark:bg-rose-950/20 border border-rose-200 dark:border-rose-900/40 p-4 text-xs font-semibold text-rose-700 dark:text-rose-400">
          <div className="flex items-start gap-3">
            <AlertTriangle className="h-4.5 w-4.5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
            <div>
              <span className="font-extrabold block">AWS Sync Error</span>
              <p className="mt-0.5 font-medium">{errorMsg}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => fetchBookings({ forceRefresh: true })}
            className="shrink-0 rounded-lg bg-rose-600 hover:bg-rose-700 text-white px-3 py-1.5 text-xs font-bold cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* Primary KPI Row */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <button
          type="button"
          onClick={() => setStatusFilter('all')}
          className={`text-left rounded-2xl border bg-white dark:bg-slate-900 p-5 shadow-xs flex items-center gap-4 transition-all cursor-pointer ${
            statusFilter === 'all'
              ? 'border-violet-300 dark:border-violet-700 ring-2 ring-violet-100 dark:ring-violet-950'
              : 'border-slate-100 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
          }`}
        >
          <span className="rounded-xl bg-violet-50 dark:bg-violet-950/30 border border-violet-100 dark:border-violet-900/40 p-3 text-violet-600 dark:text-violet-400">
            <ListOrdered className="h-5 w-5" />
          </span>
          <div>
            <span className="text-[10px] text-slate-400 font-bold block uppercase tracking-wider">Total Bookings</span>
            <h4 className="text-lg font-extrabold text-slate-900 dark:text-white mt-0.5">
              {loading ? <span className="inline-block h-5 w-16 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" /> : `${kpis.total} Total`}
            </h4>
            <span className="text-[10px] text-slate-500 font-semibold">
              {serviceCounts['Scrap & Recycling']} Scrap • {serviceCounts['Other Services']} Other
            </span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter('pending')}
          className={`text-left rounded-2xl border bg-white dark:bg-slate-900 p-5 shadow-xs flex items-center gap-4 transition-all cursor-pointer ${
            statusFilter === 'pending'
              ? 'border-amber-300 dark:border-amber-700 ring-2 ring-amber-100 dark:ring-amber-950'
              : 'border-slate-100 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
          }`}
        >
          <span className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-100 dark:border-amber-900/40 p-3 text-amber-600 dark:text-amber-400">
            <Clock className="h-5 w-5" />
          </span>
          <div>
            <span className="text-[10px] text-slate-400 font-bold block uppercase tracking-wider">New / Pending</span>
            <h4 className="text-lg font-extrabold text-amber-600 dark:text-amber-400 mt-0.5">
              {loading ? <span className="inline-block h-5 w-16 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" /> : `${kpis.pending} Unassigned`}
            </h4>
            <span className="text-[10px] text-slate-500 font-semibold">
              {kpis.accepted} Accepted • {kpis.scheduled} Scheduled
            </span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter('in_progress_group')}
          className={`text-left rounded-2xl border bg-white dark:bg-slate-900 p-5 shadow-xs flex items-center gap-4 transition-all cursor-pointer ${
            statusFilter === 'in_progress_group'
              ? 'border-blue-300 dark:border-blue-700 ring-2 ring-blue-100 dark:ring-blue-950'
              : 'border-slate-100 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
          }`}
        >
          <span className="rounded-xl bg-blue-50 dark:bg-blue-950/30 border border-blue-100 dark:border-blue-900/40 p-3 text-blue-600 dark:text-blue-400">
            <Truck className="h-5 w-5" />
          </span>
          <div>
            <span className="text-[10px] text-slate-400 font-bold block uppercase tracking-wider">Active Workflow</span>
            <h4 className="text-lg font-extrabold text-blue-600 dark:text-blue-400 mt-0.5">
              {loading ? <span className="inline-block h-5 w-16 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" /> : `${kpis.active} Active`}
            </h4>
            <span className="text-[10px] text-slate-500 font-semibold">
              {kpis.enRoute} En Route • {kpis.arrived} Arrived • {kpis.inProgress} In Progress
            </span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter('completed')}
          className={`text-left rounded-2xl border bg-white dark:bg-slate-900 p-5 shadow-xs flex items-center gap-4 transition-all cursor-pointer ${
            statusFilter === 'completed'
              ? 'border-emerald-300 dark:border-emerald-700 ring-2 ring-emerald-100 dark:ring-emerald-950'
              : 'border-slate-100 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
          }`}
        >
          <span className="rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-100 dark:border-emerald-900/40 p-3 text-emerald-600 dark:text-emerald-400">
            <CheckCircle className="h-5 w-5" />
          </span>
          <div>
            <span className="text-[10px] text-slate-400 font-bold block uppercase tracking-wider">Completed &amp; Paid</span>
            <h4 className="text-lg font-extrabold text-emerald-600 dark:text-emerald-400 mt-0.5">
              {loading ? <span className="inline-block h-5 w-20 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" /> : `${kpis.completed} Done`}
            </h4>
            <span className="text-[10px] text-slate-500 font-semibold">
              {formatInr(kpis.paidAmount)} Collected
            </span>
          </div>
        </button>
      </div>

      {/* Quick Status Lifecycle Chips */}
      <div className="flex flex-wrap gap-2">
        {[
          { value: 'all', label: 'All', count: kpis.total, icon: ListOrdered, tint: 'slate' },
          { value: 'pending', label: 'Pending', count: kpis.pending, icon: Clock, tint: 'amber' },
          { value: 'accepted', label: 'Accepted', count: kpis.accepted, icon: CheckCircle, tint: 'sky' },
          { value: 'scheduled', label: 'Scheduled', count: kpis.scheduled, icon: CalendarClock, tint: 'indigo' },
          { value: 'enRoute', label: 'On the Way', count: kpis.enRoute, icon: Truck, tint: 'blue' },
          { value: 'reached_arrived', label: 'Arrived', count: kpis.arrived, icon: Calendar, tint: 'cyan' },
          { value: 'in_progress_group', label: 'In Progress / Weighing', count: kpis.inProgress, icon: Recycle, tint: 'violet' },
          { value: 'completed', label: 'Completed', count: kpis.completed, icon: CheckCircle, tint: 'emerald' },
          { value: 'rejected', label: 'Rejected', count: kpis.rejected, icon: AlertTriangle, tint: 'orange' },
          { value: 'cancelled', label: 'Cancelled', count: kpis.cancelled, icon: XCircle, tint: 'rose' },
        ].map((chip) => {
          const isSelected = statusFilter === chip.value;
          const Icon = chip.icon;
          return (
            <button
              key={chip.value}
              type="button"
              onClick={() => setStatusFilter(chip.value)}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold border transition-all cursor-pointer ${
                isSelected
                  ? 'bg-slate-900 dark:bg-violet-600 text-white border-slate-900 dark:border-violet-600 shadow-xs'
                  : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{chip.label}</span>
              <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-extrabold ${
                isSelected
                  ? 'bg-white/20 text-white'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
              }`}>
                {chip.count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Main Table View */}
      {loading ? (
        <div className="rounded-2xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs p-12 text-center text-slate-500">
          <RefreshCw className="h-6 w-6 animate-spin mx-auto mb-2 text-violet-500" />
          <p className="text-sm font-semibold">Querying Live AWS Service Bookings...</p>
        </div>
      ) : (
        <BookingsTable
          bookings={categoryBookings}
          allBookings={bookings}
          partners={partners}
          statusFilter={statusFilter}
          onStatusFilterChange={setStatusFilter}
          onBookingDeleted={handleBookingDeleted}
          onBookingUpdated={handleBookingUpdated}
          onRefreshBookings={() => fetchBookings({ forceRefresh: true, silent: true })}
          focusBookingId={focusBookingId}
          onClearFocusBookingId={clearFocusBookingId}
        />
      )}
    </div>
  );
};

export default Bookings;
