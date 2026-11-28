import React, { useState, useEffect, useCallback } from 'react';
import { MessageSquare, RefreshCw, AlertTriangle, WifiOff, Star } from 'lucide-react';
import FeedbacksTable from '../components/FeedbacksTable';
import { fetchCachedEndpoint, getCachedValue } from '../utils/dataHelpers';

const Feedbacks = () => {
  const cached = getCachedValue('/api/v1/data/feedbacks');
  const [feedbacks, setFeedbacks] = useState(() => cached?.data || []);
  const [loading, setLoading] = useState(!cached?.data);
  const [isOffline, setIsOffline] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // Derived Metrics
  const totalFeedbacks = feedbacks.length;
  const avgRating = totalFeedbacks > 0
    ? (feedbacks.reduce((acc, curr) => acc + (Number(curr.rating) || 0), 0) / totalFeedbacks).toFixed(1)
    : 0;

  const fetchFeedbacks = useCallback(async (forceRefresh = false) => {
    try {
      if (feedbacks.length === 0) setLoading(true);
      setErrorMsg('');
      setIsOffline(false);

      const data = await fetchCachedEndpoint('/api/v1/data/feedbacks', { forceRefresh });
      if (data) {
        setFeedbacks(data.data || []);
      }
    } catch (error) {
      console.warn('[Feedbacks API Error] /api/v1/data/feedbacks failed.', error.message);
      setIsOffline(true);
      setErrorMsg(`Failed to connect to backend: ${error.message}`);
    } finally {
      setLoading(false);
    }
  }, [feedbacks.length]);

  useEffect(() => {
    fetchFeedbacks();
  }, [fetchFeedbacks]);

  return (
    <div className="space-y-6">
      {/* Header section */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">Customer Feedback</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">Monitor service ratings, reviews, and customer satisfaction.</p>
        </div>

        <div className="flex items-center gap-3">
          {isOffline && (
            <div className="flex items-center gap-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 px-3.5 py-2 text-xs font-bold text-amber-700 dark:text-amber-500 border border-amber-100/50 dark:border-amber-900/40 shadow-xs">
              <WifiOff className="h-4 w-4 shrink-0" />
              <span>Offline</span>
            </div>
          )}
          <button
            onClick={() => fetchFeedbacks(true)}
            className="flex items-center gap-2 rounded-xl bg-white dark:bg-slate-900 px-4 py-2 text-sm font-semibold text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors shadow-sm cursor-pointer"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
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
      <div className="grid gap-6 sm:grid-cols-2">
        <div className="rounded-2xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm flex items-center gap-4">
          <span className="rounded-xl bg-pink-50 dark:bg-pink-950/30 border border-pink-100 dark:border-pink-900/40 p-3 text-pink-600 dark:text-pink-400">
            <MessageSquare className="h-5 w-5" />
          </span>
          <div>
            <span className="text-[10px] text-slate-400 font-bold block uppercase tracking-wider">Total Reviews</span>
            <h4 className="text-lg font-extrabold text-slate-900 dark:text-white mt-0.5">
              {loading ? <span className="inline-block h-5 w-16 rounded bg-slate-100 dark:bg-slate-800 animate-pulse"></span> : totalFeedbacks}
            </h4>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm flex items-center gap-4">
          <span className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-100 dark:border-amber-900/40 p-3 text-amber-600 dark:text-amber-500">
            <Star className="h-5 w-5 fill-current" />
          </span>
          <div>
            <span className="text-[10px] text-slate-400 font-bold block uppercase tracking-wider">Average Rating</span>
            <h4 className="text-lg font-extrabold text-slate-900 dark:text-white mt-0.5">
              {loading ? <span className="inline-block h-5 w-16 rounded bg-slate-100 dark:bg-slate-800 animate-pulse"></span> : `${avgRating} / 5.0`}
            </h4>
          </div>
        </div>
      </div>

      {/* Main Table View */}
      {loading ? (
        <div className="rounded-2xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm p-6 text-center text-slate-500">
          <RefreshCw className="h-6 w-6 animate-spin mx-auto mb-2 text-pink-500" />
          <p className="text-sm font-semibold">Loading feedback from AWS DynamoDB...</p>
        </div>
      ) : (
        <FeedbacksTable feedbacks={feedbacks} />
      )}
    </div>
  );
};

export default Feedbacks;
