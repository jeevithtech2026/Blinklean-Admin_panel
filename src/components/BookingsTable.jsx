import React, { useState, useMemo, useEffect } from 'react';
import {
  ShieldAlert, ArrowUpDown, ChevronLeft, ChevronRight, Search, CheckCircle,
  Clock, XCircle, CreditCard, Calendar, UserCheck, AlertCircle, Recycle,
  CalendarClock, Phone, MapPin, Eye, X, Tag, Receipt, MessageSquare, User, KeyRound, ShieldCheck, Loader2, Trash2
} from 'lucide-react';
import { useTheme } from '../context/ThemeContext';
import axiosInstance from '../api/axiosInstance';
import {
  classifyServiceCategory,
  formatInr,
  parseBookingTimestamp,
  formatIstDateTime,
  formatRelativeTime,
  formatBookingSchedule,
} from '../utils/dataHelpers';

const BookingsTable = ({ bookings, onBookingDeleted }) => {
  const { density } = useTheme();

  const [searchQuery, setSearchQuery] = useState('');
  const [sortField, setSortField] = useState('createdAt');
  const [sortDirection, setSortDirection] = useState('desc');
  const [currentPage, setCurrentPage] = useState(1);
  const [rowsPerPage, setRowsPerPage] = useState(50);
  const [selectedBooking, setSelectedBooking] = useState(null);
  const [rzpVerifyState, setRzpVerifyState] = useState({ loading: false, result: null, error: '' });
  const [deletingId, setDeletingId] = useState(null);

  const handleDeleteBooking = async (booking) => {
    const id = booking?.bookingId || booking?.id;
    if (!id) return;
    const confirmed = window.confirm(`Delete booking "${id}" (${booking.customerName || 'Customer'})?`);
    if (!confirmed) return;
    setDeletingId(id);
    try {
      await axiosInstance.delete(`/api/v1/data/bookings/${encodeURIComponent(id)}`);
      if (selectedBooking?.bookingId === id) setSelectedBooking(null);
      onBookingDeleted?.(id);
    } catch (err) {
      window.alert(err.response?.data?.error || err.message || 'Failed to delete booking');
    } finally {
      setDeletingId(null);
    }
  };

  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, bookings.length]);

  useEffect(() => {
    setRzpVerifyState({ loading: false, result: null, error: '' });
  }, [selectedBooking?.id]);

  const handleVerifyRazorpay = async (paymentId) => {
    if (!paymentId) return;
    setRzpVerifyState({ loading: true, result: null, error: '' });
    try {
      const res = await axiosInstance.get(`/api/v1/data/razorpay/verify/${encodeURIComponent(paymentId)}`);
      setRzpVerifyState({ loading: false, result: res.data?.data || null, error: '' });
    } catch (err) {
      setRzpVerifyState({
        loading: false,
        result: null,
        error: err.response?.data?.message || err.message || 'Verification failed',
      });
    }
  };

  const getStatusBadge = (status) => {
    const s = (status || '').toLowerCase().replace(/[_-]/g, ' ').trim();
    switch (s) {
      case 'completed':
        return <span className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10px] font-bold border bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-400 border-emerald-100 dark:border-emerald-900/30 capitalize"><CheckCircle className="h-3 w-3" />Completed</span>;
      case 'confirmed':
      case 'open':
        return <span className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10px] font-bold border bg-teal-50 dark:bg-teal-950/30 text-teal-700 dark:text-teal-400 border-teal-100 dark:border-teal-900/30 capitalize"><CheckCircle className="h-3 w-3" />Confirmed</span>;
      case 'assigned':
      case 'en route':
      case 'enroute':
      case 'on the way':
      case 'arrived':
      case 'in progress':
      case 'inprogress':
        return <span className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10px] font-bold border bg-blue-50 dark:bg-blue-950/30 text-blue-700 dark:text-blue-400 border-blue-100 dark:border-blue-900/30 capitalize"><Clock className="h-3 w-3" />{s}</span>;
      case 'pending':
        return <span className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10px] font-bold border bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-500 border-amber-100 dark:border-amber-900/30"><Clock className="h-3 w-3" />Pending</span>;
      case 'cancelled':
      case 'canceled':
      case 'failed':
      case 'unfulfilled':
        return <span className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10px] font-bold border bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-400 border-rose-100 dark:border-rose-900/30 capitalize"><XCircle className="h-3 w-3" />{s}</span>;
      default:
        return <span className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10px] font-bold border bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-100 dark:border-slate-700 capitalize"><Clock className="h-3 w-3" />{status || 'Unknown'}</span>;
    }
  };

  const filteredBookings = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return bookings;
    return bookings.filter((b) =>
      (b.customerName || '').toLowerCase().includes(query) ||
      (b.bookingId || '').toLowerCase().includes(query) ||
      (b.serviceName || '').toLowerCase().includes(query) ||
      (b.subService || '').toLowerCase().includes(query) ||
      (b.customerPhone || '').toLowerCase().includes(query) ||
      (b.address || '').toLowerCase().includes(query) ||
      (b.serviceArea || '').toLowerCase().includes(query) ||
      (b.paymentId || b.razorpayPaymentId || '').toLowerCase().includes(query) ||
      (b.assignedPartnerName || b.partnerName || b.partner || '').toLowerCase().includes(query)
    );
  }, [bookings, searchQuery]);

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
      {/* Search */}
      <div className="rounded-2xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm flex items-center gap-3">
        <Search className="h-4.5 w-4.5 text-slate-400 dark:text-slate-500 shrink-0" />
        <input
          type="text"
          placeholder="Search by booking ID, customer name, phone, address, partner, payment ID, or service..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="w-full bg-transparent text-sm text-slate-700 dark:text-slate-350 outline-none placeholder-slate-400 dark:placeholder-slate-600"
        />
      </div>

      {/* Table */}
      <div className="rounded-2xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50/75 dark:bg-slate-850/50 border-b border-slate-100 dark:border-slate-800 font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider select-none">
                <th className={thPadding}>Customer Details & Address</th>
                <th className={thPadding}>Service & Vertical</th>
                <th className={thPadding}>Assigned Partner</th>
                <th className={thPadding} onClick={() => handleSort('amount')}>
                  <div className="flex items-center gap-1.5 cursor-pointer">Amount Paid {renderSortIndicator('amount')}</div>
                </th>
                <th className={thPadding} onClick={() => handleSort('status')}>
                  <div className="flex items-center gap-1.5 cursor-pointer">Status {renderSortIndicator('status')}</div>
                </th>
                <th className={thPadding}>Schedule</th>
                <th className={thPadding} onClick={() => handleSort('createdAt')}>
                  <div className="flex items-center gap-1.5 cursor-pointer">Booked On {renderSortIndicator('createdAt')}</div>
                </th>
                <th className={`${thPadding} text-right`}>Details</th>
              </tr>
            </thead>
            <tbody className={`divide-y divide-slate-100 dark:divide-slate-800 ${bodyTextSize}`}>
              {paginatedBookings.length > 0 ? (
                paginatedBookings.map((booking) => {
                  const assignedPartner = booking.assignedPartnerName || booking.partnerName || booking.partner;
                  const partnerPhone = booking.assignedPartnerPhone || booking.partnerPhone;
                  const isAssigned = Boolean(assignedPartner && assignedPartner !== 'Unassigned' && assignedPartner !== 'UNASSIGNED' && assignedPartner.trim() !== '');
                  const scrapWeight = booking.scrapWeight || booking.weight || booking.collectedWeight || booking.quantity || booking.estimatedWeight;
                  const vertical = classifyServiceCategory(booking);
                  const paymentId = booking.paymentId || booking.razorpayPaymentId;

                  return (
                    <tr
                      key={booking.bookingId || Math.random()}
                      onClick={() => setSelectedBooking(booking)}
                      className="hover:bg-slate-50/70 dark:hover:bg-slate-850/40 transition-colors cursor-pointer"
                    >
                      {/* Customer Info + Phone + Full Address */}
                      <td className={`${tdPadding} max-w-[280px]`}>
                        <div className="flex items-start gap-2.5">
                          <div className={`flex items-center justify-center shrink-0 bg-violet-50 dark:bg-violet-950/30 border border-violet-100 dark:border-violet-900/40 font-bold text-violet-700 dark:text-violet-400 ${avatarSize}`}>
                            {(booking.customerName || '?').split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase()}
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

                      {/* Service Info */}
                      <td className={tdPadding}>
                        <div className="font-bold text-slate-800 dark:text-slate-200">{booking.serviceName || '—'}</div>
                        <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                          <span className="inline-block rounded-md px-1.5 py-0.5 text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                            {vertical}
                          </span>
                          {booking.subService && (
                            <span className="text-[11px] text-slate-500 dark:text-slate-400">{booking.subService.replace('\n', ' ')}</span>
                          )}
                        </div>
                        {scrapWeight && (
                          <div className="mt-1">
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-100 dark:border-emerald-900/30">
                              <Recycle className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                              Weight: {scrapWeight} kg
                            </span>
                          </div>
                        )}
                      </td>

                      {/* Assigned Partner Column */}
                      <td className={tdPadding}>
                        {isAssigned ? (
                          <div className="flex items-center gap-2">
                            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-100 dark:border-emerald-900/30 text-emerald-700 dark:text-emerald-400 font-bold text-xs">
                              <UserCheck className="h-3.5 w-3.5" />
                            </div>
                            <div>
                              <div className="font-bold text-slate-800 dark:text-slate-200 text-xs capitalize">{assignedPartner}</div>
                              {partnerPhone ? (
                                <a
                                  href={`tel:${partnerPhone}`}
                                  onClick={(e) => e.stopPropagation()}
                                  className="inline-flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold hover:underline"
                                >
                                  <Phone className="h-2.5 w-2.5" />
                                  {partnerPhone}
                                </a>
                              ) : (
                                <span className="text-[10px] text-slate-400 font-mono">
                                  {booking.partnerId ? `${booking.partnerId.slice(0, 10)}...` : 'Partner Assigned'}
                                </span>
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

                      {/* Exact Amount Paid & Payment Details */}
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
                        <div className="flex items-center gap-1.5 flex-wrap text-[10px] font-semibold text-slate-400 dark:text-slate-500 mt-0.5">
                          <span className="inline-flex items-center gap-1">
                            <CreditCard className="h-3 w-3" /> {booking.paymentMethod || 'Online'}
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

                      {/* Status */}
                      <td className={tdPadding}>{getStatusBadge(booking.status)}</td>

                      {/* Schedule Date & Time */}
                      <td className={tdPadding}>
                        {(() => {
                          const schedule = formatBookingSchedule(booking);
                          return (
                            <>
                              <div className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-300 text-xs">
                                <Calendar className="h-3.5 w-3.5 text-slate-400" />
                                {schedule.date}
                              </div>
                              <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5 ml-5">
                                {schedule.time}
                              </div>
                            </>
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
                              {relative && (
                                <div className="text-[10px] text-slate-400 mt-0.5 ml-5">
                                  {relative}
                                </div>
                              )}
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
                              setSelectedBooking(booking);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-violet-50 dark:hover:bg-violet-950/40 text-slate-700 dark:text-slate-200 hover:text-violet-700 dark:hover:text-violet-300 text-xs font-bold transition-colors cursor-pointer"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            View
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteBooking(booking);
                            }}
                            disabled={deletingId === (booking.bookingId || booking.id)}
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
                      <h4 className="text-sm font-bold text-slate-800 dark:text-slate-300">No records found</h4>
                      <p className="text-xs text-slate-500 max-w-xs mx-auto leading-normal">
                        No bookings match your current search criteria.
                      </p>
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        <div className="border-t border-slate-100 dark:border-slate-800 px-6 py-4 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between bg-slate-50/50 dark:bg-slate-850/20 text-xs font-semibold text-slate-500 dark:text-slate-400">
          <div className="flex items-center gap-4">
            <span className="text-[10px] uppercase font-bold tracking-wider text-slate-400">Rows per page:</span>
            <select
              value={rowsPerPage}
              onChange={(e) => { setRowsPerPage(Number(e.target.value)); setCurrentPage(1); }}
              className="bg-transparent font-bold text-slate-700 dark:text-slate-350 outline-none cursor-pointer border border-slate-200 dark:border-slate-800 px-2.5 py-1 rounded-lg"
            >
              {[10, 25, 50, 100].map((size) => (
                <option key={size} value={size} className="bg-white dark:bg-slate-900">{size} rows</option>
              ))}
            </select>
          </div>
          <div className="flex items-center justify-between sm:justify-end gap-6 w-full sm:w-auto">
            <span>Page <span className="font-bold text-slate-800 dark:text-slate-200">{currentPage}</span> of <span className="font-bold text-slate-800 dark:text-slate-200">{totalPages}</span> ({sortedBookings.length} bookings)</span>
            <div className="flex items-center gap-1.5">
              <button onClick={() => setCurrentPage((p) => Math.max(1, p - 1))} disabled={currentPage === 1} className="flex items-center justify-center p-2 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-400 disabled:opacity-40 cursor-pointer">
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))} disabled={currentPage === totalPages} className="flex items-center justify-center p-2 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-400 disabled:opacity-40 cursor-pointer">
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Booking Full Details Modal */}
      {selectedBooking && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs"
          onClick={() => setSelectedBooking(null)}
        >
          <div
            className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl w-full max-w-2xl overflow-hidden border border-slate-200 dark:border-slate-800 max-h-[90vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between p-5 border-b border-slate-100 dark:border-slate-800">
              <div>
                <div className="flex items-center gap-2.5">
                  <h3 className="text-lg font-bold text-slate-900 dark:text-white">Booking Details</h3>
                  {getStatusBadge(selectedBooking.status)}
                </div>
                <p className="text-xs font-mono text-slate-500 mt-0.5">ID: {selectedBooking.bookingId}</p>
              </div>
              <button
                onClick={() => setSelectedBooking(null)}
                className="p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-400 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto text-sm">
              {/* Customer Details Card */}
              <div className="rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                    <User className="h-3.5 w-3.5 text-indigo-500" /> Customer Information
                  </span>
                  {selectedBooking.servicePin && (
                    <span className="inline-flex items-center gap-1 text-xs font-mono font-bold bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 px-2 py-0.5 rounded border border-amber-200 dark:border-amber-800">
                      <KeyRound className="h-3 w-3" /> Service PIN: {selectedBooking.servicePin}
                    </span>
                  )}
                </div>
                <div className="grid sm:grid-cols-2 gap-3 text-xs">
                  <div>
                    <span className="text-slate-400 block">Full Name</span>
                    <span className="font-bold text-slate-900 dark:text-white text-sm">{selectedBooking.customerName || '—'}</span>
                  </div>
                  <div>
                    <span className="text-slate-400 block">Phone & WhatsApp</span>
                    <div className="flex items-center gap-2 mt-0.5">
                      <a href={`tel:${selectedBooking.customerPhone}`} className="font-bold text-indigo-600 dark:text-indigo-400 hover:underline">
                        {selectedBooking.customerPhone || '—'}
                      </a>
                      {selectedBooking.customerPhone && selectedBooking.customerPhone !== '—' && (
                        <a
                          href={`https://wa.me/91${selectedBooking.customerPhone.replace(/\D/g, '').slice(-10)}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 text-[10px] font-bold border border-emerald-200 dark:border-emerald-800"
                        >
                          <MessageSquare className="h-3 w-3" /> WhatsApp
                        </a>
                      )}
                    </div>
                  </div>
                  {selectedBooking.customerEmail && selectedBooking.customerEmail !== '—' && (
                    <div>
                      <span className="text-slate-400 block">Email</span>
                      <span className="font-semibold text-slate-700 dark:text-slate-300">{selectedBooking.customerEmail}</span>
                    </div>
                  )}
                  <div>
                    <span className="text-slate-400 block">User ID</span>
                    <span className="font-mono text-slate-600 dark:text-slate-400 break-all">{selectedBooking.userId || 'guest'}</span>
                  </div>
                </div>
                <div className="pt-1 text-xs">
                  <span className="text-slate-400 block">Full Service Address</span>
                  <p className="font-semibold text-slate-800 dark:text-slate-200 mt-0.5 flex items-start gap-1.5">
                    <MapPin className="h-3.5 w-3.5 text-rose-500 shrink-0 mt-0.5" />
                    <span>
                      {selectedBooking.address || '—'}
                      {selectedBooking.serviceArea ? ` (${selectedBooking.serviceArea}` : ''}
                      {selectedBooking.pincode ? ` - ${selectedBooking.pincode}` : ''}
                      {selectedBooking.serviceArea ? ')' : ''}
                    </span>
                  </p>
                </div>
              </div>

              {/* Exact IST Booking Timeline */}
              {(() => {
                const bookedIst = formatIstDateTime(selectedBooking.createdAt || selectedBooking.updatedAt, { includeSeconds: true });
                const scheduleIst = formatBookingSchedule(selectedBooking);
                const startedIst = formatIstDateTime(selectedBooking.startedAt, { includeSeconds: true });
                const completedIst = formatIstDateTime(selectedBooking.completedAt, { includeSeconds: true });
                return (
                  <div className="rounded-xl border border-violet-100 dark:border-violet-900/40 bg-violet-50/40 dark:bg-violet-950/20 p-4 space-y-2.5">
                    <span className="text-xs font-bold uppercase tracking-wider text-violet-700 dark:text-violet-400 flex items-center gap-1.5">
                      <CalendarClock className="h-3.5 w-3.5" /> Exact Booking Timeline (IST)
                    </span>
                    <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                      <div>
                        <span className="text-slate-500 block">Booked At</span>
                        <span className="font-bold text-slate-900 dark:text-white block">
                          {bookedIst ? `${bookedIst.date}` : '—'}
                        </span>
                        <span className="text-[11px] font-semibold text-violet-600 dark:text-violet-400">
                          {bookedIst ? bookedIst.time : ''}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Scheduled Slot</span>
                        <span className="font-bold text-slate-900 dark:text-white block">{scheduleIst.date}</span>
                        <span className="text-[11px] text-slate-600 dark:text-slate-300">{scheduleIst.time}</span>
                      </div>
                      {startedIst && (
                        <div>
                          <span className="text-slate-500 block">Job Started</span>
                          <span className="font-bold text-slate-900 dark:text-white block">{startedIst.date}</span>
                          <span className="text-[11px] text-amber-600 dark:text-amber-400 font-semibold">{startedIst.time}</span>
                        </div>
                      )}
                      {completedIst && (
                        <div>
                          <span className="text-slate-500 block">Job Completed</span>
                          <span className="font-bold text-slate-900 dark:text-white block">{completedIst.date}</span>
                          <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold">{completedIst.time}</span>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })()}

              {/* Payment & Exact Amount Card */}
              <div className="rounded-xl border border-emerald-100 dark:border-emerald-900/40 bg-emerald-50/40 dark:bg-emerald-950/20 p-4 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                    <Receipt className="h-3.5 w-3.5" /> Exact Payment Breakdown
                  </span>
                  {(selectedBooking.paymentId || selectedBooking.razorpayPaymentId) && (
                    <button
                      type="button"
                      onClick={() => handleVerifyRazorpay(selectedBooking.paymentId || selectedBooking.razorpayPaymentId)}
                      disabled={rzpVerifyState.loading}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white px-2.5 py-1 text-[11px] font-bold transition-colors cursor-pointer"
                    >
                      {rzpVerifyState.loading ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <ShieldCheck className="h-3 w-3" />
                      )}
                      Verify Live in Razorpay
                    </button>
                  )}
                </div>
                <div className="grid sm:grid-cols-3 gap-3 text-xs">
                  <div>
                    <span className="text-slate-500 block">Exact Amount Paid</span>
                    <span className="text-xl font-black text-emerald-700 dark:text-emerald-300">
                      {formatInr(selectedBooking.amount, { decimals: 2 })}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 block">Payment Method</span>
                    <span className="font-bold text-slate-800 dark:text-slate-200">{selectedBooking.paymentMethod || 'Online'}</span>
                    {selectedBooking.couponCode && (
                      <span className="block text-[11px] font-bold text-violet-600 dark:text-violet-400 mt-0.5">
                        Coupon: {selectedBooking.couponCode}
                      </span>
                    )}
                  </div>
                  <div>
                    <span className="text-slate-500 block">Partner Payout</span>
                    <span className="font-bold text-slate-800 dark:text-slate-200">
                      {formatInr(selectedBooking.payout ?? selectedBooking.amount, { decimals: 2 })}
                    </span>
                  </div>
                </div>
                {(selectedBooking.paymentId || selectedBooking.razorpayPaymentId || selectedBooking.razorpayOrderId) && (
                  <div className="grid sm:grid-cols-2 gap-2 pt-1 text-[11px] font-mono text-slate-500">
                    <div>Payment ID: {selectedBooking.paymentId || selectedBooking.razorpayPaymentId || '—'}</div>
                    <div>Order ID: {selectedBooking.razorpayOrderId || '—'}</div>
                  </div>
                )}
                {rzpVerifyState.error && (
                  <div className="rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 px-3 py-2 text-xs text-rose-700 dark:text-rose-300 font-medium">
                    Razorpay check error: {rzpVerifyState.error}
                  </div>
                )}
                {rzpVerifyState.result && (() => {
                  const rzpTime = formatIstDateTime(rzpVerifyState.result.createdAt, { includeSeconds: true });
                  return (
                    <div className="rounded-lg bg-white/80 dark:bg-slate-900/80 border border-emerald-200 dark:border-emerald-800 p-3 text-xs space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
                          <ShieldCheck className="h-3.5 w-3.5" />
                          Razorpay Live Status: {String(rzpVerifyState.result.status || 'unknown').toUpperCase()}
                        </span>
                        <span className="font-mono text-[11px] text-slate-500">{rzpVerifyState.result.id}</span>
                      </div>
                      <div className="grid sm:grid-cols-3 gap-2 text-[11px]">
                        <div>
                          <span className="text-slate-500">Captured Net: </span>
                          <strong className="text-slate-900 dark:text-white">{formatInr(rzpVerifyState.result.netAmount, { decimals: 2 })}</strong>
                          {rzpVerifyState.result.amountRefunded > 0 && (
                            <span className="text-rose-600 ml-1">(Refunded {formatInr(rzpVerifyState.result.amountRefunded, { decimals: 2 })})</span>
                          )}
                        </div>
                        <div>
                          <span className="text-slate-500">Method: </span>
                          <strong className="text-slate-900 dark:text-white uppercase">
                            {rzpVerifyState.result.method || '—'}
                            {rzpVerifyState.result.vpa ? ` (${rzpVerifyState.result.vpa})` : ''}
                          </strong>
                        </div>
                        <div>
                          <span className="text-slate-500">Paid At: </span>
                          <strong className="text-slate-900 dark:text-white">
                            {rzpTime ? `${rzpTime.date}, ${rzpTime.time}` : '—'}
                          </strong>
                        </div>
                      </div>
                    </div>
                  );
                })()}
              </div>

              {/* Service & Partner Card */}
              <div className="grid sm:grid-cols-2 gap-4">
                <div className="rounded-xl border border-slate-100 dark:border-slate-800 p-4 space-y-1.5 text-xs">
                  <span className="font-bold uppercase tracking-wider text-slate-400 block">Service Info</span>
                  <div className="font-bold text-slate-900 dark:text-white text-sm">{selectedBooking.serviceName}</div>
                  <div className="text-slate-500">Vertical: <strong className="text-slate-700 dark:text-slate-300">{classifyServiceCategory(selectedBooking)}</strong></div>
                  {selectedBooking.subService && <div className="text-slate-500">Option: {selectedBooking.subService}</div>}
                  {selectedBooking.instructions && <div className="text-slate-500">Notes: {selectedBooking.instructions}</div>}
                  {selectedBooking.cancellationReason && (
                    <div className="text-rose-600 dark:text-rose-400 font-semibold pt-1">
                      Reason: {selectedBooking.cancellationReason}
                    </div>
                  )}
                </div>

                <div className="rounded-xl border border-slate-100 dark:border-slate-800 p-4 space-y-1.5 text-xs">
                  <span className="font-bold uppercase tracking-wider text-slate-400 block">Assigned Partner</span>
                  {selectedBooking.assignedPartnerName ? (
                    <>
                      <div className="font-bold text-slate-900 dark:text-white text-sm capitalize">{selectedBooking.assignedPartnerName}</div>
                      {selectedBooking.assignedPartnerPhone && (
                        <a href={`tel:${selectedBooking.assignedPartnerPhone}`} className="font-bold text-emerald-600 dark:text-emerald-400 hover:underline block">
                          {selectedBooking.assignedPartnerPhone}
                        </a>
                      )}
                      <div className="font-mono text-slate-400 break-all">ID: {selectedBooking.partnerId}</div>
                    </>
                  ) : (
                    <div className="text-amber-600 font-semibold">Not yet assigned to a partner</div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default BookingsTable;
