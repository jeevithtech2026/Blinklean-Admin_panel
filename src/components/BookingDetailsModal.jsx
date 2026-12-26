import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  X, User, Phone, MessageSquare, MapPin, ExternalLink, KeyRound, CalendarClock,
  Receipt, ShieldCheck, Loader2, Recycle, AlertTriangle, XCircle, CheckCircle,
  UserCheck, Send, Bell, Mail, Smartphone, Clock, Package, Heart, RefreshCw, Save
} from 'lucide-react';
import axiosInstance from '../api/axiosInstance';
import { useNotification } from '../context/NotificationContext';
import {
  classifyServiceCategory,
  isScrapBooking,
  isActiveBookingStatus,
  formatInr,
  formatIstDateTime,
  formatBookingSchedule,
  normalizePartnerId,
  normalizeBookingsList,
} from '../utils/dataHelpers';
import {
  ADMIN_STATUS_OPTIONS,
  getStatusMeta,
  getBookingTimelineSteps,
  formatScheduledArrivalLabel,
  formatArrivalRelativeLabel,
  getIstDateInputValue,
  extractIstDateTimeInputs,
  parseIstDateTimeInputs,
  findPartnerArrivalOverlaps,
  updateBookingStatusApi,
  resendBookingConfirmationApi,
  sendBookingToAdminEmailApi,
} from '../utils/bookingWorkflow';

