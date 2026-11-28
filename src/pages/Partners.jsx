import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Users, Coins, CheckSquare, WifiOff, AlertTriangle, Loader2, RefreshCw } from 'lucide-react';
import PartnerFilter from '../components/PartnerFilter';
import PartnerTable from '../components/PartnerTable';
import ExportButton from '../components/ExportButton';
import { fetchCachedEndpoint, getCachedValue } from '../utils/dataHelpers';

const matchesPartnerCategory = (partner, selectedCategory) => {
  if (!selectedCategory || selectedCategory === 'All') return true;
  const rawType = (partner.selectedServiceType || partner.category || partner.personalInfo?.selectedServiceType || '').toLowerCase();
  const skillsStr = (partner.skills || []).join(' ').toLowerCase();
  const combined = `${rawType} ${skillsStr}`;

  if (selectedCategory === 'Home Cleaning Service') {
    return combined.includes('home') || combined.includes('house') || combined.includes('svc-001');
  }
  if (selectedCategory === 'Vehicle Cleaning Service') {
    return combined.includes('vehicle') || combined.includes('car') || combined.includes('bike') || combined.includes('svc-002');
  }
  if (selectedCategory === 'Scrap and Recycling Manager') {
    return combined.includes('scrap') || combined.includes('recycl') || combined.includes('svc-005');
  }
  if (selectedCategory === 'Tank Cleaning' || selectedCategory === 'Sump Cleaning') {
    // Tank & Sump Cleaning are handled by Scrap & Recycling Manager partners and dedicated Tank/Sump partners
    return combined.includes('tank') || combined.includes('sump') || combined.includes('scrap') || combined.includes('recycl');
  }
  return combined.includes(selectedCategory.toLowerCase());
};

const FALLBACK_PARTNERS = [
  { id: 'P-101', name: 'Marcus Vance', category: 'Scrap and Recycling Manager', selectedServiceType: 'Scrap and Recycling Manager', completedCount: 12, rating: 4.9, earnings: 320.00, status: 'active', kycStatus: 'approved' },
  { id: 'P-102', name: 'Aisha Rahman', category: 'Vehicle Cleaning Service', selectedServiceType: 'Vehicle Cleaning Service', completedCount: 15, rating: 4.8, earnings: 450.00, status: 'active', kycStatus: 'approved' },
];

