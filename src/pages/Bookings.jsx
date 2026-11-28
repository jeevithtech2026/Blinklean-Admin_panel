import React, { useState, useEffect, useCallback } from 'react';
import { Calendar, RefreshCw, AlertTriangle, WifiOff, ListOrdered, CheckCircle, Clock, Radio } from 'lucide-react';
import BookingsTable from '../components/BookingsTable';
import BookingFilter from '../components/BookingFilter';
import {
  fetchCachedEndpoint,
  getCachedValue,
  normalizeBookingsList,
  classifyServiceCategory,
  isActiveBookingStatus,
  formatInr,
} from '../utils/dataHelpers';

const fallbackBookings = [
  { bookingId: 'BK-9821', customerName: 'Sarah Jenkins', customerPhone: '+91 98450 11223', address: 'Vijayanagar, Bengaluru - 560040', serviceName: 'House Deep Cleaning', subService: '3BHK Comprehensive Sanitization', amount: 3499, isPaid: true, status: 'confirmed', assignedPartnerName: 'Marcus Vance', assignedPartnerPhone: '+91 98450 99881', date: '2026-09-05', time: '10:00 AM', paymentMethod: 'UPI / Online', createdAt: '2026-09-05T08:30:00Z' },
  { bookingId: 'BK-9820', customerName: 'David Miller', customerPhone: '+91 98451 22334', address: 'Nagarabhavi, Bengaluru - 560072', serviceName: 'Overhead Water Tank Cleaning', subService: '2,001 – 5,000 Litres', amount: 3499, isPaid: true, status: 'en route', assignedPartnerName: 'Aisha Rahman', assignedPartnerPhone: '+91 98451 88772', date: '2026-09-05', time: '11:30 AM', paymentMethod: 'UPI', createdAt: '2026-09-05T09:00:00Z' },
  { bookingId: 'BK-9819', customerName: 'Elena Rostova', customerPhone: '+91 98452 33445', address: 'Attiguppe, Bengaluru - 560040', serviceName: 'Sump Cleaning', subService: '5,001 – 10,000 Litres', amount: 3999, isPaid: true, status: 'completed', assignedPartnerName: 'John Sterling', assignedPartnerPhone: '+91 98452 77663', date: '2026-09-04', time: '02:00 PM', paymentMethod: 'UPI', createdAt: '2026-09-04T12:00:00Z' },
];

