import axiosInstance from '../api/axiosInstance';
import {
  normalizeBookingStatus,
  normalizePartnerId,
  isScrapBooking,
  isActiveBookingStatus,
  parseBookingTimestamp,
  invalidateFrontendCache,
} from './dataHelpers';

export const BOOKING_API_BASE_URL =
  import.meta?.env?.VITE_BOOKING_API_GATEWAY_URL ||
  'https://c6y79zv4ng.execute-api.ap-south-1.amazonaws.com/v1';

export const STATUS_LIFECYCLE = [
  { value: 'pending', label: 'New / Unassigned', shortLabel: 'Pending', description: 'Awaiting partner claim or admin assignment' },
  { value: 'accepted', label: 'Accepted — Awaiting Schedule', shortLabel: 'Accepted', description: 'Partner accepted the job' },
  { value: 'scheduled', label: 'Pickup / Arrival Time Confirmed', shortLabel: 'Scheduled', description: 'Exact arrival time confirmed (scrap moves pending → scheduled)' },
  { value: 'enRoute', label: 'On the Way', shortLabel: 'On the Way', description: 'Partner is travelling to customer' },
  { value: 'reached', label: 'Arrived at Location', shortLabel: 'Arrived', description: 'Partner reached pickup/service location' },
  { value: 'arrived', label: 'Arrived at Location', shortLabel: 'Arrived', description: 'Partner arrived on site' },
  { value: 'assessmentCompleted', label: 'In Progress / Weighing', shortLabel: 'Assessment Done', description: 'Assessment completed / weighing' },
  { value: 'inProgress', label: 'In Progress / Weighing', shortLabel: 'In Progress', description: 'Service or weighing currently underway' },
  { value: 'completed', label: 'Completed', shortLabel: 'Completed', description: 'Job finished' },
  { value: 'rejected', label: 'Rejected', shortLabel: 'Rejected', description: 'Partner rejected (reason required)' },
  { value: 'cancelled', label: 'Cancelled', shortLabel: 'Cancelled', description: 'Booking cancelled' },
];

export const ADMIN_STATUS_OPTIONS = [
  { value: 'pending', label: 'pending — New / Unassigned' },
  { value: 'accepted', label: 'accepted — Accepted (awaiting schedule)' },
  { value: 'scheduled', label: 'scheduled — Arrival Time Confirmed' },
  { value: 'enRoute', label: 'enRoute — On the Way' },
  { value: 'reached', label: 'reached — Arrived at Location' },
  { value: 'inProgress', label: 'inProgress — In Progress / Weighing' },
  { value: 'completed', label: 'completed — Completed' },
  { value: 'rejected', label: 'rejected — Rejected (reason required)' },
  { value: 'cancelled', label: 'cancelled — Cancelled' },
];

export const STATUS_FILTER_OPTIONS = [
  { value: 'all', label: 'All Statuses' },
  { value: 'pending', label: 'New / Pending' },
  { value: 'accepted', label: 'Accepted' },
  { value: 'scheduled', label: 'Scheduled' },
  { value: 'enRoute', label: 'On the Way' },
  { value: 'reached_arrived', label: 'Arrived / Reached' },
  { value: 'in_progress_group', label: 'In Progress / Weighing' },
  { value: 'completed', label: 'Completed' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'cancelled', label: 'Cancelled' },
];

export function matchesStatusFilter(status, filterValue) {
  if (!filterValue || filterValue === 'all') return true;
  const s = normalizeBookingStatus(status);
  if (filterValue === 'reached_arrived') return s === 'reached' || s === 'arrived';
  if (filterValue === 'in_progress_group') return s === 'inProgress' || s === 'assessmentCompleted';
  return s === filterValue;
}

