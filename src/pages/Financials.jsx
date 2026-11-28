import React, { useState, useEffect, useCallback } from 'react';
import { IndianRupee, RefreshCw, AlertTriangle, WifiOff, CheckCircle, Clock, ShieldCheck, Layers } from 'lucide-react';
import FinancialsTable from '../components/FinancialsTable';
import {
  fetchCachedEndpoint,
  getCachedValue,
  normalizeBookingsList,
  formatInr,
  formatIstDateTime,
} from '../utils/dataHelpers';

const Financials = () => {
  const cachedBookings = getCachedValue('/api/v1/data/bookings');
  const cachedRzp = getCachedValue('/api/v1/data/razorpay/summary');

  const [bookings, setBookings] = useState(() =>
    cachedBookings?.data ? normalizeBookingsList(cachedBookings.data) : []
  );
  const [razorpaySummary, setRazorpaySummary] = useState(() => cachedRzp || null);
  const [loading, setLoading] = useState(!cachedBookings?.data);
  const [refreshing, setRefreshing] = useState(false);
  const [isOffline, setIsOffline] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [activeView, setActiveView] = useState('bookings'); // 'bookings' | 'razorpay'

  const fetchData = useCallback(async ({ forceRefresh = false } = {}) => {
    try {
      if (bookings.length === 0) setLoading(true);
      if (forceRefresh) setRefreshing(true);
      setErrorMsg('');
      setIsOffline(false);

      const [bookingsRes, rzpRes] = await Promise.all([
        fetchCachedEndpoint('/api/v1/data/bookings', { forceRefresh }),
        fetchCachedEndpoint('/api/v1/data/razorpay/summary', { forceRefresh }).catch(() => null),
      ]);

      if (bookingsRes?.data) {
        setBookings(normalizeBookingsList(bookingsRes.data));
      }
      if (rzpRes) {
        setRazorpaySummary(rzpRes);
      }
    } catch (error) {
      console.warn('[Financials API Error] failed.', error.message);
      setIsOffline(true);
      setErrorMsg(`Failed to connect to backend: ${error.message}`);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [bookings.length]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const totalRevenue = bookings.reduce((sum, b) => sum + (Number(b.amount) || 0), 0);
  const completedRevenue = bookings.filter((b) => b.isPaid).reduce((sum, b) => sum + (Number(b.amount) || 0), 0);
  const pendingRevenue = bookings
    .filter((b) => !b.isPaid && (b.status || '').toLowerCase() === 'pending')
    .reduce((sum, b) => sum + (Number(b.amount) || 0), 0);

  const rzpConnected = Boolean(razorpaySummary?.connected);
  const realRazorpayMoney = razorpaySummary?.realCapturedAmount ?? 0;
  const rzpCapturedCount = razorpaySummary?.capturedCount ?? 0;
  const verifiedByPaymentId = razorpaySummary?.verifiedByPaymentId || {};
  const liveRazorpayPayments = razorpaySummary?.payments || [];

  return (
    <div className="space-y-6">
      {/* Header section */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">Financials & Payments</h1>
            {rzpConnected ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 dark:bg-emerald-950/40 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                Razorpay {razorpaySummary.mode} Connected
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 dark:bg-slate-800 px-2.5 py-0.5 text-[11px] font-bold text-slate-500 border border-slate-200 dark:border-slate-700">
                Razorpay Sync Pending
              </span>
            )}
          </div>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Real Razorpay-verified money count, live capture status, exact booking amounts, and applied coupons.
          </p>
        </div>

        <div className="flex items-center gap-3">
          {isOffline && (
            <div className="flex items-center gap-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 px-3.5 py-2 text-xs font-bold text-amber-700 dark:text-amber-500 border border-amber-100/50 dark:border-amber-900/40 shadow-xs">
              <WifiOff className="h-4 w-4 shrink-0" />
              <span>Offline</span>
            </div>
          )}
          <button
            onClick={() => fetchData({ forceRefresh: true })}
            disabled={loading || refreshing}
            className="flex items-center gap-2 rounded-xl bg-white dark:bg-slate-900 px-4 py-2 text-sm font-semibold text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors shadow-sm cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${loading || refreshing ? 'animate-spin' : ''}`} />
            Refresh & Verify Live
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
        {/* Real Money Collected in Razorpay */}
        <div className="rounded-2xl border border-emerald-200 dark:border-emerald-900/50 bg-emerald-50/40 dark:bg-emerald-950/20 p-5 shadow-sm flex items-center gap-4">
          <span className="rounded-xl bg-emerald-100 dark:bg-emerald-900/50 border border-emerald-200 dark:border-emerald-800 p-3 text-emerald-700 dark:text-emerald-300">
            <ShieldCheck className="h-5 w-5" />
          </span>
          <div>
            <span className="text-[10px] text-emerald-700 dark:text-emerald-400 font-bold block uppercase tracking-wider">
              Real Money (Razorpay {razorpaySummary?.mode || 'LIVE'})
            </span>
            <h4 className="text-lg font-black text-emerald-700 dark:text-emerald-300 mt-0.5">
              {loading ? (
                <span className="inline-block h-5 w-20 rounded bg-emerald-100 dark:bg-emerald-900 animate-pulse" />
              ) : rzpConnected ? (
                formatInr(realRazorpayMoney, { decimals: 2 })
              ) : (
                'Not Connected'
              )}
            </h4>
            {rzpConnected && (
              <span className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
                {rzpCapturedCount} real captured payments
              </span>
            )}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm flex items-center gap-4">
          <span className="rounded-xl bg-violet-50 dark:bg-violet-950/30 border border-violet-100 dark:border-violet-900/40 p-3 text-violet-600 dark:text-violet-400">
            <IndianRupee className="h-5 w-5" />
          </span>
          <div>
            <span className="text-[10px] text-slate-400 font-bold block uppercase tracking-wider">Total Booking Value</span>
            <h4 className="text-lg font-extrabold text-slate-900 dark:text-white mt-0.5">
              {loading ? <span className="inline-block h-5 w-16 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" /> : formatInr(totalRevenue, { decimals: 2 })}
            </h4>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm flex items-center gap-4">
          <span className="rounded-xl bg-blue-50 dark:bg-blue-950/30 border border-blue-100 dark:border-blue-900/40 p-3 text-blue-600 dark:text-blue-400">
            <CheckCircle className="h-5 w-5" />
          </span>
          <div>
            <span className="text-[10px] text-slate-400 font-bold block uppercase tracking-wider">Bookings Marked Paid</span>
            <h4 className="text-lg font-extrabold text-slate-900 dark:text-white mt-0.5">
              {loading ? <span className="inline-block h-5 w-16 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" /> : formatInr(completedRevenue, { decimals: 2 })}
            </h4>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm flex items-center gap-4">
          <span className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-100 dark:border-amber-900/40 p-3 text-amber-600 dark:text-amber-500">
            <Clock className="h-5 w-5" />
          </span>
          <div>
            <span className="text-[10px] text-slate-400 font-bold block uppercase tracking-wider">Pending / Refunded</span>
            <h4 className="text-lg font-extrabold text-slate-900 dark:text-white mt-0.5">
              {loading ? (
                <span className="inline-block h-5 w-16 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
              ) : (
                formatInr(pendingRevenue + (razorpaySummary?.refundedAmount || 0), { decimals: 2 })
              )}
            </h4>
          </div>
        </div>
      </div>

      {/* View Switcher */}
      <div className="flex gap-2 p-1 bg-slate-100 dark:bg-slate-800/60 rounded-xl w-max border border-slate-200 dark:border-slate-800">
        <button
          type="button"
          onClick={() => setActiveView('bookings')}
          className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer ${
            activeView === 'bookings'
              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs border border-slate-200 dark:border-slate-700'
              : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
          }`}
        >
          <Layers className="h-3.5 w-3.5" /> Bookings Payments ({bookings.length})
        </button>
        <button
          type="button"
          onClick={() => setActiveView('razorpay')}
          className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer ${
            activeView === 'razorpay'
              ? 'bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-400 shadow-xs border border-slate-200 dark:border-slate-700'
              : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
          }`}
        >
          <ShieldCheck className="h-3.5 w-3.5" /> Live Razorpay Ledger ({liveRazorpayPayments.length})
        </button>
      </div>

      {/* Main Content */}
      {loading ? (
        <div className="rounded-2xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm p-6 text-center text-slate-500">
          <RefreshCw className="h-6 w-6 animate-spin mx-auto mb-2 text-violet-500" />
          <p className="text-sm font-semibold">Loading real-time financial records and verifying with Razorpay...</p>
        </div>
      ) : activeView === 'bookings' ? (
        <FinancialsTable bookings={bookings} verifiedByPaymentId={verifiedByPaymentId} />
      ) : (
        <div className="rounded-2xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="bg-slate-50/75 dark:bg-slate-850/50 border-b border-slate-100 dark:border-slate-800 text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                  <th className="px-5 py-3.5">Payment & Order ID</th>
                  <th className="px-5 py-3.5">Customer Contact / Email</th>
                  <th className="px-5 py-3.5">Exact Amount</th>
                  <th className="px-5 py-3.5">Method / VPA</th>
                  <th className="px-5 py-3.5">Razorpay Status</th>
                  <th className="px-5 py-3.5">Exact Time (IST)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {liveRazorpayPayments.length > 0 ? (
                  liveRazorpayPayments.map((p) => {
                    const dt = formatIstDateTime(p.createdAt);
                    return (
                      <tr key={p.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-850/30">
                        <td className="px-5 py-3.5 font-mono text-xs">
                          <div className="font-bold text-slate-900 dark:text-white">{p.id}</div>
                          {p.orderId && <div className="text-[10px] text-slate-400">{p.orderId}</div>}
                        </td>
                        <td className="px-5 py-3.5 text-xs">
                          <div className="font-bold text-slate-800 dark:text-slate-200">{p.contact || '—'}</div>
                          <div className="text-slate-400">{p.email || '—'}</div>
                        </td>
                        <td className="px-5 py-3.5 font-extrabold text-slate-900 dark:text-white">
                          {formatInr(p.amount, { decimals: 2 })}
                          {p.amountRefunded > 0 && (
                            <span className="block text-[10px] font-bold text-rose-600">
                              Refunded: {formatInr(p.amountRefunded, { decimals: 2 })}
                            </span>
                          )}
                        </td>
                        <td className="px-5 py-3.5 text-xs">
                          <span className="font-bold uppercase text-slate-700 dark:text-slate-300">{p.method || '—'}</span>
                          {p.vpa && <span className="block text-[11px] font-mono text-slate-400">{p.vpa}</span>}
                        </td>
                        <td className="px-5 py-3.5">
                          <span className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10px] font-bold border uppercase ${
                            p.status === 'captured'
                              ? 'bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800'
                              : p.status === 'refunded'
                              ? 'bg-amber-50 text-amber-700 border-amber-200'
                              : 'bg-rose-50 text-rose-700 border-rose-200'
                          }`}>
                            {p.status}
                          </span>
                        </td>
                        <td className="px-5 py-3.5 text-xs">
                          {dt ? (
                            <div>
                              <div className="font-semibold text-slate-800 dark:text-slate-200">{dt.date}</div>
                              <div className="text-[11px] font-mono text-violet-600 dark:text-violet-400">{dt.time}</div>
                            </div>
                          ) : '—'}
                        </td>
                      </tr>
                    );
                  })
                ) : (
                  <tr>
                    <td colSpan="6" className="px-6 py-10 text-center text-xs text-slate-400">
                      No live Razorpay payments found.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};

export default Financials;
