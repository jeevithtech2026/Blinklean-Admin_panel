import React, { useState, useEffect } from 'react';
import { IndianRupee, CheckCircle, Clock } from 'lucide-react';
import {
  fetchCachedEndpoint,
  getCachedValue,
  normalizeBookingsList,
  formatInr,
} from '../utils/dataHelpers';

const FinancialsPaymentsPanel = ({ loading: parentLoading, financials: summaryFinancials }) => {
  const cached = getCachedValue('/api/v1/data/bookings');
  const [bookings, setBookings] = useState(() =>
    cached?.data ? normalizeBookingsList(cached.data) : []
  );
  const [loading, setLoading] = useState(!summaryFinancials && !cached?.data);

  useEffect(() => {
    if (summaryFinancials) {
      setLoading(false);
      return;
    }
    let isMounted = true;
    const fetchBookings = async () => {
      try {
        const data = await fetchCachedEndpoint('/api/v1/data/bookings');
        if (isMounted && data?.data) {
          setBookings(normalizeBookingsList(data.data));
        }
      } catch (err) {
        console.warn('[FinancialsPaymentsPanel] Failed to fetch bookings:', err);
      } finally {
        if (isMounted) setLoading(false);
      }
    };
    fetchBookings();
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
        <h2 className="text-lg font-bold text-slate-900 dark:text-white">Financials & Payments</h2>
        <p className="text-xs text-slate-400 dark:text-slate-550">Exact user-paid settlement metrics</p>
      </div>

      <div className="flex-1 space-y-3.5">
        <div className="flex items-center gap-3.5 p-3.5 rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/20 hover:bg-white dark:hover:bg-slate-900 transition-all duration-300">
          <span className="rounded-lg bg-violet-50 dark:bg-violet-950/30 border border-violet-100 dark:border-violet-900/40 p-2.5 text-violet-600 dark:text-violet-400">
            <IndianRupee className="h-4.5 w-4.5" />
          </span>
          <div>
            <span className="text-[9px] text-slate-450 font-bold block uppercase tracking-wider">Total Value</span>
            <h4 className="text-sm font-extrabold text-slate-900 dark:text-white mt-0.5">
              {formatInr(totalRevenue, { decimals: 2 })}
            </h4>
          </div>
        </div>

        <div className="flex items-center gap-3.5 p-3.5 rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/20 hover:bg-white dark:hover:bg-slate-900 transition-all duration-300">
          <span className="rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-100 dark:border-emerald-900/40 p-2.5 text-emerald-600 dark:text-emerald-400">
            <CheckCircle className="h-4.5 w-4.5" />
          </span>
          <div>
            <span className="text-[9px] text-slate-450 font-bold block uppercase tracking-wider">Exact Amount Paid</span>
            <h4 className="text-sm font-extrabold text-emerald-600 dark:text-emerald-400 mt-0.5">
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