export function getStatusMeta(rawStatus) {
  const s = normalizeBookingStatus(rawStatus);
  switch (s) {
    case 'pending':
      return {
        canonical: 'pending',
        label: 'New / Unassigned',
        badgeClass: 'bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-400 border-amber-200 dark:border-amber-800/70',
      };
    case 'accepted':
      return {
        canonical: 'accepted',
        label: 'Accepted',
        badgeClass: 'bg-sky-50 dark:bg-sky-950/30 text-sky-700 dark:text-sky-400 border-sky-200 dark:border-sky-800/70',
      };
    case 'scheduled':
      return {
        canonical: 'scheduled',
        label: 'Scheduled',
        badgeClass: 'bg-indigo-50 dark:bg-indigo-950/30 text-indigo-700 dark:text-indigo-400 border-indigo-200 dark:border-indigo-800/70',
      };
    case 'enRoute':
      return {
        canonical: 'enRoute',
        label: 'On the Way',
        badgeClass: 'bg-blue-50 dark:bg-blue-950/30 text-blue-700 dark:text-blue-400 border-blue-200 dark:border-blue-800/70',
      };
    case 'reached':
    case 'arrived':
      return {
        canonical: s,
        label: 'Arrived',
        badgeClass: 'bg-cyan-50 dark:bg-cyan-950/30 text-cyan-700 dark:text-cyan-400 border-cyan-200 dark:border-cyan-800/70',
      };
    case 'assessmentCompleted':
      return {
        canonical: 'assessmentCompleted',
        label: 'Assessment Done',
        badgeClass: 'bg-purple-50 dark:bg-purple-950/30 text-purple-700 dark:text-purple-400 border-purple-200 dark:border-purple-800/70',
      };
    case 'inProgress':
      return {
        canonical: 'inProgress',
        label: 'In Progress / Weighing',
        badgeClass: 'bg-violet-50 dark:bg-violet-950/30 text-violet-700 dark:text-violet-400 border-violet-200 dark:border-violet-800/70',
      };
    case 'completed':
      return {
        canonical: 'completed',
        label: 'Completed',
        badgeClass: 'bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800/70',
      };
    case 'rejected':
      return {
        canonical: 'rejected',
        label: 'Rejected',
        badgeClass: 'bg-orange-50 dark:bg-orange-950/30 text-orange-700 dark:text-orange-400 border-orange-200 dark:border-orange-800/70',
      };
    case 'cancelled':
      return {
        canonical: 'cancelled',
        label: 'Cancelled',
        badgeClass: 'bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-400 border-rose-200 dark:border-rose-800/70',
      };
    case 'confirmed':
    case 'assigned':
    case 'open':
      return {
        canonical: s,
        label: s.charAt(0).toUpperCase() + s.slice(1),
        badgeClass: 'bg-teal-50 dark:bg-teal-950/30 text-teal-700 dark:text-teal-400 border-teal-200 dark:border-teal-800/70',
      };
    default:
      return {
        canonical: s,
        label: rawStatus || 'Unknown',
        badgeClass: 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-700',
      };
  }
}

/**
 * Formats a Date / timestamp as readable IST arrival label, e.g. "22 Dec, 11:25 AM".
 * Explicitly pinned to Asia/Kolkata so non-IST browsers never shift scheduled times.
 */
export function formatScheduledArrivalLabel(dateOrRaw) {
  const ts = dateOrRaw instanceof Date ? dateOrRaw.getTime() : parseBookingTimestamp(dateOrRaw);
  if (!ts || Number.isNaN(ts)) return '';
  const d = new Date(ts);
  const day = d.toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
  });
  const time = d
    .toLocaleTimeString('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    })
    .toUpperCase();
  return `${day}, ${time}`;
}

/**
 * Returns YYYY-MM-DD in Asia/Kolkata (IST) for <input type="date">.
 */