const Bookings = () => {
  const cachedBookings = getCachedValue('/api/v1/data/bookings');
  const [bookings, setBookings] = useState(() =>
    cachedBookings?.data ? normalizeBookingsList(cachedBookings.data) : []
  );
  const [loading, setLoading] = useState(!cachedBookings?.data);
  const [refreshing, setRefreshing] = useState(false);
  const [isOffline, setIsOffline] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [autoRefresh, setAutoRefresh] = useState(true);

  const fetchBookings = useCallback(async ({ forceRefresh = false, silent = false } = {}) => {
    try {
      if (!silent && bookings.length === 0) setLoading(true);
      if (forceRefresh) setRefreshing(true);
      setErrorMsg('');
      setIsOffline(false);

      const resData = await fetchCachedEndpoint('/api/v1/data/bookings', { forceRefresh });

      if (resData?.data && resData.data.length > 0) {
        setBookings(normalizeBookingsList(resData.data));
      } else {
        setBookings(fallbackBookings);
      }
    } catch (error) {
      console.warn('[Bookings API Error] /api/v1/data/bookings failed.', error.message);
      setIsOffline(true);
      setErrorMsg(`Gateway Connection Failure: ${error.message || 'Offline'}. Displaying cached/fallback bookings.`);
      if (bookings.length === 0) setBookings(fallbackBookings);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [bookings.length]);

  useEffect(() => {
    fetchBookings();
  }, [fetchBookings]);

  // Live auto-refresh every 20 seconds so new customer app bookings appear automatically
  useEffect(() => {
    if (!autoRefresh) return undefined;
    const timer = setInterval(() => {
      fetchBookings({ forceRefresh: true, silent: true });
    }, 20000);
    return () => clearInterval(timer);
  }, [autoRefresh, fetchBookings]);

  const handleBookingDeleted = (bookingId) => {
    setBookings((prev) => prev.filter((b) => b.bookingId !== bookingId));
  };

  const filteredBookings = bookings.filter((b) => {
    if (selectedCategory === 'All') return true;
    return classifyServiceCategory(b) === selectedCategory;
  });

  const activeCount = filteredBookings.filter((b) => isActiveBookingStatus(b.status)).length;
  const pendingCount = filteredBookings.filter((b) => (b.status || '').toLowerCase() === 'pending').length;
  const completedCount = filteredBookings.filter((b) => (b.status || '').toLowerCase() === 'completed').length;
  const totalPaidCollected = filteredBookings
    .filter((b) => b.isPaid)
    .reduce((sum, b) => sum + (Number(b.amount) || 0), 0);
  const totalBookings = filteredBookings.length;

  return (
    <div className="space-y-6">
      {/* Header section */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">Service Bookings Management</h1>
            <button
              type="button"
              onClick={() => setAutoRefresh((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-bold border transition-colors cursor-pointer ${
                autoRefresh
                  ? 'bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-500 border-slate-200 dark:border-slate-700'
              }`}
              title="Toggle 20s live sync for customer app bookings"
            >
              <Radio className={`h-3 w-3 ${autoRefresh ? 'animate-pulse text-emerald-500' : ''}`} />
              {autoRefresh ? 'Live Sync ON' : 'Live Sync OFF'}
            </button>
          </div>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Track live customer bookings, full customer & partner details, and exact Razorpay payments across all 5 verticals.
          </p>
        </div>

        <div className="flex items-center gap-3 flex-wrap justify-end">
          <BookingFilter selectedCategory={selectedCategory} onChange={setSelectedCategory} />

          {isOffline && (
            <div className="flex items-center gap-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 px-3.5 py-2 text-xs font-bold text-amber-700 dark:text-amber-500 border border-amber-100/50 dark:border-amber-900/40 shadow-xs">
              <WifiOff className="h-4 w-4 shrink-0" />
              <span>Offline Database Active</span>
            </div>
          )}
          <button
            onClick={() => fetchBookings({ forceRefresh: true })}
            disabled={loading || refreshing}
            className="flex items-center gap-2 rounded-xl bg-white dark:bg-slate-900 px-4 py-2 text-sm font-semibold text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors shadow-sm cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${loading || refreshing ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Network Alert Notification */}
      {errorMsg && (
        <div className="flex items-start gap-3 rounded-xl bg-rose-50 dark:bg-rose-950/20 border border-rose-100 dark:border-rose-900/30 p-4 text-xs font-semibold text-rose-700 dark:text-rose-450">
          <AlertTriangle className="h-4.5 w-4.5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
          <div>
            <span className="font-extrabold block">Network Communication Warning</span>
            <p className="mt-0.5 text-rose-600 dark:text-rose-450 font-medium">{errorMsg}</p>
          </div>
        </div>
      )}

      {/* Aggregate Metrics Row */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-2xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm flex items-center gap-4">
          <span className="rounded-xl bg-violet-50 dark:bg-violet-950/30 border border-violet-100 dark:border-violet-900/40 p-3 text-violet-600 dark:text-violet-400">
            <ListOrdered className="h-5 w-5" />
          </span>
          <div>
            <span className="text-[10px] text-slate-400 font-bold block uppercase tracking-wider">Total Bookings</span>
            <h4 className="text-lg font-extrabold text-slate-900 dark:text-white mt-0.5">
              {loading ? <span className="inline-block h-5 w-16 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" /> : `${totalBookings} Total`}
            </h4>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm flex items-center gap-4">
          <span className="rounded-xl bg-blue-50 dark:bg-blue-950/30 border border-blue-100 dark:border-blue-900/40 p-3 text-blue-600 dark:text-blue-400">
            <Calendar className="h-5 w-5" />
          </span>
          <div>
            <span className="text-[10px] text-slate-400 font-bold block uppercase tracking-wider">Live / Active Now</span>
            <h4 className="text-lg font-extrabold text-slate-900 dark:text-white mt-0.5">
              {loading ? <span className="inline-block h-5 w-16 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" /> : `${activeCount} Active`}
            </h4>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm flex items-center gap-4">
          <span className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-100 dark:border-amber-900/40 p-3 text-amber-600 dark:text-amber-500">
            <Clock className="h-5 w-5" />
          </span>
          <div>
            <span className="text-[10px] text-slate-400 font-bold block uppercase tracking-wider">Completed</span>
            <h4 className="text-lg font-extrabold text-slate-900 dark:text-white mt-0.5">
              {loading ? <span className="inline-block h-5 w-16 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" /> : `${completedCount} Done (${pendingCount} Pending)`}
            </h4>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm flex items-center gap-4">
          <span className="rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-100 dark:border-emerald-900/40 p-3 text-emerald-600 dark:text-emerald-400">
            <CheckCircle className="h-5 w-5" />
          </span>
          <div>
            <span className="text-[10px] text-slate-400 font-bold block uppercase tracking-wider">Exact Amount Paid</span>
            <h4 className="text-lg font-extrabold text-emerald-600 dark:text-emerald-400 mt-0.5">
              {loading ? <span className="inline-block h-5 w-20 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" /> : formatInr(totalPaidCollected)}
            </h4>
          </div>
        </div>
      </div>

      {/* Main Table View */}
      {loading ? (
        <div className="rounded-2xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm p-12 text-center text-slate-500">
          <RefreshCw className="h-6 w-6 animate-spin mx-auto mb-2 text-violet-500" />
          <p className="text-sm font-semibold">Querying Live Service Bookings...</p>
        </div>
      ) : (
        <BookingsTable bookings={filteredBookings} onBookingDeleted={handleBookingDeleted} />
      )}
    </div>
  );
};

export default Bookings;
