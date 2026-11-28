import React, { useState, useEffect } from 'react';
import { IndianRupee, CheckCircle, Clock, ShieldCheck } from 'lucide-react';
import {
  fetchCachedEndpoint,
  getCachedValue,
  normalizeBookingsList,
  formatInr,
} from '../utils/dataHelpers';

const FinancialsPaymentsPanel = ({ loading: parentLoading, financials: summaryFinancials }) => {
  const cachedBookings = getCachedValue('/api/v1/data/bookings');
  const cachedRzp = getCachedValue('/api/v1/data/razorpay/summary');

  const [bookings, setBookings] = useState(() =>
    cachedBookings?.data ? normalizeBookingsList(cachedBookings.data) : []
  );
  const [razorpaySummary, setRazorpaySummary] = useState(() => cachedRzp || null);
  const [loading, setLoading] = useState(!summaryFinancials && !cachedBookings?.data);

  useEffect(() => {
    let isMounted = true;
    const fetchAll = async () => {
      try {
        const [bookingsRes, rzpRes] = await Promise.all([
          summaryFinancials ? Promise.resolve(null) : fetchCachedEndpoint('/api/v1/data/bookings'),
          fetchCachedEndpoint('/api/v1/data/razorpay/summary').catch(() => null),
        ]);
        if (isMounted && bookingsRes?.data) {
          setBookings(normalizeBookingsList(bookingsRes.data));
        }
        if (isMounted && rzpRes) {
          setRazorpaySummary(rzpRes);
        }
      } catch (err) {
        console.warn('[FinancialsPaymentsPanel] Failed to fetch financials:', err);
      } finally {
        if (isMounted) setLoading(false);
      }
    };
    fetchAll();
    return () => { isMounted = false; };
  }, [summaryFinancials]);

  const totalRevenue = summaryFinancials?.totalValue ?? bookings.reduce((sum, b) => sum + (Number(b.amount) || 0), 0);
  const completedRevenue = summaryFinancials?.amountPaid ?? bookings.filter((b) => b.isPaid).reduce((sum, b) => sum + (Number(b.amount) || 0), 0);
  const pendingRevenue = summaryFinancials?.pendingSettlement ?? bookings
    .filter((b) => !b.isPaid && (b.status || '').toLowerCase() === 'pending')
    .reduce((sum, b) => sum + (Number(b.amount) || 0), 0);

  if (parentLoading || loading) {
    return (
      <div className="rounded-2xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-sm animate-pulse space-y-4 h-full">
        <div className="space-y-2">
          <div className="h-5 w-40 rounded bg-slate-200 dark:bg-slate-800" />
          <div className="h-3 w-60 rounded bg-slate-100 dark:bg-slate-800/50" />
        </div>
        <div className="space-y-3 pt-2">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-14 w-full rounded bg-slate-50 dark:bg-slate-950" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-sm flex flex-col h-full min-h-[350px] justify-between">
      <div className="border-b border-slate-50 dark:border-slate-850 pb-4 mb-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">Financials & Payments</h2>
          {razorpaySummary?.connected && (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5 text-[10px] font-bold text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800">
              <ShieldCheck className="h-3 w-3" /> {razorpaySummary.mode}
            </span>
          )}
        </div>
        <p className="text-xs text-slate-400 dark:text-slate-550">Real Razorpay & booking settlement metrics</p>
      </div>

      <div className="flex-1 space-y-3">
        {razorpaySummary?.connected && (
          <div className="flex items-center gap-3.5 p-3.5 rounded-xl border border-emerald-200 dark:border-emerald-900/50 bg-emerald-50/50 dark:bg-emerald-950/20">
            <span className="rounded-lg bg-emerald-100 dark:bg-emerald-900/50 border border-emerald-200 dark:border-emerald-800 p-2.5 text-emerald-700 dark:text-emerald-300">
              <ShieldCheck className="h-4.5 w-4.5" />
            </span>
            <div>
              <span className="text-[9px] text-emerald-700 dark:text-emerald-400 font-bold block uppercase tracking-wider">
                Real Money in Razorpay ({razorpaySummary.capturedCount} txns)
              </span>
              <h4 className="text-sm font-black text-emerald-700 dark:text-emerald-300 mt-0.5">
                {formatInr(razorpaySummary.realCapturedAmount, { decimals: 2 })}
              </h4>
            </div>
          </div>
        )}

        <div className="flex items-center gap-3.5 p-3.5 rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/20 hover:bg-white dark:hover:bg-slate-900 transition-all duration-300">
          <span className="rounded-lg bg-violet-50 dark:bg-violet-950/30 border border-violet-100 dark:border-violet-900/40 p-2.5 text-violet-600 dark:text-violet-400">
            <IndianRupee className="h-4.5 w-4.5" />
          </span>
          <div>
            <span className="text-[9px] text-slate-450 font-bold block uppercase tracking-wider">Total Booking Value</span>
            <h4 className="text-sm font-extrabold text-slate-900 dark:text-white mt-0.5">
              {formatInr(totalRevenue, { decimals: 2 })}
            </h4>
          </div>
        </div>

        <div className="flex items-center gap-3.5 p-3.5 rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/20 hover:bg-white dark:hover:bg-slate-900 transition-all duration-300">
          <span className="rounded-lg bg-blue-50 dark:bg-blue-950/30 border border-blue-100 dark:border-blue-900/40 p-2.5 text-blue-600 dark:text-blue-400">
            <CheckCircle className="h-4.5 w-4.5" />
          </span>
          <div>
            <span className="text-[9px] text-slate-450 font-bold block uppercase tracking-wider">Bookings Marked Paid</span>
            <h4 className="text-sm font-extrabold text-slate-900 dark:text-white mt-0.5">
              {formatInr(completedRevenue, { decimals: 2 })}
            </h4>
          </div>
        </div>

        <div className="flex items-center gap-3.5 p-3.5 rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/20 hover:bg-white dark:hover:bg-slate-900 transition-all duration-300">
          <span className="rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-100/40 dark:border-amber-900/40 p-2.5 text-amber-600 dark:text-amber-500">
            <Clock className="h-4.5 w-4.5" />
          </span>
          <div>
            <span className="text-[9px] text-slate-450 font-bold block uppercase tracking-wider">Pending Settlement</span>
            <h4 className="text-sm font-extrabold text-slate-900 dark:text-white mt-0.5">
              {formatInr(pendingRevenue, { decimals: 2 })}
            </h4>
          </div>
        </div>
      </div>
    </div>
  );
};

export default FinancialsPaymentsPanel;