export function getIstDateInputValue(dateOrRaw = Date.now()) {
  const ts = dateOrRaw instanceof Date ? dateOrRaw.getTime() : parseBookingTimestamp(dateOrRaw);
  if (!ts || Number.isNaN(ts)) return '';
  return new Date(ts).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

/**
 * Returns HH:mm (24h) in Asia/Kolkata (IST) for <input type="time">.
 */
export function getIstTimeInputValue(dateOrRaw = Date.now()) {
  const ts = dateOrRaw instanceof Date ? dateOrRaw.getTime() : parseBookingTimestamp(dateOrRaw);
  if (!ts || Number.isNaN(ts)) return '';
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(ts));
  const hour = parts.find((p) => p.type === 'hour')?.value || '00';
  const minute = parts.find((p) => p.type === 'minute')?.value || '00';
  return `${hour === '24' ? '00' : hour}:${minute}`;
}

/**
 * Returns default future IST { date, time } rounded up to the next 5-minute mark
 * (safe across hour and midnight rollovers).
 */
export function getDefaultFutureIstDateTime(offsetMinutes = 60) {
  const stepMs = 5 * 60 * 1000;
  const targetMs = Math.ceil((Date.now() + offsetMinutes * 60 * 1000) / stepMs) * stepMs;
  return {
    date: getIstDateInputValue(targetMs),
    time: getIstTimeInputValue(targetMs),
  };
}

/**
 * Converts YYYY-MM-DD and HH:mm entered in IST (Asia/Kolkata) into a Date object.
 */