const BookingDetailsModal = ({
  booking,
  allBookings = [],
  partners = [],
  onClose,
  onBookingUpdated,
  onRefreshBookings,
}) => {
  const { showNotification } = useNotification();
  const [liveBooking, setLiveBooking] = useState(booking);
  const activeBookingIdRef = useRef(booking?.bookingId || '');

  // Track which form panels have unsaved local edits so 12s live AWS updates
  // immediately reflect remote Partner/Admin changes without clobbering active typing.
  const [isPartnerDirty, setIsPartnerDirty] = useState(false);
  const [isScheduleDirty, setIsScheduleDirty] = useState(false);
  const [isStatusDirty, setIsStatusDirty] = useState(false);

  // Sync local view when parent refreshes booking list
  useEffect(() => {
    activeBookingIdRef.current = booking?.bookingId || '';
    setLiveBooking(booking);
  }, [booking]);

  // Razorpay live verification
  const [rzpVerifyState, setRzpVerifyState] = useState({ loading: false, result: null, error: '' });

  // Partner Assignment form
  const [selectedPartnerId, setSelectedPartnerId] = useState(normalizePartnerId(booking?.partnerId));

  // Schedule / Reschedule exact arrival form (explicitly in IST Asia/Kolkata)
  const initialInputs = useMemo(() => extractIstDateTimeInputs(booking?.scheduledArrivalAt), [booking?.scheduledArrivalAt]);
  const [arrivalDate, setArrivalDate] = useState(initialInputs.date);
  const [arrivalTime, setArrivalTime] = useState(initialInputs.time);

  // Status Update form
  const [nextStatus, setNextStatus] = useState(booking?.status || 'pending');
  const [rejectionReason, setRejectionReason] = useState(booking?.rejectionReason || booking?.statusReason || '');
  const [cancellationReason, setCancellationReason] = useState(booking?.cancellationReason || '');

  // Action states (never fake success; surface errors + retry)
  const [actionState, setActionState] = useState({
    active: null, // 'partner' | 'schedule' | 'status' | null
    error: '',
    conflict: false,
    success: '',
    lastPayload: null,
  });

  // Resend notification confirmation state
  const [notifState, setNotifState] = useState({ loading: false, result: null, error: '' });
  const [adminEmailState, setAdminEmailState] = useState({ loading: false, result: null, error: '' });

  const activePartners = useMemo(() => {
    return (partners || []).filter((p) => {
      const id = p.id || p.partnerId;
      if (!id || id === 'UNASSIGNED') return false;
      const st = String(p.status || 'active').toLowerCase();
      return !['blocked', 'suspended', 'inactive', 'deleted'].includes(st);
    });
  }, [partners]);

  // Keep non-dirty controls synchronized when Partner App or another Admin updates this order live
  useEffect(() => {
    if (!booking) return;
    if (!isPartnerDirty) {
      setSelectedPartnerId(normalizePartnerId(booking.partnerId));
    }
  }, [booking?.bookingId, booking?.partnerId, isPartnerDirty]);

  useEffect(() => {
    if (!booking) return;
    if (!isScheduleDirty && booking.scheduledArrivalAt) {
      const parsed = extractIstDateTimeInputs(booking.scheduledArrivalAt);
      setArrivalDate(parsed.date);
      setArrivalTime(parsed.time);
    }
  }, [booking?.bookingId, booking?.scheduledArrivalAt, isScheduleDirty]);

  useEffect(() => {
    if (!booking) return;
    if (!isStatusDirty) {
      setNextStatus(booking.status || 'pending');
      setRejectionReason(booking.rejectionReason || booking.statusReason || '');
      setCancellationReason(booking.cancellationReason || '');
    }
  }, [booking?.bookingId, booking?.status, booking?.rejectionReason, booking?.statusReason, booking?.cancellationReason, isStatusDirty]);

  useEffect(() => {
    if (!booking) return;
    setIsPartnerDirty(false);
    setIsScheduleDirty(false);
    setIsStatusDirty(false);
    setSelectedPartnerId(normalizePartnerId(booking.partnerId));
    const parsed = extractIstDateTimeInputs(booking.scheduledArrivalAt);
    setArrivalDate(parsed.date);
    setArrivalTime(parsed.time);
    setNextStatus(booking.status || 'pending');
    setRejectionReason(booking.rejectionReason || booking.statusReason || '');
    setCancellationReason(booking.cancellationReason || '');
    setRzpVerifyState({ loading: false, result: null, error: '' });
    setNotifState({ loading: false, result: null, error: '' });
    setAdminEmailState({ loading: false, result: null, error: '' });
    setActionState({ active: null, error: '', conflict: false, success: '', lastPayload: null });
    // Reset form controls only when switching to a different booking ID
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [booking?.bookingId]);

  if (!liveBooking) return null;

  const isScrap = isScrapBooking(liveBooking);
  const statusMeta = getStatusMeta(liveBooking.status);
  const timelineSteps = getBookingTimelineSteps(liveBooking.status);
  const isRejected = liveBooking.status === 'rejected';
  const isCancelled = liveBooking.status === 'cancelled';
  const isPartnerAssigned = liveBooking.partnerId && liveBooking.partnerId !== 'UNASSIGNED';
  const arrivalCount = Number(liveBooking.arrivalUpdateCount || 0);
  const arrivalRelative = liveBooking.scheduledArrivalAt ? formatArrivalRelativeLabel(liveBooking.scheduledArrivalAt) : '';
  const hasConfirmedArrival = Boolean(liveBooking.scheduledArrivalTime || liveBooking.scheduledArrivalAt);

  const schedulePreviewDate = parseIstDateTimeInputs(arrivalDate, arrivalTime);
  const schedulePreviewLabel = schedulePreviewDate ? formatScheduledArrivalLabel(schedulePreviewDate) : '';

  // Effective partner for scheduling overlap check: keep already-assigned partner unless unassigned
  const effectiveSchedulePartnerId = isPartnerAssigned
    ? liveBooking.partnerId
    : normalizePartnerId(selectedPartnerId);

  const candidateOverlaps = schedulePreviewDate && effectiveSchedulePartnerId !== 'UNASSIGNED'
    ? findPartnerArrivalOverlaps(
        allBookings,
        { ...liveBooking, partnerId: effectiveSchedulePartnerId },
        schedulePreviewDate.getTime(),
        60
      )
    : [];

  const existingOverlaps = liveBooking.scheduledArrivalAt && isPartnerAssigned
    ? findPartnerArrivalOverlaps(allBookings, liveBooking, liveBooking.scheduledArrivalAt, 60)
    : [];

  const otherPartnerActiveBookings = effectiveSchedulePartnerId !== 'UNASSIGNED'
    ? (allBookings || []).filter(
        (other) =>
          other?.bookingId &&
          other.bookingId !== liveBooking.bookingId &&
          normalizePartnerId(other.partnerId) === effectiveSchedulePartnerId &&
          isActiveBookingStatus(other.status) &&
          (other.scheduledArrivalTime || other.scheduledArrivalAt)
      )
    : [];

  const bookedIst = formatIstDateTime(liveBooking.createdAt, { includeSeconds: true });
  const acceptedIst = formatIstDateTime(liveBooking.acceptedAt, { includeSeconds: true });
  const updatedIst = formatIstDateTime(liveBooking.updatedAt, { includeSeconds: true });
  const startedIst = formatIstDateTime(liveBooking.startedAt, { includeSeconds: true });
  const completedIst = formatIstDateTime(liveBooking.completedAt, { includeSeconds: true });
  const arrivalUpdatedIst = formatIstDateTime(liveBooking.arrivalUpdatedAt, { includeSeconds: true });
  const scheduleInfo = formatBookingSchedule(liveBooking);

  const reasonText =
    liveBooking.rejectionReason ||
    liveBooking.cancellationReason ||
    liveBooking.statusReason ||
    '';

  const hasCoords = liveBooking.latitude !== null && liveBooking.longitude !== null;
  const mapsUrl = hasCoords
    ? `https://www.google.com/maps?q=${encodeURIComponent(`${liveBooking.latitude},${liveBooking.longitude}`)}`
    : null;

  const paymentId = liveBooking.paymentId || liveBooking.razorpayPaymentId;

  const applyUpdate = async (actionKey, payload, successLabel) => {
    const targetBookingId = liveBooking.bookingId;
    const previousSnapshot = liveBooking;
    setActionState({ active: actionKey, error: '', conflict: false, success: '', lastPayload: { actionKey, payload, successLabel } });

    try {
      const res = await updateBookingStatusApi(targetBookingId, {
        ...payload,
        expectedUpdatedAt: previousSnapshot.updatedAt || undefined,
        expectedStatus: previousSnapshot.status || undefined,
      });

      const mergedRaw = {
        ...previousSnapshot,
        ...payload,
        ...(res?.data || {}),
        bookingId: targetBookingId,
        partnerId: normalizePartnerId(res?.data?.partnerId ?? payload.partnerId ?? previousSnapshot.partnerId),
      };
      const normalized = normalizeBookingsList([mergedRaw])[0] || mergedRaw;

      // Discard stale modal updates if admin switched orders mid-flight
      if (activeBookingIdRef.current !== targetBookingId) return;

      setLiveBooking(normalized);
      onBookingUpdated?.(normalized);

      if (actionKey === 'partner') setIsPartnerDirty(false);
      if (actionKey === 'schedule') {
        setIsScheduleDirty(false);
        setIsStatusDirty(false);
        if (normalized.scheduledArrivalAt) {
          const parsed = extractIstDateTimeInputs(normalized.scheduledArrivalAt);
          setArrivalDate(parsed.date);
          setArrivalTime(parsed.time);
        }
        setNextStatus(normalized.status || 'scheduled');
      }
      if (actionKey === 'status') setIsStatusDirty(false);

      const serverOverlaps = Array.isArray(res?.overlapWarnings) ? res.overlapWarnings : [];
      const finalSuccess = serverOverlaps.length > 0
        ? `${successLabel} Note: partner has ${serverOverlaps.length} nearby scheduled order(s) (${serverOverlaps.map((o) => `${o.bookingId} @ ${o.scheduledArrivalTime}`).join(', ')}).`
        : successLabel;

      setActionState({ active: null, error: '', conflict: false, success: finalSuccess, lastPayload: null });
      showNotification(finalSuccess, serverOverlaps.length > 0 ? 'warning' : 'success');
      // Refresh latest AWS state in background to stay authoritative
      onRefreshBookings?.();
    } catch (err) {
      if (activeBookingIdRef.current !== targetBookingId) return;
      // Revert to exact previous snapshot on failure — never fake success
      setLiveBooking(previousSnapshot);
      const httpStatus = err.response?.status;
      if (httpStatus === 409) {
        const conflictMsg =
          err.response?.data?.error ||
          'Conflict (409): This booking was just updated or claimed by a partner. Refreshing latest AWS data...';
        setActionState({ active: null, error: conflictMsg, conflict: true, success: '', lastPayload: null });
        showNotification(conflictMsg, 'warning');
        if (err.response?.data?.data) {
          const fresh = normalizeBookingsList([{ ...previousSnapshot, ...err.response.data.data }])[0];
          if (fresh) {
            setLiveBooking(fresh);
            onBookingUpdated?.(fresh);
            setIsPartnerDirty(false);
            setIsScheduleDirty(false);
            setIsStatusDirty(false);
          }
        }
        onRefreshBookings?.();
      } else {
        const errMsg =
          err.response?.data?.error ||
          err.response?.data?.message ||
          err.message ||
          'Failed to update booking on AWS.';
        setActionState({
          active: null,
          error: errMsg,
          conflict: false,
          success: '',
          lastPayload: { actionKey, payload, successLabel },
        });
        showNotification(`Update failed: ${errMsg}`, 'error');
      }
    }
  };

  const handleAssignPartner = async () => {
    const safeId = normalizePartnerId(selectedPartnerId);
    if (safeId === 'UNASSIGNED') {
      await applyUpdate(
        'partner',
        { partnerId: 'UNASSIGNED', partnerName: '', partnerPhone: '' },
        `Booking ${liveBooking.bookingId} unassigned (partnerId: "UNASSIGNED").`
      );
      return;
    }

    const found = activePartners.find((p) => (p.id || p.partnerId) === safeId);
    const partnerName = (found?.name || found?.fullName || liveBooking.assignedPartnerName || '').trim();
    const partnerPhone = (found?.phone || found?.phoneNumber || liveBooking.assignedPartnerPhone || '').trim();

    await applyUpdate(
      'partner',
      { partnerId: safeId, partnerName, partnerPhone },
      `Partner ${partnerName || safeId} assigned to ${liveBooking.bookingId}.`
    );
  };

  const handleScheduleArrival = async (e) => {
    e.preventDefault();
    if (!arrivalDate || !arrivalTime) {
      setActionState({ active: null, error: 'Please select both arrival date and time (IST).', conflict: false, success: '', lastPayload: null });
      return;
    }
    const chosen = parseIstDateTimeInputs(arrivalDate, arrivalTime);
    if (!chosen) {
      setActionState({ active: null, error: 'Invalid date or time selected.', conflict: false, success: '', lastPayload: null });
      return;
    }
    if (chosen.getTime() < Date.now() - 60 * 1000) {
      setActionState({ active: null, error: 'Arrival time cannot be in the past (IST). Please select a future date & time.', conflict: false, success: '', lastPayload: null });
      return;
    }

    const nowIso = new Date().toISOString();
    const prevCount = Number(liveBooking.arrivalUpdateCount || 0);
    const readable = formatScheduledArrivalLabel(chosen);
    const chosenIso = chosen.toISOString();
    const arrivalChanged =
      chosenIso !== liveBooking.scheduledArrivalAt ||
      readable !== liveBooking.scheduledArrivalTime;
    const nextCount = arrivalChanged || prevCount === 0 ? prevCount + 1 : prevCount;

    // Preserve already-assigned partner strictly (do not silently reassign from an unsaved dropdown change)
    const safePartnerId = isPartnerAssigned
      ? liveBooking.partnerId
      : normalizePartnerId(selectedPartnerId);
    const partnerObj = safePartnerId !== 'UNASSIGNED'
      ? activePartners.find((p) => (p.id || p.partnerId) === safePartnerId)
      : null;

    // Do not regress mid-flight statuses (enRoute/arrived/inProgress) when adjusting ETA
    const isMidFlight = ['enRoute', 'reached', 'arrived', 'assessmentCompleted', 'inProgress'].includes(liveBooking.status);
    const targetStatus = isMidFlight ? liveBooking.status : 'scheduled';

    const payload = {
      status: targetStatus,
      scheduledArrivalTime: readable,
      scheduledArrivalAt: chosenIso,
      arrivalUpdatedAt: nowIso,
      arrivalUpdateCount: nextCount,
      ...(!isPartnerAssigned && safePartnerId !== 'UNASSIGNED'
        ? {
            partnerId: safePartnerId,
            partnerName: (partnerObj?.name || partnerObj?.fullName || '').trim(),
            partnerPhone: (partnerObj?.phone || partnerObj?.phoneNumber || '').trim(),
          }
        : {}),
    };

    const overrideOk =
      !['cancelled', 'completed'].includes(liveBooking.status) ||
      window.confirm(`This booking is currently "${liveBooking.status}". Are you sure you want to override it to "scheduled"?`);
    if (!overrideOk) return;
    if (['cancelled', 'completed'].includes(liveBooking.status)) payload.forceOverride = true;

    await applyUpdate(
      'schedule',
      payload,
      nextCount > 1
        ? `Order ${liveBooking.bookingId} arrival rescheduled (${nextCount}x) to ${readable} IST.`
        : `Order ${liveBooking.bookingId} arrival confirmed for ${readable} IST.`
    );
  };

  const handleStatusUpdate = async (e) => {
    e.preventDefault();
    const target = nextStatus;
    if (!target) return;

    if (target === 'scheduled' && !hasConfirmedArrival) {
      setActionState({
        active: null,
        error: 'Please confirm an exact arrival date & time in the "Schedule Exact Arrival Time" card before setting status to "scheduled".',
        conflict: false,
        success: '',
        lastPayload: null,
      });
      return;
    }

    if (target === 'rejected' && !rejectionReason.trim()) {
      setActionState({
        active: null,
        error: 'Rejection reason is required when setting status to "rejected".',
        conflict: false,
        success: '',
        lastPayload: null,
      });
      return;
    }

    const isOverridingTerminal =
      ['cancelled', 'completed'].includes(liveBooking.status) && target !== liveBooking.status;
    if (isOverridingTerminal) {
      const confirmed = window.confirm(
        `Warning: Booking ${liveBooking.bookingId} is already "${liveBooking.status}". Override status to "${target}"?`
      );
      if (!confirmed) return;
    }

    const nowIso = new Date().toISOString();
    const payload = {
      status: target,
      ...(isOverridingTerminal ? { forceOverride: true } : {}),
    };

    if (target === 'completed') {
      payload.completedAt = nowIso;
    } else if (target === 'rejected') {
      const reason = rejectionReason.trim();
      payload.rejectionReason = reason;
      payload.statusReason = reason;
    } else if (target === 'cancelled') {
      if (cancellationReason.trim()) {
        payload.cancellationReason = cancellationReason.trim();
        payload.statusReason = cancellationReason.trim();
      }
    }

    await applyUpdate('status', payload, `Booking ${liveBooking.bookingId} status updated to "${target}".`);
  };

  const handleVerifyRazorpay = async (pid) => {
    if (!pid) return;
    setRzpVerifyState({ loading: true, result: null, error: '' });
    try {
      const res = await axiosInstance.get(`/api/v1/data/razorpay/verify/${encodeURIComponent(pid)}`);
      setRzpVerifyState({ loading: false, result: res.data?.data || null, error: '' });
    } catch (err) {
      setRzpVerifyState({
        loading: false,
        result: null,
        error: err.response?.data?.message || err.message || 'Verification failed',
      });
    }
  };

  const handleSendAdminEmail = async () => {
    setAdminEmailState({ loading: true, result: null, error: '' });
    try {
      const res = await sendBookingToAdminEmailApi(liveBooking.bookingId);
      const updated = normalizeBookingsList([{
        ...liveBooking,
        adminEmailStatus: 'sent',
        adminEmailSentAt: res.sentAt || new Date().toISOString(),
        adminEmailSentTo: res.recipients || ['jeevith@blinklean.com', 'sunil@blinklean.com'],
        adminEmailError: '',
      }])[0] || liveBooking;
      setLiveBooking(updated);
      onBookingUpdated?.(updated);
      setAdminEmailState({
        loading: false,
        result: res.message || `Booking sent to ${(res.recipients || []).join(', ')}.`,
        error: '',
      });
      showNotification(`Admin email sent for ${liveBooking.bookingId}.`, 'success');
    } catch (err) {
      const msg =
        err.response?.data?.error ||
        err.response?.data?.message ||
        err.message ||
        'Could not send booking email via AWS SES.';
      setAdminEmailState({ loading: false, result: null, error: msg });
      showNotification(msg, 'error');
    }
  };

  const handleResendConfirmation = async () => {
    setNotifState({ loading: true, result: null, error: '' });
    try {
      const res = await resendBookingConfirmationApi(liveBooking);
      setNotifState({
        loading: false,
        result: res?.message || 'Booking confirmation notification dispatched across email, WhatsApp & SMS.',
        error: '',
      });
      showNotification(`Confirmation resent for ${liveBooking.bookingId}.`, 'success');
    } catch (err) {
      const msg = err.message || 'Could not dispatch confirmation notification.';
      setNotifState({ loading: false, result: null, error: msg });
      showNotification(msg, 'warning');
    }
  };

  const hasScrapPayoutDetails =
    (isScrap && liveBooking.status === 'completed') ||
    liveBooking.actualWeight !== null ||
    liveBooking.totalWeightKg !== null ||
    liveBooking.grossAmount !== null ||
    (Array.isArray(liveBooking.items) && liveBooking.items.length > 0);

  const deliveryStatusEntries =
    liveBooking.notificationDeliveryStatus && typeof liveBooking.notificationDeliveryStatus === 'object'
      ? Object.entries(liveBooking.notificationDeliveryStatus)
      : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl w-full max-w-4xl overflow-hidden border border-slate-200 dark:border-slate-800 max-h-[92vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-lg font-extrabold text-slate-900 dark:text-white">
                {liveBooking.serviceName || 'Booking Details'}
              </h3>
              <span className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10px] font-bold border ${statusMeta.badgeClass}`}>
                {statusMeta.label}
              </span>
              {isScrap && (
                <span className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10px] font-bold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                  <Recycle className="h-3 w-3" /> Scrap &amp; Recycling
                </span>
              )}
              {arrivalCount > 1 && (
                <span className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10px] font-extrabold bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-700">
                  UPDATED {arrivalCount}x
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 flex-wrap text-xs text-slate-500 mt-1">
              <span className="font-mono font-bold text-slate-700 dark:text-slate-300">ID: {liveBooking.bookingId}</span>
              {liveBooking.subService && (
                <>
                  <span>•</span>
                  <span>{liveBooking.subService}</span>
                </>
              )}
              {liveBooking.updatedBy && (
                <>
                  <span>•</span>
                  <span>Last updated by <strong>{liveBooking.updatedBy}</strong></span>
                </>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg hover:bg-slate-200/60 dark:hover:bg-slate-800 text-slate-500 cursor-pointer shrink-0"
            aria-label="Close modal"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="p-5 space-y-5 overflow-y-auto text-sm">
          {/* Prominent Rejection / Cancellation Banner */}
          {(isRejected || isCancelled || reasonText) && (
            <div className={`rounded-xl border p-4 flex items-start gap-3 ${
              isRejected
                ? 'bg-orange-50 dark:bg-orange-950/30 border-orange-200 dark:border-orange-800 text-orange-800 dark:text-orange-300'
                : 'bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-300'
            }`}>
              {isRejected ? <AlertTriangle className="h-5 w-5 shrink-0 mt-0.5" /> : <XCircle className="h-5 w-5 shrink-0 mt-0.5" />}
              <div className="text-xs">
                <span className="font-extrabold uppercase tracking-wider block">
                  {isRejected ? 'Rejection Reason' : isCancelled ? 'Cancellation Reason' : 'Status Reason'}
                </span>
                <p className="font-semibold text-sm mt-0.5">
                  {reasonText || (isRejected ? 'No rejection reason recorded.' : 'No cancellation reason recorded.')}
                </p>
              </div>
            </div>
          )}

          {/* Action Feedback Banner (Error / Conflict / Retry / Success) */}
          {actionState.error && (
            <div className={`rounded-xl border p-3.5 flex items-start justify-between gap-3 text-xs ${
              actionState.conflict
                ? 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300'
                : 'bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300'
            }`}>
              <div className="flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <div>
                  <strong className="block">{actionState.conflict ? 'Conflict Detected (HTTP 409)' : 'AWS Update Failed'}</strong>
                  <span>{actionState.error}</span>
                </div>
              </div>
              {actionState.lastPayload && !actionState.conflict && (
                <button
                  type="button"
                  onClick={() =>
                    applyUpdate(
                      actionState.lastPayload.actionKey,
                      actionState.lastPayload.payload,
                      actionState.lastPayload.successLabel
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white px-2.5 py-1 text-[11px] font-bold shrink-0 cursor-pointer"
                >
                  <RefreshCw className="h-3 w-3" /> Retry
                </button>
              )}
            </div>
          )}
          {actionState.success && (
            <div className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 p-3 flex items-center gap-2 text-xs font-bold text-emerald-700 dark:text-emerald-300">
              <CheckCircle className="h-4 w-4 shrink-0" />
              <span>{actionState.success}</span>
            </div>
          )}

          {/* Visual Order Progress Timeline */}
          <div className="rounded-xl border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-950/40 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                <CalendarClock className="h-3.5 w-3.5 text-violet-500" /> Order Progress &amp; Audit Timeline (IST)
              </span>
              {isScrap && (
                <span className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
                  Scrap workflow: Partner moves atomically pending → scheduled
                </span>
              )}
            </div>

            <div className="overflow-x-auto pb-1">
              <div className="flex items-center justify-between min-w-[560px] gap-1">
                {timelineSteps.map((step, idx) => (
                  <React.Fragment key={step.key}>
                    <div className="flex flex-col items-center text-center min-w-[68px]">
                      <div className={`h-7 w-7 rounded-full flex items-center justify-center border-2 text-[10px] font-extrabold transition-colors ${
                        isRejected || isCancelled
                          ? step.key === 'pending'
                            ? 'bg-slate-800 text-white border-slate-800'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-400 border-slate-200 dark:border-slate-700'
                          : step.done
                          ? step.current
                            ? 'bg-violet-600 text-white border-violet-600 ring-4 ring-violet-100 dark:ring-violet-950'
                            : 'bg-emerald-500 text-white border-emerald-500'
                          : 'bg-slate-50 dark:bg-slate-800 text-slate-400 border-slate-200 dark:border-slate-700'
                      }`}>
                        {step.done && !(isRejected || isCancelled) ? <CheckCircle className="h-3.5 w-3.5" /> : idx + 1}
                      </div>
                      <span className={`text-[10px] font-bold mt-1.5 leading-tight ${
                        step.done && !(isRejected || isCancelled)
                          ? 'text-slate-900 dark:text-white'
                          : 'text-slate-400'
                      }`}>
                        {step.label}
                      </span>
                      {step.key === 'scheduled' && hasConfirmedArrival && !(isRejected || isCancelled) && (
                        <span className={`mt-1 px-1.5 py-0.5 rounded text-[9px] font-extrabold whitespace-nowrap border ${
                          arrivalCount > 1
                            ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-200 border-amber-300 dark:border-amber-700'
                            : 'bg-indigo-100 dark:bg-indigo-950/60 text-indigo-800 dark:text-indigo-200 border-indigo-300 dark:border-indigo-700'
                        }`}>
                          {liveBooking.scheduledArrivalTime || scheduleInfo.date}
                        </span>
                      )}
                    </div>
                    {idx < timelineSteps.length - 1 && (
                      <div className={`flex-1 h-0.5 -mt-4 ${
                        !(isRejected || isCancelled) && timelineSteps[idx + 1].done
                          ? 'bg-emerald-500'
                          : 'bg-slate-200 dark:bg-slate-700'
                      }`} />
                    )}
                  </React.Fragment>
                ))}
              </div>
            </div>

            <div className="grid sm:grid-cols-2 lg:grid-cols-5 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800 text-[11px]">
              <div>
                <span className="text-slate-400 block">Created At</span>
                <span className="font-bold text-slate-800 dark:text-slate-200">
                  {bookedIst ? `${bookedIst.date}, ${bookedIst.time}` : '—'}
                </span>
              </div>
              <div>
                <span className="text-slate-400 block">Accepted At</span>
                <span className="font-bold text-slate-800 dark:text-slate-200">
                  {acceptedIst ? `${acceptedIst.date}, ${acceptedIst.time}` : '—'}
                </span>
              </div>
              <div>
                <span className="text-slate-400 block">Started At</span>
                <span className="font-bold text-slate-800 dark:text-slate-200">
                  {startedIst ? `${startedIst.date}, ${startedIst.time}` : '—'}
                </span>
              </div>
              <div>
                <span className="text-slate-400 block">Completed At</span>
                <span className="font-bold text-emerald-700 dark:text-emerald-400">
                  {completedIst ? `${completedIst.date}, ${completedIst.time}` : '—'}
                </span>
              </div>
              <div>
                <span className="text-slate-400 block">Updated At / By</span>
                <span className="font-bold text-slate-800 dark:text-slate-200 block">
                  {updatedIst ? `${updatedIst.date}, ${updatedIst.time}` : '—'}
                </span>
                {liveBooking.updatedBy && (
                  <span className="text-[10px] text-violet-600 dark:text-violet-400 font-semibold">by {liveBooking.updatedBy}</span>
                )}
              </div>
            </div>
          </div>

          {/* Exact Confirmed / Updated Arrival Time Banner */}
          <div className={`rounded-xl border-2 p-4 space-y-2.5 ${
            scheduleInfo.isOverdue
              ? 'border-rose-300 dark:border-rose-700 bg-rose-50/70 dark:bg-rose-950/25'
              : arrivalCount > 1
              ? 'border-amber-300 dark:border-amber-700 bg-amber-50/60 dark:bg-amber-950/25'
              : hasConfirmedArrival
              ? 'border-indigo-300 dark:border-indigo-700 bg-indigo-50/60 dark:bg-indigo-950/25'
              : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/25'
          }`}>
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className={`text-xs font-extrabold uppercase tracking-wider flex items-center gap-1.5 ${
                scheduleInfo.isOverdue
                  ? 'text-rose-700 dark:text-rose-300'
                  : arrivalCount > 1
                  ? 'text-amber-800 dark:text-amber-300'
                  : hasConfirmedArrival
                  ? 'text-indigo-700 dark:text-indigo-300'
                  : 'text-slate-600 dark:text-slate-400'
              }`}>
                <Clock className="h-4 w-4" />
                {hasConfirmedArrival
                  ? scheduleInfo.isOverdue
                    ? 'Confirmed Arrival Time (Overdue)'
                    : 'Confirmed Expected Arrival Time'
                  : 'Expected Arrival Time (Not Yet Confirmed)'}
              </span>
              <div className="flex items-center gap-1.5 flex-wrap">
                {arrivalRelative && hasConfirmedArrival && (
                  <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-extrabold border ${
                    scheduleInfo.isOverdue
                      ? 'bg-rose-100 dark:bg-rose-900/60 text-rose-800 dark:text-rose-200 border-rose-300 dark:border-rose-700'
                      : 'bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-700'
                  }`}>
                    {arrivalRelative}
                  </span>
                )}
                {arrivalCount > 1 && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-200/80 dark:bg-amber-900/60 text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-700">
                    UPDATED {arrivalCount}x {arrivalUpdatedIst ? `• ${arrivalUpdatedIst.date}, ${arrivalUpdatedIst.time}` : ''}
                  </span>
                )}
              </div>
            </div>
            <div className="grid sm:grid-cols-3 gap-3 text-xs">
              <div>
                <span className="text-slate-500 block">Order {liveBooking.bookingId} Arrival</span>
                <span className="text-lg font-black text-slate-900 dark:text-white">
                  {liveBooking.scheduledArrivalTime || (scheduleInfo.isConfirmed ? scheduleInfo.date : 'Not yet confirmed')}
                </span>
                {scheduleInfo.isConfirmed && scheduleInfo.istTime && (
                  <span className="block text-[10px] font-bold text-indigo-600 dark:text-indigo-400">
                    {scheduleInfo.time}
                  </span>
                )}
              </div>
              <div>
                <span className="text-slate-500 block">ISO Timestamp (UTC)</span>
                <span className="font-mono text-[11px] text-slate-700 dark:text-slate-300 block break-all">
                  {liveBooking.scheduledArrivalAt || '—'}
                </span>
                {arrivalUpdatedIst && (
                  <span className="inline-block mt-0.5 text-[10px] font-semibold text-slate-500">
                    Last scheduled: {arrivalUpdatedIst.date}, {arrivalUpdatedIst.time}
                  </span>
                )}
              </div>
              <div>
                <span className="text-slate-500 block">Preferred Slot (Customer)</span>
                {(() => {
                  const preferred = formatBookingSchedule({
                    ...liveBooking,
                    scheduledArrivalTime: '',
                    scheduled_arrival_time: '',
                    confirmedArrivalTime: '',
                    confirmed_arrival_time: '',
                    scheduledArrivalAt: '',
                    scheduled_arrival_at: '',
                    confirmedArrivalAt: '',
                    confirmed_arrival_at: '',
                  });
                  return (
                    <span className="font-bold text-slate-800 dark:text-slate-200 block">
                      {preferred.date} • {preferred.time}
                    </span>
                  );
                })()}
                {arrivalCount > 0 && (
                  <span className="text-[10px] text-slate-500">Schedule revision: #{arrivalCount}</span>
                )}
              </div>
            </div>
            {existingOverlaps.length > 0 && (
              <div className="rounded-lg bg-rose-100/80 dark:bg-rose-950/60 border border-rose-300 dark:border-rose-700 px-3 py-2 flex items-start gap-2 text-[11px] font-bold text-rose-800 dark:text-rose-200">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>
                  Schedule overlap warning: This partner also has {existingOverlaps.map((o) => `${o.bookingId} (${o.scheduledArrivalTime}, ${o.diffMinutes}m apart)`).join(', ')}.
                </span>
              </div>
            )}
          </div>

          {/* Customer & Partner Info Grid */}
          <div className="grid md:grid-cols-2 gap-4">
            {/* Customer Info */}
            <div className="rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-4 space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                  <User className="h-3.5 w-3.5 text-indigo-500" /> Customer Information
                </span>
                {liveBooking.servicePin && (
                  <span className="inline-flex items-center gap-1 text-xs font-mono font-bold bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 px-2 py-0.5 rounded border border-amber-200 dark:border-amber-800">
                    <KeyRound className="h-3 w-3" /> PIN: {liveBooking.servicePin}
                  </span>
                )}
              </div>
              <div className="grid sm:grid-cols-2 gap-2.5">
                <div>
                  <span className="text-slate-400 block">Name</span>
                  <span className="font-bold text-slate-900 dark:text-white text-sm">{liveBooking.customerName || '—'}</span>
                </div>
                <div>
                  <span className="text-slate-400 block">Phone &amp; WhatsApp</span>
                  <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                    <a href={`tel:${liveBooking.customerPhone}`} className="font-bold text-indigo-600 dark:text-indigo-400 hover:underline">
                      {liveBooking.customerPhone || '—'}
                    </a>
                    {liveBooking.customerPhone && liveBooking.customerPhone !== '—' && (
                      <a
                        href={`https://wa.me/91${liveBooking.customerPhone.replace(/\D/g, '').slice(-10)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 text-[10px] font-bold border border-emerald-200 dark:border-emerald-800"
                      >
                        <MessageSquare className="h-2.5 w-2.5" /> WhatsApp
                      </a>
                    )}
                  </div>
                </div>
                <div>
                  <span className="text-slate-400 block">Email</span>
                  <span className="font-semibold text-slate-700 dark:text-slate-300 break-all">
                    {liveBooking.customerEmail || '—'}
                  </span>
                </div>
                <div>
                  <span className="text-slate-400 block">City / Pincode</span>
                  <span className="font-semibold text-slate-700 dark:text-slate-300">
                    {liveBooking.customerCity || '—'}{liveBooking.pincode ? ` • ${liveBooking.pincode}` : ''}
                  </span>
                </div>
              </div>
              <div className="pt-1 border-t border-slate-200/70 dark:border-slate-800">
                <span className="text-slate-400 block">Service / Pickup Address</span>
                <p className="font-semibold text-slate-800 dark:text-slate-200 mt-0.5 flex items-start gap-1.5">
                  <MapPin className="h-3.5 w-3.5 text-rose-500 shrink-0 mt-0.5" />
                  <span>{liveBooking.address || '—'}</span>
                </p>
                {mapsUrl && (
                  <a
                    href={mapsUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 mt-1.5 text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline"
                  >
                    <ExternalLink className="h-3 w-3" />
                    Open in Google Maps ({liveBooking.latitude.toFixed(5)}, {liveBooking.longitude.toFixed(5)})
                  </a>
                )}
              </div>
            </div>

            {/* Partner Info */}
            <div className="rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-4 space-y-2.5 text-xs">
              <span className="font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                <UserCheck className="h-3.5 w-3.5 text-emerald-500" /> Assigned Partner
              </span>
              {isPartnerAssigned ? (
                <div className="space-y-1.5">
                  <div className="font-extrabold text-slate-900 dark:text-white text-sm capitalize">
                    {liveBooking.assignedPartnerName || 'Assigned Partner'}
                  </div>
                  {liveBooking.assignedPartnerPhone && (
                    <a
                      href={`tel:${liveBooking.assignedPartnerPhone}`}
                      className="inline-flex items-center gap-1 font-bold text-emerald-600 dark:text-emerald-400 hover:underline"
                    >
                      <Phone className="h-3 w-3" /> {liveBooking.assignedPartnerPhone}
                    </a>
                  )}
                  <div className="font-mono text-[11px] text-slate-500 break-all">
                    partnerId: {liveBooking.partnerId}
                  </div>
                </div>
              ) : (
                <div className="rounded-lg border border-amber-200 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/30 p-3 text-amber-700 dark:text-amber-300 font-bold">
                  Unassigned (partnerId: &quot;UNASSIGNED&quot;)
                </div>
              )}

              {/* Assign / Reassign Control */}
              <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800 space-y-2">
                <label className="block text-[11px] font-bold text-slate-500">Assign / Reassign Partner</label>
                <div className="flex gap-2">
                  <select
                    value={selectedPartnerId}
                    onChange={(e) => {
                      setSelectedPartnerId(e.target.value);
                      setIsPartnerDirty(true);
                    }}
                    className="flex-1 min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200 outline-none focus:border-violet-500"
                  >
                    <option value="UNASSIGNED">Unassigned (&quot;UNASSIGNED&quot;)</option>
                    {activePartners.map((p) => {
                      const pid = p.id || p.partnerId;
                      return (
                        <option key={pid} value={pid}>
                          {p.name || pid} {p.phone ? `(${p.phone})` : ''} — {p.selectedServiceType || p.category || 'General'}
                        </option>
                      );
                    })}
                  </select>
                  <button
                    type="button"
                    onClick={handleAssignPartner}
                    disabled={actionState.active !== null}
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white px-3 py-1.5 text-xs font-bold shrink-0 cursor-pointer"
                  >
                    {actionState.active === 'partner' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                    Save
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Service / Scrap Details & Payment */}
          <div className="grid md:grid-cols-2 gap-4">
            {/* Service / Scrap Details */}
            <div className="rounded-xl border border-slate-100 dark:border-slate-800 p-4 space-y-2.5 text-xs">
              <span className="font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                <Package className="h-3.5 w-3.5 text-violet-500" /> Service / Scrap Details
              </span>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <span className="text-slate-400 block">Vertical</span>
                  <span className="font-bold text-slate-800 dark:text-slate-200">{classifyServiceCategory(liveBooking)}</span>
                </div>
                <div>
                  <span className="text-slate-400 block">Preferred Date / Slot</span>
                  <span className="font-bold text-slate-800 dark:text-slate-200">
                    {liveBooking.date || '—'} {liveBooking.time ? `• ${liveBooking.time}` : ''}
                  </span>
                </div>
                {liveBooking.estimatedWeightLabel && (
                  <div>
                    <span className="text-slate-400 block">Estimated Weight</span>
                    <span className="font-bold text-emerald-700 dark:text-emerald-400">{liveBooking.estimatedWeightLabel}</span>
                  </div>
                )}
                {liveBooking.servicePin && (
                  <div>
                    <span className="text-slate-400 block">Verification PIN</span>
                    <span className="font-mono font-bold text-amber-700 dark:text-amber-300">{liveBooking.servicePin}</span>
                  </div>
                )}
              </div>

              {(liveBooking.selectedMaterials?.length > 0 || liveBooking.addons?.length > 0) && (
                <div>
                  <span className="text-slate-400 block mb-1">
                    {isScrap ? 'Selected Materials' : 'Add-ons / Materials'}
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {[...(liveBooking.selectedMaterials || []), ...(liveBooking.addons || [])].map((m, idx) => (
                      <span
                        key={`${m}-${idx}`}
                        className="inline-flex items-center px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 text-[11px] font-semibold"
                      >
                        {m}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {liveBooking.instructions && (
                <div className="pt-1 border-t border-slate-100 dark:border-slate-800">
                  <span className="text-slate-400 block">Instructions</span>
                  <p className="text-slate-700 dark:text-slate-300 font-medium mt-0.5">{liveBooking.instructions}</p>
                </div>
              )}

              {liveBooking.greenClubDonation && (
                <div className="rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 p-2.5 flex items-start gap-2 text-emerald-800 dark:text-emerald-300">
                  <Heart className="h-4 w-4 shrink-0 mt-0.5 text-emerald-600" />
                  <div>
                    <span className="font-bold block">Green Club Donation</span>
                    <span>
                      {typeof liveBooking.greenClubDonation === 'boolean'
                        ? 'Customer opted in for voluntary doorstep donation.'
                        : typeof liveBooking.greenClubDonation === 'object'
                        ? JSON.stringify(liveBooking.greenClubDonation)
                        : String(liveBooking.greenClubDonation)}
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* Payment Breakdown */}
            <div className="rounded-xl border border-emerald-100 dark:border-emerald-900/40 bg-emerald-50/40 dark:bg-emerald-950/20 p-4 space-y-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                  <Receipt className="h-3.5 w-3.5" /> Payment &amp; Pricing
                </span>
                {paymentId && (
                  <button
                    type="button"
                    onClick={() => handleVerifyRazorpay(paymentId)}
                    disabled={rzpVerifyState.loading}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white px-2.5 py-1 text-[11px] font-bold cursor-pointer"
                  >
                    {rzpVerifyState.loading ? <Loader2 className="h-3 w-3 animate-spin" /> : <ShieldCheck className="h-3 w-3" />}
                    Verify Razorpay
                  </button>
                )}
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                <div>
                  <span className="text-slate-500 block">{isScrap ? 'Predicted / Amount' : 'Amount'}</span>
                  <span className="text-lg font-black text-emerald-700 dark:text-emerald-300">
                    {formatInr(liveBooking.amount, { decimals: 2 })}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Method</span>
                  <span className="font-bold text-slate-800 dark:text-slate-200">{liveBooking.paymentMethod || '—'}</span>
                </div>
                <div>
                  <span className="text-slate-500 block">Payment Status</span>
                  <span className={`inline-flex px-2 py-0.5 rounded font-bold uppercase text-[10px] border mt-0.5 ${
                    liveBooking.isPaid
                      ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                      : 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                  }`}>
                    {liveBooking.paymentStatus || (liveBooking.isPaid ? 'paid' : 'pending')}
                  </span>
                </div>
              </div>
              {liveBooking.couponCode && (
                <div className="text-[11px] font-bold text-violet-700 dark:text-violet-400">
                  Coupon Applied: {liveBooking.couponCode}
                </div>
              )}
              {(paymentId || liveBooking.razorpayOrderId) && (
                <div className="text-[11px] font-mono text-slate-500 space-y-0.5 pt-1 border-t border-emerald-200/60 dark:border-emerald-900/50">
                  {paymentId && <div>Payment ID: {paymentId}</div>}
                  {liveBooking.razorpayOrderId && <div>Order ID: {liveBooking.razorpayOrderId}</div>}
                </div>
              )}
              {rzpVerifyState.error && (
                <div className="rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 px-3 py-2 text-rose-700 dark:text-rose-300">
                  Razorpay check error: {rzpVerifyState.error}
                </div>
              )}
              {rzpVerifyState.result && (
                <div className="rounded-lg bg-white/80 dark:bg-slate-900/80 border border-emerald-200 dark:border-emerald-800 p-2.5 text-[11px] space-y-1">
                  <div className="font-bold text-emerald-700 dark:text-emerald-300">
                    Razorpay Live: {String(rzpVerifyState.result.status || '').toUpperCase()} • Net {formatInr(rzpVerifyState.result.netAmount, { decimals: 2 })}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Completed Scrap Pickup Verification Table */}
          {hasScrapPayoutDetails && (
            <div className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-white dark:bg-slate-950/40 p-4 space-y-3 text-xs">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <span className="font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                  <Recycle className="h-3.5 w-3.5" /> Scrap Weighing &amp; Payout Verification
                </span>
                <div className="flex items-center gap-3">
                  <span>
                    Actual Weight:{' '}
                    <strong className="text-slate-900 dark:text-white">
                      {liveBooking.totalWeightKg ?? liveBooking.actualWeight ?? '—'} kg
                    </strong>
                  </span>
                  <span>
                    Gross Amount:{' '}
                    <strong className="text-emerald-700 dark:text-emerald-400">
                      {liveBooking.grossAmount !== null ? formatInr(liveBooking.grossAmount, { decimals: 2 }) : '—'}
                    </strong>
                  </span>
                </div>
              </div>

              {liveBooking.items?.length > 0 ? (
                <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-50 dark:bg-slate-900 text-[10px] uppercase tracking-wider text-slate-500 border-b border-slate-200 dark:border-slate-800">
                        <th className="px-3 py-2">Category</th>
                        <th className="px-3 py-2 text-right">Weight (kg)</th>
                        <th className="px-3 py-2 text-right">Rate / kg</th>
                        <th className="px-3 py-2 text-right">Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {liveBooking.items.map((item, idx) => (
                        <tr key={`${item.category}-${idx}`}>
                          <td className="px-3 py-2 font-semibold text-slate-800 dark:text-slate-200">{item.category}</td>
                          <td className="px-3 py-2 text-right font-mono">{item.weightKg}</td>
                          <td className="px-3 py-2 text-right font-mono">{formatInr(item.ratePerKg, { decimals: 2 })}</td>
                          <td className="px-3 py-2 text-right font-bold text-emerald-700 dark:text-emerald-400">
                            {formatInr(item.totalAmount, { decimals: 2 })}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="text-slate-500">No itemized scrap weighing rows recorded yet.</p>
              )}
            </div>
          )}

          {/* Admin Actions: Schedule/Reschedule + Status Update */}
          <div className="grid md:grid-cols-2 gap-4">
            {/* Schedule / Reschedule Exact Arrival Time */}
            <form
              onSubmit={handleScheduleArrival}
              className="rounded-xl border border-indigo-200 dark:border-indigo-900/50 bg-indigo-50/30 dark:bg-indigo-950/15 p-4 space-y-3 text-xs"
            >
              <span className="font-bold uppercase tracking-wider text-indigo-700 dark:text-indigo-400 flex items-center gap-1.5">
                <CalendarClock className="h-3.5 w-3.5" />
                {arrivalCount > 0 ? 'Reschedule Exact Arrival Time' : 'Schedule Exact Arrival Time'}
              </span>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] font-bold text-slate-500 mb-1">Arrival Date (IST)</label>
                  <input
                    type="date"
                    min={getIstDateInputValue()}
                    value={arrivalDate}
                    onChange={(e) => {
                      setArrivalDate(e.target.value);
                      setIsScheduleDirty(true);
                    }}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200 outline-none focus:border-indigo-500"
                    required
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-slate-500 mb-1">Arrival Time (IST)</label>
                  <input
                    type="time"
                    value={arrivalTime}
                    onChange={(e) => {
                      setArrivalTime(e.target.value);
                      setIsScheduleDirty(true);
                    }}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200 outline-none focus:border-indigo-500"
                    required
                  />
                </div>
              </div>
              {schedulePreviewLabel && (
                <div className="rounded-lg bg-white dark:bg-slate-900 border border-indigo-200/80 dark:border-indigo-800 px-2.5 py-1.5 text-[11px] flex items-center justify-between gap-2">
                  <span className="text-slate-500">Order {liveBooking.bookingId} preview:</span>
                  <strong className="text-indigo-700 dark:text-indigo-300">{schedulePreviewLabel} IST</strong>
                </div>
              )}
              {candidateOverlaps.length > 0 && (
                <div className="rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700 px-2.5 py-2 text-[11px] text-amber-800 dark:text-amber-200 font-semibold flex items-start gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                  <span>
                    Partner overlap within 60m: {candidateOverlaps.map((o) => `${o.bookingId} (${o.scheduledArrivalTime}, ${o.diffMinutes}m apart)`).join(', ')}.
                  </span>
                </div>
              )}
              {otherPartnerActiveBookings.length > 0 && (
                <div className="rounded-lg bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 px-2.5 py-2 space-y-1 text-[10px]">
                  <span className="font-bold uppercase tracking-wider text-slate-400 block">
                    Partner&apos;s other scheduled bookings ({otherPartnerActiveBookings.length})
                  </span>
                  <div className="max-h-20 overflow-y-auto space-y-0.5">
                    {otherPartnerActiveBookings.slice(0, 5).map((ob) => (
                      <div key={ob.bookingId} className="flex items-center justify-between gap-2 text-slate-600 dark:text-slate-300">
                        <span className="font-mono font-bold">{ob.bookingId}</span>
                        <span className="font-semibold text-indigo-600 dark:text-indigo-400">
                          {ob.scheduledArrivalTime || formatScheduledArrivalLabel(ob.scheduledArrivalAt)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              <p className="text-[10px] text-slate-500">
                Updates <strong>only {liveBooking.bookingId}</strong> in DynamoDB (<code>scheduledArrivalTime</code>, <code>scheduledArrivalAt</code>, <code>arrivalUpdateCount</code>) so Customer &amp; Partner Apps sync immediately.
              </p>
              <button
                type="submit"
                disabled={actionState.active !== null}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white px-3 py-2 text-xs font-bold cursor-pointer"
              >
                {actionState.active === 'schedule' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CalendarClock className="h-3.5 w-3.5" />}
                {arrivalCount > 0 ? 'Update & Reschedule Arrival' : 'Confirm Arrival Time'}
              </button>
            </form>

            {/* Update Booking Status */}
            <form
              onSubmit={handleStatusUpdate}
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-4 space-y-3 text-xs"
            >
              <span className="font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                <CheckCircle className="h-3.5 w-3.5 text-violet-500" /> Update Booking Status
              </span>
              <div>
                <label className="block text-[10px] font-bold text-slate-500 mb-1">Lifecycle Status</label>
                <select
                  value={nextStatus}
                  onChange={(e) => {
                    setNextStatus(e.target.value);
                    setIsStatusDirty(true);
                  }}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200 outline-none focus:border-violet-500"
                >
                  {ADMIN_STATUS_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
              {nextStatus === 'rejected' && (
                <div>
                  <label className="block text-[10px] font-bold text-orange-600 mb-1">
                    Rejection Reason (Required) *
                  </label>
                  <input
                    type="text"
                    value={rejectionReason}
                    onChange={(e) => {
                      setRejectionReason(e.target.value);
                      setIsStatusDirty(true);
                    }}
                    placeholder="e.g., Partner unavailable in area"
                    className="w-full rounded-lg border border-orange-300 dark:border-orange-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs outline-none focus:border-orange-500"
                    required
                  />
                </div>
              )}
              {nextStatus === 'cancelled' && (
                <div>
                  <label className="block text-[10px] font-bold text-rose-600 mb-1">
                    Cancellation Reason (Optional)
                  </label>
                  <input
                    type="text"
                    value={cancellationReason}
                    onChange={(e) => {
                      setCancellationReason(e.target.value);
                      setIsStatusDirty(true);
                    }}
                    placeholder="e.g., Requested by customer over call"
                    className="w-full rounded-lg border border-rose-200 dark:border-rose-800 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs outline-none focus:border-rose-500"
                  />
                </div>
              )}
              <button
                type="submit"
                disabled={actionState.active !== null}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-violet-600 hover:bg-violet-700 disabled:opacity-50 text-white px-3 py-2 text-xs font-bold cursor-pointer"
              >
                {actionState.active === 'status' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                Update Status via AWS
              </button>
            </form>
          </div>

          {/* Notification Channels Visibility & Resend Confirmation */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-4 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                <Bell className="h-3.5 w-3.5 text-indigo-500" /> Booking Notifications (Email, WhatsApp, SMS &amp; Push)
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleSendAdminEmail}
                  disabled={adminEmailState.loading}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white px-3 py-1.5 text-[11px] font-bold cursor-pointer"
                >
                  {adminEmailState.loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Mail className="h-3.5 w-3.5" />}
                  {liveBooking.adminEmailSentAt ? 'Resend Admin Mail' : 'Send to Admin Mail'}
                </button>
                <button
                  type="button"
                  onClick={handleResendConfirmation}
                  disabled={notifState.loading}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-slate-700 hover:bg-slate-800 dark:hover:bg-slate-600 disabled:opacity-50 text-white px-3 py-1.5 text-[11px] font-bold cursor-pointer"
                >
                  {notifState.loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                  Resend Customer Confirmation
                </button>
              </div>
            </div>

            <div className="grid sm:grid-cols-3 gap-3">
              <div>
                <span className="text-slate-400 block mb-1">Channels</span>
                <div className="flex flex-wrap gap-1">
                  {(liveBooking.notificationChannels?.length > 0
                    ? liveBooking.notificationChannels
                    : ['email', 'whatsapp', 'sms']
                  ).map((ch) => (
                    <span
                      key={ch}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-bold uppercase text-[10px] text-slate-700 dark:text-slate-300"
                    >
                      {ch === 'email' && <Mail className="h-2.5 w-2.5 text-blue-500" />}
                      {ch === 'whatsapp' && <MessageSquare className="h-2.5 w-2.5 text-emerald-500" />}
                      {ch === 'sms' && <Smartphone className="h-2.5 w-2.5 text-violet-500" />}
                      {ch}
                    </span>
                  ))}
                </div>
              </div>
              <div>
                <span className="text-slate-400 block mb-1">Destinations</span>
                <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300 truncate">
                  {liveBooking.customerEmail || 'No email'}
                </div>
                <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                  {liveBooking.customerPhone || 'No phone'}
                </div>
              </div>
              <div>
                <span className="text-slate-400 block mb-1">Push Token (FCM)</span>
                <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold border ${
                  liveBooking.customerFcmToken
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-500 border-slate-200 dark:border-slate-700'
                }`}>
                  {liveBooking.customerFcmToken ? 'Push ready' : 'Not registered'}
                </span>
              </div>
            </div>

            {deliveryStatusEntries && deliveryStatusEntries.length > 0 && (
              <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-200/70 dark:border-slate-800">
                {deliveryStatusEntries.map(([ch, st]) => (
                  <span key={ch} className="text-[10px] font-semibold px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700">
                    {ch}: <strong>{typeof st === 'object' ? (st?.status || JSON.stringify(st)) : String(st)}</strong>
                  </span>
                ))}
              </div>
            )}

            {/* Admin Email Delivery Status */}
            <div className="rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center gap-2 flex-wrap">
                <Mail className="h-3.5 w-3.5 text-indigo-500 shrink-0" />
                <span className="font-bold text-slate-700 dark:text-slate-200">Admin Alert Mail:</span>
                {liveBooking.adminEmailSentAt ? (
                  <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                    Sent to {(Array.isArray(liveBooking.adminEmailSentTo) ? liveBooking.adminEmailSentTo.join(', ') : (liveBooking.adminEmailSentTo || 'jeevith@blinklean.com, sunil@blinklean.com'))}
                    {' '}({formatIstDateTime(liveBooking.adminEmailSentAt, { includeSeconds: false })?.time || ''})
                  </span>
                ) : liveBooking.adminEmailStatus === 'failed' ? (
                  <span className="text-rose-600 dark:text-rose-400 font-semibold">
                    Failed: {liveBooking.adminEmailError || 'SES error'}
                  </span>
                ) : (
                  <span className="text-slate-500">
                    Pending / not sent yet (targets: jeevith@blinklean.com, sunil@blinklean.com)
                  </span>
                )}
              </div>
            </div>

            {adminEmailState.result && (
              <div className="rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 px-3 py-2 text-emerald-700 dark:text-emerald-300 font-semibold">
                {adminEmailState.result}
              </div>
            )}
            {adminEmailState.error && (
              <div className="rounded-lg bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 px-3 py-2 text-rose-700 dark:text-rose-300 font-semibold">
                {adminEmailState.error}
              </div>
            )}
            {notifState.result && (
              <div className="rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 px-3 py-2 text-emerald-700 dark:text-emerald-300 font-semibold">
                {notifState.result}
              </div>
            )}
            {notifState.error && (
              <div className="rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 px-3 py-2 text-amber-800 dark:text-amber-300 font-semibold">
                {notifState.error}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default BookingDetailsModal;