const Partners = () => {
  const cached = getCachedValue('/api/v1/data/partners');
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [partners, setPartners] = useState(() => cached?.data || []);
  const [loading, setLoading] = useState(!cached?.data);
  const [refreshing, setRefreshing] = useState(false);
  const [isOffline, setIsOffline] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const fetchPartners = useCallback(async ({ forceRefresh = false } = {}) => {
    try {
      if (partners.length === 0) setLoading(true);
      if (forceRefresh) setRefreshing(true);
      setErrorMsg('');
      setIsOffline(false);

      const data = await fetchCachedEndpoint('/api/v1/data/partners', { forceRefresh });

      if (data?.data) {
        setPartners(data.data);
      } else if (Array.isArray(data)) {
        setPartners(data);
      }
    } catch (error) {
      console.warn('[Partners API Error] /api/v1/data/partners failed.', error.message);
      setIsOffline(true);
      setErrorMsg(`Gateway Connection Failure: ${error.message || 'Offline'}. Displaying fallback partner registry.`);
      if (partners.length === 0) setPartners(FALLBACK_PARTNERS);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [partners.length]);

  useEffect(() => {
    fetchPartners();
  }, [fetchPartners]);

  const handlePartnerDeleted = (partnerId) => {
    setPartners((prev) => prev.filter((p) => p.id !== partnerId));
  };

  const filteredPartners = useMemo(
    () => partners.filter((p) => matchesPartnerCategory(p, selectedCategory)),
    [partners, selectedCategory]
  );

  const activeCount = filteredPartners.filter(p => p.status === 'active').length;
  const pendingCount = filteredPartners.filter(p => p.status === 'pending').length;
  const approvedKyc = filteredPartners.filter(p => p.kycStatus === 'approved').length;

  return (
    <div className="space-y-6">
      {/* Header Section */}
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">Partner Management</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Clean partner directory with verified contact info, service areas, KYC status, and supported verticals (including Sump & Tank Cleaning).
          </p>
        </div>

        <div className="flex items-center gap-3 flex-wrap">
          {isOffline && (
            <div className="flex items-center gap-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 px-3.5 py-2 text-xs font-bold text-amber-700 dark:text-amber-500 border border-amber-100/50 dark:border-amber-900/40 shadow-xs">
              <WifiOff className="h-4 w-4 shrink-0" />
              <span>Offline Database Active</span>
            </div>
          )}
          <PartnerFilter selectedCategory={selectedCategory} onChange={setSelectedCategory} />
          <button
            onClick={() => fetchPartners({ forceRefresh: true })}
            disabled={loading || refreshing}
            className="flex items-center gap-2 rounded-xl bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-bold text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors shadow-sm cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading || refreshing ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <ExportButton type="partners" getData={() => filteredPartners} />
        </div>
      </div>

      {/* Network Alert Notification */}
      {errorMsg && (
        <div className="flex items-start gap-3 rounded-xl bg-rose-50 dark:bg-rose-950/20 border border-rose-100 dark:border-rose-900/30 p-4 text-xs font-semibold text-rose-700 dark:text-rose-400">
          <AlertTriangle className="h-4.5 w-4.5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
          <div>
            <span className="font-extrabold block">Network Communication Warning</span>
            <p className="mt-0.5 text-rose-600 dark:text-rose-400 font-medium">{errorMsg}</p>
          </div>
        </div>
      )}

      {/* Aggregate Metrics Row */}
      <div className="grid gap-6 sm:grid-cols-3">
        <div className="rounded-2xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm flex items-center gap-4">
          <span className="rounded-xl bg-violet-50 dark:bg-violet-950/40 border border-violet-100 dark:border-violet-900/40 p-3 text-violet-600 dark:text-violet-400">
            <Users className="h-5 w-5" />
          </span>
          <div>
            <span className="text-[10px] text-slate-400 font-bold block uppercase tracking-wider">Active Partners</span>
            <h4 className="text-lg font-extrabold text-slate-900 dark:text-white mt-0.5">
              {loading ? <span className="inline-block h-5 w-16 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" /> : `${activeCount} Active`}
            </h4>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm flex items-center gap-4">
          <span className="rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-100 dark:border-emerald-900/40 p-3 text-emerald-600 dark:text-emerald-400">
            <CheckSquare className="h-5 w-5" />
          </span>
          <div>
            <span className="text-[10px] text-slate-400 font-bold block uppercase tracking-wider">KYC Approved</span>
            <h4 className="text-lg font-extrabold text-slate-900 dark:text-white mt-0.5">
              {loading ? <span className="inline-block h-5 w-16 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" /> : `${approvedKyc} Verified`}
            </h4>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm flex items-center gap-4">
          <span className="rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-100 dark:border-amber-900/40 p-3 text-amber-600 dark:text-amber-400">
            <Coins className="h-5 w-5" />
          </span>
          <div>
            <span className="text-[10px] text-slate-400 font-bold block uppercase tracking-wider">Pending Review</span>
            <h4 className="text-lg font-extrabold text-slate-900 dark:text-white mt-0.5">
              {loading ? <span className="inline-block h-5 w-24 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" /> : `${pendingCount} Pending`}
            </h4>
          </div>
        </div>
      </div>

      {/* Partner Performance Registry Table */}
      {loading ? (
        <div className="flex flex-col items-center justify-center p-12 bg-white dark:bg-slate-900 rounded-2xl border border-slate-100 dark:border-slate-800 shadow-sm min-h-[300px]">
          <Loader2 className="h-8 w-8 animate-spin text-violet-600 mb-3" />
          <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">Querying Partner Registry...</span>
        </div>
      ) : (
        <PartnerTable partners={filteredPartners} onPartnerDeleted={handlePartnerDeleted} />
      )}
    </div>
  );
};

export default Partners;