export function parseIstDateTimeInputs(dateStr, timeStr) {
  if (!dateStr || !timeStr) return null;
  const d = new Date(`${String(dateStr).trim()}T${String(timeStr).trim()}:00+05:30`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Extracts { date, time } inputs in IST from a booking's scheduledArrivalAt timestamp.
 */
export function extractIstDateTimeInputs(rawIso) {
  const ts = parseBookingTimestamp(rawIso);
  if (!ts) return getDefaultFutureIstDateTime(60);
  return {
    date: getIstDateInputValue(ts),
    time: getIstTimeInputValue(ts),
  };
}

/**
 * Finds other active bookings assigned to the same partner whose confirmed arrival time
 * falls within +/- windowMinutes of candidateIsoOrMs (excludes targetBookingId).
 */
export function findPartnerArrivalOverlaps(allBookings = [], targetBooking, candidateIsoOrMs, windowMinutes = 60) {
  const targetId = targetBooking?.bookingId || '';
  const safePartnerId = normalizePartnerId(targetBooking?.partnerId);
  const candidateMs = typeof candidateIsoOrMs === 'number'
    ? candidateIsoOrMs
    : parseBookingTimestamp(candidateIsoOrMs);

  if (safePartnerId === 'UNASSIGNED' || !candidateMs) return [];
  const windowMs = windowMinutes * 60 * 1000;

  return (allBookings || [])
    .filter((other) => {
      if (!other?.bookingId || other.bookingId === targetId) return false;
      if (normalizePartnerId(other.partnerId) !== safePartnerId) return false;
      if (!isActiveBookingStatus(other.status)) return false;
      const otherMs = parseBookingTimestamp(other.scheduledArrivalAt);
      if (!otherMs) return false;
      return Math.abs(otherMs - candidateMs) < windowMs;
    })
    .map((other) => ({
      bookingId: other.bookingId,
      customerName: other.customerName || 'Customer',
      serviceName: other.serviceName || '',
      scheduledArrivalTime: other.scheduledArrivalTime || formatScheduledArrivalLabel(other.scheduledArrivalAt),
      scheduledArrivalAt: other.scheduledArrivalAt,
      status: other.status,
      diffMinutes: Math.round(Math.abs(parseBookingTimestamp(other.scheduledArrivalAt) - candidateMs) / 60000),
    }))
    .sort((a, b) => a.diffMinutes - b.diffMinutes);
}

/**
 * Build a Map<bookingId, overlap[]> across all bookings for same-partner arrival overlap detection.
 */
export function buildPartnerOverlapMap(allBookings = [], windowMinutes = 60) {
  const map = new Map();
  for (const b of allBookings || []) {
    if (!b?.bookingId || !b.scheduledArrivalAt) continue;
    if (normalizePartnerId(b.partnerId) === 'UNASSIGNED') continue;
    if (!isActiveBookingStatus(b.status)) continue;
    const overlaps = findPartnerArrivalOverlaps(allBookings, b, b.scheduledArrivalAt, windowMinutes);
    if (overlaps.length > 0) {
      map.set(b.bookingId, overlaps);
    }
  }
  return map;
}

/**
 * Relative label for upcoming or past scheduled arrival timestamps.
 */
export function formatArrivalRelativeLabel(raw) {
  const ts = parseBookingTimestamp(raw);
  if (!ts) return '';
  const diffMin = Math.round((ts - Date.now()) / 60000);
  if (Math.abs(diffMin) < 1) return 'Right now';
  if (diffMin > 0) {
    if (diffMin < 60) return `In ${diffMin}m`;
    const hrs = Math.floor(diffMin / 60);
    const mins = diffMin % 60;
    if (hrs < 24) return mins > 0 ? `In ${hrs}h ${mins}m` : `In ${hrs}h`;
    const days = Math.floor(hrs / 24);
    const remHrs = hrs % 24;
    return remHrs > 0 ? `In ${days}d ${remHrs}h` : `In ${days}d`;
  }
  const pastMin = Math.abs(diffMin);
  if (pastMin < 60) return `${pastMin}m ago`;
  const pastHrs = Math.floor(pastMin / 60);
  if (pastHrs < 24) return `${pastHrs}h ago`;
  return `${Math.floor(pastHrs / 24)}d ago`;
}

/**
 * Visual timeline progress steps. When status === "scheduled", both Accepted and
 * Pickup / Arrival Time Confirmed are marked done (atomic scrap workflow).
 */
export function getBookingTimelineSteps(status) {
  const s = normalizeBookingStatus(status);
  const rankMap = {
    pending: 0,
    accepted: 1,
    confirmed: 1,
    assigned: 1,
    open: 0,
    scheduled: 2,
    enRoute: 3,
    reached: 4,
    arrived: 4,
    assessmentCompleted: 5,
    inProgress: 5,
    completed: 6,
    rejected: -1,
    cancelled: -2,
  };
  const rank = rankMap[s] ?? 0;
  return [
    { key: 'pending', label: 'Booked', done: true, current: rank === 0 },
    { key: 'accepted', label: 'Accepted', done: rank >= 1, current: rank === 1 },
    { key: 'scheduled', label: 'Arrival Confirmed', done: rank >= 2, current: rank === 2 },
    { key: 'enRoute', label: 'On the Way', done: rank >= 3, current: rank === 3 },
    { key: 'arrived', label: 'Arrived', done: rank >= 4, current: rank === 4 },
    { key: 'inProgress', label: 'In Progress', done: rank >= 5, current: rank === 5 },
    { key: 'completed', label: 'Completed', done: rank >= 6, current: rank === 6 },
  ];
}

/**
 * Build exact JSON payload for POST /v1/notifications/booking-confirmation.
 */
export function buildBookingConfirmationPayload(booking) {
  const bookingId = booking?.bookingId || '';
  const addons = [
    ...(Array.isArray(booking?.selectedMaterials) ? booking.selectedMaterials : []),
    ...(Array.isArray(booking?.addons) ? booking.addons : []),
  ].filter(Boolean);

  return {
    bookingId,
    orderId: bookingId,
    serviceId: booking?.serviceId || (isScrapBooking(booking) ? 'scrap' : ''),
    serviceName: booking?.serviceName || '',
    subService: booking?.subService || '',
    isRecycle: isScrapBooking(booking),
    customerName: booking?.customerName || '',
    customerEmail: booking?.customerEmail || '',
    customerPhone: booking?.customerPhone && booking.customerPhone !== '—' ? booking.customerPhone : '',
    date: booking?.date || '',
    time: booking?.scheduledArrivalTime || booking?.time || '',
    address: booking?.address && booking.address !== '—' ? booking.address : '',
    amount: Number(booking?.amount ?? booking?.predictedPrice ?? 0) || 0,
    servicePin: booking?.servicePin || '',
    addons,
    instructions: booking?.instructions || '',
    estimatedWeight: String(booking?.estimatedWeightLabel || booking?.estimatedWeight || ''),
    channels: ['email', 'whatsapp', 'sms'],
    requestedAt: new Date().toISOString(),
  };
}

/**
 * Update booking status / partner / schedule via the Admin Panel's existing AWS API client.
 * Always includes updatedBy: "admin", updatedAt: ISO-8601, and never sends partnerId: null.
 */
export async function updateBookingStatusApi(bookingId, payload = {}) {
  const safePayload = {
    ...payload,
    updatedBy: 'admin',
    updatedAt: payload.updatedAt || new Date().toISOString(),
  };

  if (Object.prototype.hasOwnProperty.call(safePayload, 'partnerId')) {
    safePayload.partnerId = normalizePartnerId(safePayload.partnerId);
  }

  // Use PUT because the production AWS API Gateway CORS preflight currently allows GET,POST,PUT,DELETE,OPTIONS
  // (the Express backend binds both PUT and PATCH /bookings/:bookingId/status to the same handler).
  const res = await axiosInstance.put(
    `/api/v1/data/bookings/${encodeURIComponent(bookingId)}/status`,
    safePayload
  );
  invalidateFrontendCache('/api/v1/data/bookings');
  return res.data;
}

/**
 * Resend booking confirmation notifications via AWS Lambda.
 * Tries the Admin backend proxy first; if not yet deployed (404/405), calls the
 * booking confirmation endpoint directly and reports non-200/missing-route clearly.
 */
export async function resendBookingConfirmationApi(booking) {
  const payload = buildBookingConfirmationPayload(booking);

  try {
    const proxyRes = await axiosInstance.post('/api/v1/data/notifications/booking-confirmation', payload);
    return proxyRes.data;
  } catch (proxyErr) {
    const proxyStatus = proxyErr.response?.status;
    if (proxyStatus && proxyStatus !== 404 && proxyStatus !== 405) {
      const msg =
        proxyErr.response?.data?.error ||
        proxyErr.response?.data?.message ||
        `Notification API returned HTTP ${proxyStatus}`;
      const error = new Error(msg);
      error.status = proxyStatus;
      throw error;
    }

    // Fallback to direct AWS booking API gateway if admin proxy route isn't deployed yet
    const directUrl = `${BOOKING_API_BASE_URL.replace(/\/+$/, '')}/notifications/booking-confirmation`;
    const res = await fetch(directUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* plain text response */ }

    if (!res.ok) {
      const msg =
        res.status === 404
          ? 'The /v1/notifications/booking-confirmation AWS Lambda route is not deployed yet.'
          : json?.message || json?.error || `Notification endpoint returned HTTP ${res.status}.`;
      const error = new Error(msg);
      error.status = res.status;
      throw error;
    }

    return json || { success: true, message: 'Confirmation sent.' };
  }
}

/**
 * Manually send/resend a booking summary email to the configured admin Gmail/Workspace addresses
 * (default: jeevith@blinklean.com, sunil@blinklean.com) via AWS SES.
 */
export async function sendBookingToAdminEmailApi(bookingId) {
  const res = await axiosInstance.post(
    `/api/v1/data/bookings/${encodeURIComponent(bookingId)}/send-admin-email`
  );
  invalidateFrontendCache('/api/v1/data/bookings');
  return res.data;
}

/**
 * Detect deduplicated booking alerts for polling without spamming duplicates.
 * Schedule alerts key on the arrival timestamp/label + arrivalUpdateCount so
 * unrelated GPS pings bumping updatedAt never re-trigger arrival alerts.
 */
export function buildAlertKey(booking, type) {
  const id = booking?.bookingId || '';
  const count = Number(booking?.arrivalUpdateCount || 0);
  if (type === 'scheduled' || type === 'rescheduled') {
    const arrivalStamp = booking?.scheduledArrivalAt || booking?.scheduledArrivalTime || booking?.arrivalUpdatedAt || '';
    return `${id}:${type}:${arrivalStamp}:${count}`;
  }
  const updatedAt = booking?.updatedAt || booking?.createdAt || '';
  return `${id}:${type}:${updatedAt}:${count}`;
}

export function extractBookingAlertEvents(bookings = []) {
  const events = [];
  for (const b of bookings) {
    if (!b?.bookingId) continue;
    const status = normalizeBookingStatus(b.status);
    const kind = isScrapBooking(b) ? 'Scrap & Recycling' : 'Service';
    const arrivalCount = Number(b.arrivalUpdateCount || 0);
    const hasConfirmedArrival = Boolean(b.scheduledArrivalTime || b.scheduledArrivalAt);
    const timestamp = b.updatedAt || b.createdAt || new Date().toISOString();

    if (status === 'pending') {
      events.push({
        key: buildAlertKey(b, 'new_pending'),
        bookingId: b.bookingId,
        type: 'new_pending',
        severity: 'info',
        title: `New Pending ${kind} Booking`,
        message: `${b.customerName || 'Customer'} • ${b.serviceName || kind} (${b.bookingId})`,
        timestamp,
        booking: b,
      });
    } else if (status === 'rejected') {
      const reason = b.rejectionReason || b.statusReason || 'No reason provided';
      events.push({
        key: buildAlertKey(b, 'rejected'),
        bookingId: b.bookingId,
        type: 'rejected',
        severity: 'warning',
        title: `Partner Rejected Booking`,
        message: `${b.bookingId}: ${reason}`,
        timestamp,
        booking: b,
      });
    } else if (status === 'cancelled') {
      const reason = b.cancellationReason || b.statusReason || 'Cancelled by customer';
      events.push({
        key: buildAlertKey(b, 'cancelled'),
        bookingId: b.bookingId,
        type: 'cancelled',
        severity: 'error',
        title: `Customer Cancelled Booking`,
        message: `${b.bookingId}: ${reason}`,
        timestamp,
        booking: b,
      });
    }

    if (arrivalCount > 1 && hasConfirmedArrival) {
      events.push({
        key: buildAlertKey(b, 'rescheduled'),
        bookingId: b.bookingId,
        type: 'rescheduled',
        severity: 'warning',
        title: `Arrival Time Rescheduled (${arrivalCount}x)`,
        message: `${b.bookingId} (${b.customerName || 'Customer'}) updated to ${b.scheduledArrivalTime || formatScheduledArrivalLabel(b.scheduledArrivalAt)}`,
        timestamp: b.arrivalUpdatedAt || timestamp,
        booking: b,
      });
    } else if (hasConfirmedArrival && (status === 'scheduled' || arrivalCount === 1) && !['completed', 'cancelled', 'rejected'].includes(status)) {
      events.push({
        key: buildAlertKey(b, 'scheduled'),
        bookingId: b.bookingId,
        type: 'scheduled',
        severity: 'success',
        title: `Arrival Time Confirmed`,
        message: `${b.bookingId} (${b.customerName || 'Customer'}) scheduled for ${b.scheduledArrivalTime || formatScheduledArrivalLabel(b.scheduledArrivalAt)}`,
        timestamp: b.arrivalUpdatedAt || timestamp,
        booking: b,
      });
    }
  }

  return events.sort((a, b) => parseBookingTimestamp(b.timestamp) - parseBookingTimestamp(a.timestamp));
}
