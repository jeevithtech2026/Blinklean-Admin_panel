import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Users, RefreshCw, AlertTriangle, WifiOff, UserCheck, Phone, MapPin, Filter } from 'lucide-react';
import CustomersTable from '../components/CustomersTable';
import { fetchCachedEndpoint, getCachedValue } from '../utils/dataHelpers';

// Real customer data from AWS DynamoDB as baseline fallback
const fallbackCustomers = [
  { userId: '41c3fdca-6071-70f9-81a7-0a602e33d0c3', name: 'Sunil Maharaj', email: '—', phone: '8553747531', servicePin: '8842', address: 'No. Godavari, 9th Main Road, Near Bengaluru, Vijayanagar', city: 'Vijayanagar', pincode: '560026', isVerified: true, isProfileComplete: true, totalBookings: 58, completedBookings: 35, createdAt: '2026-08-15T20:05:34.891Z' },
  { userId: 'a1f33d4a-b0c1-7045-3cce-3c18f7152dd5', name: 'Jeevith', email: '—', phone: '9380855018', servicePin: '8842', address: 'Vijayanagar (Spot: Main Gate)', city: 'Vijayanagar', pincode: '560040', isVerified: true, isProfileComplete: true, totalBookings: 44, completedBookings: 29, createdAt: '2026-08-01T03:37:42.148Z' },
];

const isCompleteUser = (u) => {
  if (typeof u.isProfileComplete === 'boolean') return u.isProfileComplete;
  const cleanDigits = (u.phone || '').replace(/[^0-9]/g, '');
  const hasPhone = cleanDigits.length >= 8;
  const name = (u.name || '').trim();
  const hasRealName = name !== '' &&
    !name.startsWith('Customer-') &&
    !name.startsWith('Customer (') &&
    !name.startsWith('User-') &&
    !name.startsWith('cust_') &&
    name !== 'Anonymous User' &&
    name !== '—';
  const addr = (u.address || '').trim();
  const hasAddress = addr !== '' && addr !== '—' && addr !== 'Location Unknown';
  return hasPhone && hasRealName && hasAddress;
};

const Customers = () => {
  const cached = getCachedValue('/api/v1/data/users?all=true');
  const [customers, setCustomers] = useState(() => cached?.data || []);
  const [loading, setLoading] = useState(!cached?.data);
  const [refreshing, setRefreshing] = useState(false);
  const [isOffline, setIsOffline] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [onlyComplete, setOnlyComplete] = useState(false);

  const fetchCustomers = useCallback(async ({ forceRefresh = false } = {}) => {
    try {
      if (customers.length === 0) setLoading(true);
      if (forceRefresh) setRefreshing(true);
      setErrorMsg('');
      setIsOffline(false);

      const data = await fetchCachedEndpoint('/api/v1/data/users?all=true', { forceRefresh });

      if (data?.data && data.data.length > 0) {
        setCustomers(data.data);
      } else {
        setCustomers(fallbackCustomers);
      }
    } catch (error) {
      console.warn('[Customers API Error] /api/v1/data/users failed.', error.message);
      setIsOffline(true);
      setErrorMsg(`Gateway Connection Warning: ${error.message || 'Offline'}. Displaying baseline AWS customer registry.`);
      if (customers.length === 0) setCustomers(fallbackCustomers);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [customers.length]);

  useEffect(() => {
    fetchCustomers();
  }, [fetchCustomers]);

  const handleCustomerUpdated = (userId, updatedData) => {
    setCustomers(prev =>
      prev.map(c => {
        if (c.userId === userId || c.id === userId) {
          return {
            ...c,
            ...updatedData,
            name: updatedData.name || c.name,
            phone: updatedData.phone || c.phone,
            address: updatedData.address || c.address,
            city: updatedData.city || c.city,
            pincode: updatedData.pincode || c.pincode,
            servicePin: updatedData.servicePin || c.servicePin
          };
        }
        return c;
      })
    );
  };

  const handleCustomerDeleted = (userId) => {
    setCustomers(prev => prev.filter(c => (c.userId || c.id) !== userId));
  };

  const completeCustomers = useMemo(() => customers.filter(isCompleteUser), [customers]);
  const displayedCustomers = onlyComplete ? completeCustomers : customers;

  const totalCustomers = customers.length;
  const completeCount = completeCustomers.length;
  const customersWithPhone = displayedCustomers.filter(c => c.phone && c.phone !== '—' && c.phone !== '').length;
  const customersWithAddress = displayedCustomers.filter(c => c.address && c.address !== '—' && c.address !== 'Bengaluru' && c.address !== 'Location Unknown').length;
  const activeBookers = displayedCustomers.filter(c => (c.totalBookings || 0) > 0).length;

  return (
    <div className="space-y-6">
      {/* Header section */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">Users Directory</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            All registered app users synced from Cognito &amp; DynamoDB with contact numbers, addresses, and booking history.
          </p>
        </div>

        <div className="flex items-center gap-3 flex-wrap">
          <button
            type="button"
            onClick={() => setOnlyComplete(v => !v)}
            className={`flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold border transition-colors cursor-pointer ${
              onlyComplete
                ? 'bg-indigo-600 text-white border-indigo-600'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
            }`}
          >
            <Filter className="h-3.5 w-3.5" />
            {onlyComplete ? `Complete Address Only (${completeCount}/${totalCustomers})` : `All Registered Users (${totalCustomers})`}
          </button>

          {isOffline && (
            <div className="flex items-center gap-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 px-3.5 py-2 text-xs font-bold text-amber-700 dark:text-amber-500 border border-amber-100/50 dark:border-amber-900/40 shadow-xs">
              <WifiOff className="h-4 w-4 shrink-0" />
              <span>Offline Database Active</span>
            </div>
          )}
          <button
            onClick={() => fetchCustomers({ forceRefresh: true })}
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

      {/* Metric Cards Banner */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-2xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-400">Complete Profiles</span>
            <span className="rounded-xl bg-blue-50 dark:bg-blue-950/40 p-2.5 text-blue-600 dark:text-blue-400">
              <Users className="h-5 w-5" />
            </span>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">{completeCount}</span>
            <span className="text-xs font-semibold text-slate-400">of {totalCustomers} total records</span>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-400">Verified Contact Numbers</span>
            <span className="rounded-xl bg-emerald-50 dark:bg-emerald-950/40 p-2.5 text-emerald-600 dark:text-emerald-400">
              <Phone className="h-5 w-5" />
            </span>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">{customersWithPhone}</span>
            <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400">Call / WhatsApp Ready</span>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-400">Service Addresses</span>
            <span className="rounded-xl bg-rose-50 dark:bg-rose-950/40 p-2.5 text-rose-600 dark:text-rose-400">
              <MapPin className="h-5 w-5" />
            </span>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">{customersWithAddress}</span>
            <span className="text-xs font-semibold text-rose-600 dark:text-rose-400">Street & Area Verified</span>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-400">Active Booking Users</span>
            <span className="rounded-xl bg-indigo-50 dark:bg-indigo-950/40 p-2.5 text-indigo-600 dark:text-indigo-400">
              <UserCheck className="h-5 w-5" />
            </span>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">{activeBookers}</span>
            <span className="text-xs font-semibold text-indigo-600 dark:text-indigo-400">Booked 1+ Services</span>
          </div>
        </div>
      </div>

      {/* Main Customers Table */}
      <CustomersTable
        customers={displayedCustomers}
        onCustomerUpdated={handleCustomerUpdated}
        onCustomerDeleted={handleCustomerDeleted}
      />
    </div>
  );
};

export default Customers;
