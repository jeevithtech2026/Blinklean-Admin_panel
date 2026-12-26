import React, { useState, useMemo, useEffect } from 'react';
import {
  ShieldAlert, ArrowUpDown, ChevronLeft, ChevronRight, Search,
  Clock, CreditCard, Calendar, UserCheck, AlertCircle, Recycle,
  CalendarClock, Phone, MapPin, Eye, Tag, Trash2, SlidersHorizontal, X, AlertTriangle
} from 'lucide-react';
import { useTheme } from '../context/ThemeContext';
import axiosInstance from '../api/axiosInstance';
import BookingDetailsModal from './BookingDetailsModal';
import {
  classifyServiceCategory,
  isScrapBooking,
  formatInr,
  parseBookingTimestamp,
  formatIstDateTime,
  formatRelativeTime,
  formatBookingSchedule,
} from '../utils/dataHelpers';
import {
  STATUS_FILTER_OPTIONS,
  matchesStatusFilter,
  getStatusMeta,
  formatArrivalRelativeLabel,
  buildPartnerOverlapMap,
} from '../utils/bookingWorkflow';

const BookingsTable = ({
  bookings,
  allBookings,
  partners = [],
  statusFilter = 'all',
  onStatusFilterChange,
  onBookingDeleted,
  onBookingUpdated,
  onRefreshBookings,
  focusBookingId = '',
  onClearFocusBookingId,
}) => {
  const { density } = useTheme();
  const effectiveAllBookings = Array.isArray(allBookings) ? allBookings : bookings;

  const [searchQuery, setSearchQuery] = useState('');
  const [partnerFilter, setPartnerFilter] = useState('');
  const [cityPinFilter, setCityPinFilter] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [showFilters, setShowFilters] = useState(false);

  const [sortField, setSortField] = useState('createdAt');
  const [sortDirection, setSortDirection] = useState('desc');
  const [currentPage, setCurrentPage] = useState(1);
  const [rowsPerPage, setRowsPerPage] = useState(50);
  const [selectedBookingId, setSelectedBookingId] = useState(null);
  const [deletingId, setDeletingId] = useState(null);

  const partnerOverlapMap = useMemo(
    () => buildPartnerOverlapMap(effectiveAllBookings, 60),
    [effectiveAllBookings]
  );

  const selectedBooking = useMemo(() => {
    if (!selectedBookingId) return null;
    return (
      bookings.find((b) => b.bookingId === selectedBookingId) ||
      effectiveAllBookings.find((b) => b.bookingId === selectedBookingId) ||
      null
    );
  }, [bookings, effectiveAllBookings, selectedBookingId]);

  // Deep link support from notification bell click (?bookingId=...)
  useEffect(() => {
    if (!focusBookingId) return;
    const match =
      bookings.find((b) => b.bookingId === focusBookingId) ||
      effectiveAllBookings.find((b) => b.bookingId === focusBookingId);
    if (match) {
      setSelectedBookingId(match.bookingId);
      onClearFocusBookingId?.();
    }
  }, [focusBookingId, bookings, effectiveAllBookings, onClearFocusBookingId]);

  const handleDeleteBooking = async (booking) => {
    const id = booking?.bookingId || booking?.id;
    if (!id) return;
    const confirmed = window.confirm(`Delete booking "${id}" (${booking.customerName || 'Customer'})?`);
    if (!confirmed) return;
    setDeletingId(id);
    try {
      await axiosInstance.delete(`/api/v1/data/bookings/${encodeURIComponent(id)}`);
      if (selectedBookingId === id) setSelectedBookingId(null);
      onBookingDeleted?.(id);
    } catch (err) {
      window.alert(err.response?.data?.error || err.message || 'Failed to delete booking');
    } finally {
      setDeletingId(null);
    }
  };

  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, statusFilter, partnerFilter, cityPinFilter, dateFrom, dateTo, bookings.length]);

  const hasActiveFilters = Boolean(
    searchQuery.trim() ||
    (statusFilter && statusFilter !== 'all') ||
    partnerFilter.trim() ||
    cityPinFilter.trim() ||
    dateFrom ||
    dateTo
  );

  const clearAllFilters = () => {
    setSearchQuery('');
    setPartnerFilter('');
    setCityPinFilter('');
    setDateFrom('');
    setDateTo('');
    onStatusFilterChange?.('all');
  };

  const filteredBookings = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const partnerQ = partnerFilter.trim().toLowerCase();
    const cityQ = cityPinFilter.trim().toLowerCase();
    const fromMs = dateFrom ? new Date(`${dateFrom}T00:00:00`).getTime() : null;
    const toMs = dateTo ? new Date(`${dateTo}T23:59:59.999`).getTime() : null;

    return bookings.filter((b) => {
      if (!matchesStatusFilter(b.status, statusFilter)) return false;

      if (query) {
        const hay = [
          b.bookingId,
          b.customerName,
          b.customerPhone,
          b.customerEmail,
          b.address,
          b.customerCity,
          b.serviceArea,
          b.pincode,
          b.serviceName,
          b.subService,
          b.assignedPartnerName,
          b.partnerName,
          b.partnerId,
          b.paymentId,
          b.razorpayPaymentId,
          b.scheduledArrivalTime,
          b.scheduledArrivalAt,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(query)) return false;
      }

      if (partnerQ) {
        const pName = `${b.assignedPartnerName || ''} ${b.partnerName || ''} ${b.partnerId === 'UNASSIGNED' ? 'unassigned' : b.partnerId || ''}`.toLowerCase();
        if (!pName.includes(partnerQ)) return false;
      }

      if (cityQ) {
        const cText = `${b.customerCity || ''} ${b.serviceArea || ''} ${b.pincode || ''} ${b.address || ''}`.toLowerCase();
        if (!cText.includes(cityQ)) return false;
      }

      if (fromMs || toMs) {
        const ts = parseBookingTimestamp(b.createdAt || b.date || b.updatedAt);
        if (!ts) return false;
        if (fromMs && ts < fromMs) return false;
        if (toMs && ts > toMs) return false;
      }

      return true;
    });
  }, [bookings, searchQuery, statusFilter, partnerFilter, cityPinFilter, dateFrom, dateTo]);

  const sortedBookings = useMemo(() => {
    if (!sortField || !sortDirection) return filteredBookings;
    return [...filteredBookings].sort((a, b) => {
      let valA = a[sortField];
      let valB = b[sortField];

      if (sortField === 'amount') {
        valA = Number(valA) || 0;
        valB = Number(valB) || 0;
      } else if (sortField === 'createdAt') {
        valA = parseBookingTimestamp(a.createdAt || a.updatedAt);
        valB = parseBookingTimestamp(b.createdAt || b.updatedAt);
      } else if (sortField === 'scheduledArrivalAt') {
        valA = parseBookingTimestamp(a.scheduledArrivalAt || a.scheduledArrivalTime);
        valB = parseBookingTimestamp(b.scheduledArrivalAt || b.scheduledArrivalTime);
      } else {
        valA = (valA || '').toString().toLowerCase();
        valB = (valB || '').toString().toLowerCase();
      }

      if (sortDirection === 'asc') return valA < valB ? -1 : valA > valB ? 1 : 0;
      return valA > valB ? -1 : valA < valB ? 1 : 0;
    });
  }, [filteredBookings, sortField, sortDirection]);

  const paginatedBookings = useMemo(() => {
    const start = (currentPage - 1) * rowsPerPage;
    return sortedBookings.slice(start, start + rowsPerPage);
  }, [sortedBookings, currentPage, rowsPerPage]);

  const totalPages = Math.max(1, Math.ceil(sortedBookings.length / rowsPerPage));

  const handleSort = (field) => {
    if (sortField !== field) { setSortField(field); setSortDirection('asc'); }
    else if (sortDirection === 'asc') setSortDirection('desc');
    else { setSortField(null); setSortDirection(null); }
  };

  const renderSortIndicator = (field) => {
    if (sortField !== field) return <ArrowUpDown className="h-3 w-3 text-slate-300 dark:text-slate-600" />;
    return sortDirection === 'asc' ? <span className="text-violet-600">▲</span> : <span className="text-violet-600">▼</span>;
  };

  const isCompact = density === 'compact';
  const thPadding = isCompact ? 'px-4 py-2.5 text-[10px]' : 'px-5 py-3.5 text-xs';
  const tdPadding = isCompact ? 'px-4 py-2.5' : 'px-5 py-3.5';
  const bodyTextSize = isCompact ? 'text-xs' : 'text-sm';
  const avatarSize = isCompact ? 'h-7 w-7 text-xs rounded-lg' : 'h-8 w-8 text-xs rounded-xl';

  return (
    <div className="space-y-4">
      {/* Search & Multi-Facet Filter Bar */}
      <div className="rounded-2xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs space-y-3">
        <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center">
          <div className="flex-1 flex items-center gap-2.5 px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
            <Search className="h-4 w-4 text-slate-400 shrink-0" />
            <input
              type="text"
              placeholder="Search booking ID, customer name / phone / email, partner, city / pincode, or service..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full bg-transparent text-xs sm:text-sm text-slate-700 dark:text-slate-200 outline-none placeholder-slate-400"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
                aria-label="Clear search"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <select
            value={statusFilter}
            onChange={(e) => onStatusFilterChange?.(e.target.value)}
            className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs font-bold text-slate-700 dark:text-slate-200 outline-none focus:border-violet-500 cursor-pointer"
          >
            {STATUS_FILTER_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setShowFilters((v) => !v)}
            className={`inline-flex items-center justify-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold border transition-colors cursor-pointer ${
              showFilters || partnerFilter || cityPinFilter || dateFrom || dateTo
                ? 'bg-violet-50 dark:bg-violet-950/40 text-violet-700 dark:text-violet-300 border-violet-200 dark:border-violet-800'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            Filters
          </button>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={clearAllFilters}
              className="text-xs font-bold text-rose-600 dark:text-rose-400 hover:underline px-2 cursor-pointer"
            >
              Clear
            </button>
          )}
        </div>

        {showFilters && (
          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">Partner Name</label>
              <input
                type="text"
                value={partnerFilter}
                onChange={(e) => setPartnerFilter(e.target.value)}
                placeholder="e.g., Suresh or unassigned"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-xs outline-none focus:border-violet-500"
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">City / Pincode</label>
              <input
                type="text"
                value={cityPinFilter}
                onChange={(e) => setCityPinFilter(e.target.value)}
                placeholder="e.g., Bengaluru or 560040"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-xs outline-none focus:border-violet-500"
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">Date From</label>
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-xs outline-none focus:border-violet-500"
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">Date To</label>
              <input
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-xs outline-none focus:border-violet-500"
              />
            </div>
          </div>
        )}
      </div>

      {/* Table */}
      <div className="rounded-2xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50/75 dark:bg-slate-800/40 border-b border-slate-100 dark:border-slate-800 font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider select-none">
                <th className={thPadding}>Customer &amp; Address</th>
                <th className={thPadding}>Service / Scrap</th>
                <th className={thPadding}>Partner</th>
                <th className={thPadding} onClick={() => handleSort('amount')}>
                  <div className="flex items-center gap-1.5 cursor-pointer">Amount {renderSortIndicator('amount')}</div>
                </th>
                <th className={thPadding} onClick={() => handleSort('status')}>
                  <div className="flex items-center gap-1.5 cursor-pointer">Status {renderSortIndicator('status')}</div>
                </th>
                <th className={thPadding} onClick={() => handleSort('scheduledArrivalAt')}>
                  <div className="flex items-center gap-1.5 cursor-pointer">Confirmed / Slot {renderSortIndicator('scheduledArrivalAt')}</div>
                </th>
                <th className={thPadding} onClick={() => handleSort('createdAt')}>
                  <div className="flex items-center gap-1.5 cursor-pointer">Booked On {renderSortIndicator('createdAt')}</div>
                </th>
                <th className={`${thPadding} text-right`}>Actions</th>
              </tr>
            </thead>
            <tbody className={`divide-y divide-slate-100 dark:divide-slate-800 ${bodyTextSize}`}>
              {paginatedBookings.length > 0 ? (
                paginatedBookings.map((booking) => {
                  const isAssigned = Boolean(booking.partnerId && booking.partnerId !== 'UNASSIGNED');
                  const assignedPartner = booking.assignedPartnerName || booking.partnerName;
                  const partnerPhone = booking.assignedPartnerPhone || booking.partnerPhone;
                  const isScrap = isScrapBooking(booking);
                  const vertical = classifyServiceCategory(booking);
                  const paymentId = booking.paymentId || booking.razorpayPaymentId;
                  const statusMeta = getStatusMeta(booking.status);
                  const schedule = formatBookingSchedule(booking);
                  const arrivalCount = Number(booking.arrivalUpdateCount || 0);
                  const arrivalRel = booking.scheduledArrivalAt ? formatArrivalRelativeLabel(booking.scheduledArrivalAt) : '';
                  const reasonSnippet = booking.rejectionReason || booking.cancellationReason || booking.statusReason || '';

                  return (
                    <tr
                      key={booking.bookingId}
                      onClick={() => setSelectedBookingId(booking.bookingId)}
                      className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors cursor-pointer"
                    >
                      {/* Customer Info */}
                      <td className={`${tdPadding} max-w-[260px]`}>
                        <div className="flex items-start gap-2.5">
                          <div className={`flex items-center justify-center shrink-0 bg-violet-50 dark:bg-violet-950/30 border border-violet-100 dark:border-violet-900/40 font-bold text-violet-700 dark:text-violet-400 ${avatarSize}`}>
                            {(booking.customerName || '?').split(' ').map((n) => n[0]).join('').slice(0, 2).toUpperCase()}
                          </div>
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-bold text-slate-900 dark:text-white leading-tight">{booking.customerName || '—'}</span>
                              {booking.servicePin && (
                                <span className="text-[9px] font-mono font-bold bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 px-1.5 py-0.5 rounded border border-amber-200/70 dark:border-amber-800">
                                  PIN: {booking.servicePin}
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
                              <span className="font-mono font-semibold text-slate-500">{booking.bookingId}</span>
                              {booking.customerPhone && booking.customerPhone !== '—' && (
                                <>
                                  <span className="text-slate-300 dark:text-slate-700">•</span>
                                  <a
                                    href={`tel:${booking.customerPhone}`}
                                    onClick={(e) => e.stopPropagation()}
                                    className="inline-flex items-center gap-1 font-bold text-indigo-600 dark:text-indigo-400 hover:underline"
                                  >
                                    <Phone className="h-3 w-3" />
                                    {booking.customerPhone}
                                  </a>
                                </>
                              )}
                            </div>
                            {booking.address && booking.address !== '—' && (
                              <div className="flex items-start gap-1 text-[11px] text-slate-500 dark:text-slate-400 leading-snug pt-0.5">
                                <MapPin className="h-3 w-3 text-rose-500 shrink-0 mt-0.5" />
                                <span className="line-clamp-2">{booking.address}</span>
                              </div>
                            )}
                          </div>
                        </div>
                      </td>

                      {/* Service / Scrap */}
                      <td className={tdPadding}>
                        <div className="font-bold text-slate-800 dark:text-slate-200">{booking.serviceName || '—'}</div>
                        <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                          <span className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-bold ${
                            isScrap
                              ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                              : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                          }`}>
                            {isScrap && <Recycle className="h-2.5 w-2.5" />}
                            {vertical}
                          </span>
                          {booking.subService && (
                            <span className="text-[11px] text-slate-500 dark:text-slate-400">{booking.subService.replace('\n', ' ')}</span>
                          )}
                        </div>
                        {(booking.totalWeightKg || booking.estimatedWeightLabel) && (
                          <div className="mt-1">
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-100 dark:border-emerald-900/30">
                              <Recycle className="h-3 w-3" />
                              {booking.totalWeightKg ? `Actual: ${booking.totalWeightKg} kg` : `Est: ${booking.estimatedWeightLabel}`}
                            </span>
                          </div>
                        )}
                      </td>

                      {/* Partner */}
                      <td className={tdPadding}>
                        {isAssigned ? (
                          <div className="flex items-center gap-2">
                            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-100 dark:border-emerald-900/30 text-emerald-700 dark:text-emerald-400 font-bold text-xs">
                              <UserCheck className="h-3.5 w-3.5" />
                            </div>
                            <div>
                              <div className="font-bold text-slate-800 dark:text-slate-200 text-xs capitalize">
                                {assignedPartner || booking.partnerId.slice(0, 10)}
                              </div>
                              {partnerPhone && (
                                <a
                                  href={`tel:${partnerPhone}`}
                                  onClick={(e) => e.stopPropagation()}
                                  className="inline-flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold hover:underline"
                                >
                                  <Phone className="h-2.5 w-2.5" />
                                  {partnerPhone}
                                </a>
                              )}
                            </div>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 text-xs font-semibold w-fit">
                            <AlertCircle className="h-3.5 w-3.5 text-amber-500" />
                            <span>Unassigned</span>
                          </div>
                        )}
                      </td>

                      {/* Amount */}
                      <td className={tdPadding}>
                        <div className="flex items-center gap-1.5">
                          <span className="font-extrabold text-slate-900 dark:text-white">
                            {formatInr(booking.amount, { decimals: 2 })}
                          </span>
                          {booking.isPaid && (
                            <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[9px] font-bold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800">
                              PAID
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 flex-wrap text-[10px] font-semibold text-slate-400 mt-0.5">
                          <span className="inline-flex items-center gap-1">
                            <CreditCard className="h-3 w-3" /> {booking.paymentMethod || 'Pay at Service'}
                          </span>
                          {booking.couponCode && (
                            <span className="inline-flex items-center gap-0.5 rounded bg-violet-50 dark:bg-violet-950/40 text-violet-700 dark:text-violet-300 px-1.5 py-0.5 text-[9px] font-bold border border-violet-200/60 dark:border-violet-800">
                              <Tag className="h-2.5 w-2.5" /> {booking.couponCode}
                            </span>
                          )}
                        </div>
                        {paymentId && (
                          <div className="text-[10px] font-mono text-slate-400 truncate max-w-[140px] mt-0.5" title={paymentId}>
                            {paymentId}
                          </div>
                        )}
                      </td>

                      {/* Status + Reason Snippet */}
                      <td className={`${tdPadding} max-w-[200px]`}>
                        <span className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10px] font-bold border ${statusMeta.badgeClass}`}>
                          <Clock className="h-3 w-3" />
                          {statusMeta.label}
                        </span>
                        {(booking.status === 'rejected' || booking.status === 'cancelled') && reasonSnippet && (
                          <div className={`text-[10px] font-semibold mt-1 line-clamp-2 ${
                            booking.status === 'rejected' ? 'text-orange-600 dark:text-orange-400' : 'text-rose-600 dark:text-rose-400'
                          }`}>
                            {reasonSnippet}
                          </div>
                        )}
                      </td>

                      {/* Confirmed Arrival / Preferred Slot */}
                      <td className={tdPadding}>
                        {(() => {
                          const overlaps = partnerOverlapMap.get(booking.bookingId) || [];
                          if (schedule.isConfirmed) {
                            const highlightClass = schedule.isOverdue
                              ? 'bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800/80 text-rose-800 dark:text-rose-200'
                              : arrivalCount > 1
                              ? 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800/80 text-amber-900 dark:text-amber-200'
                              : 'bg-indigo-50 dark:bg-indigo-950/35 border-indigo-200 dark:border-indigo-800/80 text-indigo-900 dark:text-indigo-200';
                            return (
                              <div className={`rounded-xl border px-2.5 py-1.5 w-fit max-w-[200px] ${highlightClass}`}>
                                <div className="flex items-center gap-1 text-[9px] font-extrabold uppercase tracking-wider opacity-85">
                                  <CalendarClock className="h-3 w-3 shrink-0" />
                                  <span>{schedule.isOverdue ? 'Arrival Overdue' : 'Confirmed Arrival'}</span>
                                </div>
                                <div className="font-extrabold text-xs mt-0.5 leading-snug">
                                  {schedule.date}
                                </div>
                                <div className="text-[10px] font-semibold opacity-80 mt-0.5">
                                  {arrivalRel || schedule.istTime || 'Confirmed (IST)'}
                                </div>
                                {(arrivalCount > 1 || overlaps.length > 0) && (
                                  <div className="flex flex-wrap gap-1 mt-1">
                                    {arrivalCount > 1 && (
                                      <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-amber-200/80 dark:bg-amber-900/60 text-amber-900 dark:text-amber-200 text-[9px] font-extrabold">
                                        UPDATED {arrivalCount}x
                                      </span>
                                    )}
                                    {overlaps.length > 0 && (
                                      <span
                                        className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-rose-100 dark:bg-rose-900/50 text-rose-700 dark:text-rose-200 border border-rose-200 dark:border-rose-700 text-[9px] font-extrabold"
                                        title={`Same partner overlap with: ${overlaps.map((o) => `${o.bookingId} (${o.scheduledArrivalTime})`).join(', ')}`}
                                      >
                                        <AlertTriangle className="h-2.5 w-2.5" />
                                        Overlap ({overlaps.length})
                                      </span>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          }
                          return (
                            <div>
                              <span className="text-[9px] font-bold uppercase tracking-wider text-slate-400 block">
                                Preferred slot
                              </span>
                              <div className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-300 text-xs mt-0.5">
                                <Calendar className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                                <span>{schedule.date}</span>
                              </div>
                              <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5 ml-5">
                                {schedule.time}
                              </div>
                            </div>
                          );
                        })()}
                      </td>

                      {/* Booked On */}
                      <td className={tdPadding}>
                        {(() => {
                          const rawCreated = booking.createdAt || booking.updatedAt;
                          const created = formatIstDateTime(rawCreated, { includeSeconds: true });
                          const relative = formatRelativeTime(rawCreated);
                          return created ? (
                            <div>
                              <div className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-300 text-xs">
                                <CalendarClock className="h-3.5 w-3.5 text-violet-400" />
                                {created.date}
                              </div>
                              <div className="text-[10px] text-violet-600 dark:text-violet-400 font-semibold mt-0.5 ml-5">
                                {created.time}
                              </div>
                              {relative && <div className="text-[10px] text-slate-400 mt-0.5 ml-5">{relative}</div>}
                            </div>
                          ) : (
                            <span className="text-slate-400">—</span>
                          );
                        })()}
                      </td>

                      {/* Actions */}
                      <td className={`${tdPadding} text-right`}>
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedBookingId(booking.bookingId);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-violet-50 dark:hover:bg-violet-950/40 text-slate-700 dark:text-slate-200 hover:text-violet-700 dark:hover:text-violet-300 text-xs font-bold transition-colors cursor-pointer"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            Manage
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteBooking(booking);
                            }}
                            disabled={deletingId === booking.bookingId}
                            className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border border-rose-200 dark:border-rose-900/50 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-600 dark:text-rose-400 text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
                            title="Delete Test/Fake Booking"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan="8" className="px-6 py-12 text-center text-slate-400 dark:text-slate-500">
                    <div className="flex flex-col items-center gap-3">
                      <ShieldAlert className="h-9 w-9 text-slate-300 dark:text-slate-700" />
                      <h4 className="text-sm font-bold text-slate-800 dark:text-slate-300">No bookings found</h4>
                      <p className="text-xs text-slate-500 max-w-xs mx-auto leading-normal">
                        {hasActiveFilters
                          ? 'No bookings match your current search or filter criteria.'
                          : 'No live bookings returned from AWS DynamoDB yet.'}
                      </p>
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        <div className="border-t border-slate-100 dark:border-slate-800 px-6 py-4 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between bg-slate-50/50 dark:bg-slate-800/20 text-xs font-semibold text-slate-500 dark:text-slate-400">
          <div className="flex items-center gap-4">
            <span className="text-[10px] uppercase font-bold tracking-wider text-slate-400">Rows per page:</span>
            <select
              value={rowsPerPage}
              onChange={(e) => { setRowsPerPage(Number(e.target.value)); setCurrentPage(1); }}
              className="bg-transparent font-bold text-slate-700 dark:text-slate-300 outline-none cursor-pointer border border-slate-200 dark:border-slate-800 px-2.5 py-1 rounded-lg"
            >
              {[10, 25, 50, 100].map((size) => (
                <option key={size} value={size} className="bg-white dark:bg-slate-900">{size} rows</option>
              ))}
            </select>
          </div>
          <div className="flex items-center justify-between sm:justify-end gap-6 w-full sm:w-auto">
            <span>
              Page <span className="font-bold text-slate-800 dark:text-slate-200">{currentPage}</span> of{' '}
              <span className="font-bold text-slate-800 dark:text-slate-200">{totalPages}</span> ({sortedBookings.length} bookings)
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                disabled={currentPage === 1}
                className="flex items-center justify-center p-2 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-400 disabled:opacity-40 cursor-pointer"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                disabled={currentPage === totalPages}
                className="flex items-center justify-center p-2 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-400 disabled:opacity-40 cursor-pointer"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Complete Booking Details & Admin Actions Modal (keyed by bookingId for strict per-order isolation) */}
      {selectedBooking && (
        <BookingDetailsModal
          key={selectedBooking.bookingId}
          booking={selectedBooking}
          allBookings={effectiveAllBookings}
          partners={partners}
          onClose={() => setSelectedBookingId(null)}
          onBookingUpdated={onBookingUpdated}
          onRefreshBookings={onRefreshBookings}
        />
      )}
    </div>
  );
};

export default BookingsTable;
