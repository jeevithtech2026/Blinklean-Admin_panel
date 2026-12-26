import axiosInstance from '../api/axiosInstance';

const CACHE_TTL_MS = 30 * 1000;
const memoryCache = new Map();

/**
 * Stale-while-revalidate / short-TTL fetch cache to eliminate redundant
 * loading spinners when switching tabs or pages.
 */
export function getCachedValue(key) {
  const mem = memoryCache.get(key);
  if (mem && Date.now() - mem.ts < CACHE_TTL_MS) {
    return mem.data;
  }
  try {
    const raw = sessionStorage.getItem(`bl_cache_${key}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Date.now() - parsed.ts < CACHE_TTL_MS * 2) {
        memoryCache.set(key, parsed);
        return parsed.data;
      }
    }
  } catch {
    // Ignore storage errors
  }
  return null;
}

export function setCachedValue(key, data) {
  const entry = { ts: Date.now(), data };
  memoryCache.set(key, entry);
  try {
    sessionStorage.setItem(`bl_cache_${key}`, JSON.stringify(entry));
  } catch {
    // Ignore quota errors
  }
}

export function invalidateFrontendCache(key) {
  if (key) {
    memoryCache.delete(key);
    try { sessionStorage.removeItem(`bl_cache_${key}`); } catch {}
    return;
  }
  memoryCache.clear();
}

export async function fetchCachedEndpoint(url, { forceRefresh = false } = {}) {
  if (!forceRefresh) {
    const cached = getCachedValue(url);
    if (cached) return cached;
  }
  const reqUrl = forceRefresh && !url.includes('refresh=')
    ? `${url}${url.includes('?') ? '&' : '?'}refresh=true`
    : url;
  const response = await axiosInstance.get(reqUrl);
  setCachedValue(url, response.data);
  return response.data;
}

/**
 * Parse ISO timestamps consistently:
 * - Naive ISO strings without Z or offset (e.g. Flutter DateTime.now().toIso8601String())
 *   are in IST (+05:30), so append +05:30 before parsing.
 * - Strings with Z or explicit offset are parsed directly.
 */
export function parseBookingTimestamp(raw) {
  if (!raw) return 0;
  if (typeof raw === 'number') return raw > 1e12 ? raw : raw * 1000;
  let s = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s) && !/(Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
    s = `${s}+05:30`;
  }
  const ts = new Date(s).getTime();
  return Number.isNaN(ts) ? 0 : ts;
}

export function formatIstDateTime(raw, { includeSeconds = true } = {}) {
  const ts = parseBookingTimestamp(raw);
  if (!ts) return null;
  const d = new Date(ts);
  const date = d.toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
  const time = d.toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    ...(includeSeconds ? { second: '2-digit' } : {}),
    hour12: true,
  });
  return { date, time: `${time.toUpperCase()} IST`, ts };
}

export function formatRelativeTime(raw) {
  const ts = parseBookingTimestamp(raw);
  if (!ts) return '';
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec < 0) return 'Scheduled';
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d ago`;
  return '';
}

/**
 * Preserve exact camelCase booking status values required by the AWS-only workflow.
 */
export function normalizeBookingStatus(raw) {
  const s = String(raw || 'pending').trim();
  const key = s.toLowerCase().replace(/[\s_-]+/g, '');
  if (!key) return 'pending';
  if (key === 'pending' || key === 'new' || key === 'unassigned') return 'pending';
  if (key === 'accepted') return 'accepted';
  if (key === 'scheduled') return 'scheduled';
  if (key === 'enroute' || key === 'ontheway') return 'enRoute';
  if (key === 'reached') return 'reached';
  if (key === 'arrived') return 'arrived';
  if (key === 'assessmentcompleted') return 'assessmentCompleted';
  if (key === 'inprogress' || key === 'started' || key === 'weighing') return 'inProgress';
  if (key === 'completed' || key === 'done') return 'completed';
  if (key === 'rejected' || key === 'declined') return 'rejected';
  if (key === 'cancelled' || key === 'canceled') return 'cancelled';
  if (key === 'confirmed') return 'confirmed';
  if (key === 'assigned') return 'assigned';
  if (key === 'open') return 'open';
  return s;
}

/**
 * Never allow partnerId: null/empty for AWS/DynamoDB partnerId-index GSI.
 */
export function normalizePartnerId(raw) {
  const s = raw === undefined || raw === null ? '' : String(raw).trim();
  if (!s || s.toUpperCase() === 'UNASSIGNED' || s.toLowerCase() === 'null') {
    return 'UNASSIGNED';
  }
  return s;
}

/**
 * Identify Scrap & Recycling bookings cleanly across both camelCase and legacy fields.
 */
export function isScrapBooking(booking) {
  if (!booking) return false;
  if (booking.isRecycle === true || booking.is_recycle === true) return true;
  if (String(booking.serviceId || '').toLowerCase().trim() === 'scrap') return true;
  return classifyServiceCategory(booking) === 'Scrap & Recycling';
}

function toStringArray(value) {
  if (!value) return [];
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === 'string') return item.trim();
        if (item && typeof item === 'object') {
          return item.name || item.label || item.title || item.category || item.material || JSON.stringify(item);
        }
        return String(item).trim();
      })
      .filter(Boolean);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return toStringArray(parsed);
      } catch {
        // fall through to comma split
      }
    }
    return trimmed.split(',').map((s) => s.trim()).filter(Boolean);
  }
  return [];
}

function normalizeScrapItems(rawItems) {
  if (!Array.isArray(rawItems)) return [];
  return rawItems
    .filter((it) => it && typeof it === 'object')
    .map((it) => {
      const weightKg = Number(it.weightKg ?? it.weight_kg ?? it.weight ?? 0) || 0;
      const ratePerKg = Number(it.ratePerKg ?? it.rate_per_kg ?? it.rate ?? 0) || 0;
      const totalAmount = Number(it.totalAmount ?? it.total_amount ?? it.amount ?? (weightKg * ratePerKg)) || 0;
      return {
        category: it.category || it.material || it.name || it.type || 'Material',
        weightKg,
        ratePerKg,
        totalAmount,
      };
    });
}

function formatArrivalLabelFallback(rawIso) {
  const ts = parseBookingTimestamp(rawIso);
  if (!ts) return '';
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

export function formatBookingSchedule(booking) {
  const scheduledReadable = (
    booking?.scheduledArrivalTime ||
    booking?.scheduled_arrival_time ||
    booking?.confirmedArrivalTime ||
    booking?.confirmed_arrival_time ||
    ''
  ).toString().trim();
  const scheduledIso = (
    booking?.scheduledArrivalAt ||
    booking?.scheduled_arrival_at ||
    booking?.confirmedArrivalAt ||
    booking?.confirmed_arrival_at ||
    ''
  ).toString().trim();
  const scheduledTs = scheduledIso ? parseBookingTimestamp(scheduledIso) : 0;
  const st = normalizeBookingStatus(booking?.status);
  const isOverdue = Boolean(
    scheduledTs &&
    scheduledTs < Date.now() &&
    ['pending', 'accepted', 'confirmed', 'assigned', 'open', 'scheduled'].includes(st)
  );

  if (scheduledReadable || scheduledTs) {
    const label = scheduledReadable || formatArrivalLabelFallback(scheduledIso);
    const istFmt = scheduledTs ? formatIstDateTime(scheduledIso, { includeSeconds: false }) : null;
    return {
      date: label,
      time: istFmt ? `${istFmt.date} • ${istFmt.time}` : 'Confirmed arrival (IST)',
      istTime: istFmt ? istFmt.time : '',
      isConfirmed: true,
      isOverdue,
    };
  }

  const rawTime = booking?.time || booking?.preferredTimeSlot || booking?.preferred_time_slot || booking?.slot || booking?.pickupDate || booking?.pickup_date || booking?.startTime || '';
  const rawTimeStr = String(rawTime || '').trim();
  // When time is a full ISO timestamp (e.g. Scrap pickupDate), derive BOTH date & time from it in IST
  // instead of mixing a potentially mismatched date field (e.g. UTC createdAt date).
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(rawTimeStr)) {
    const parsedTime = formatIstDateTime(rawTimeStr, { includeSeconds: false });
    if (parsedTime) {
      return { date: parsedTime.date, time: parsedTime.time, isConfirmed: false, isOverdue: false };
    }
  }

  const rawDate = booking?.date || booking?.preferredDate || booking?.preferred_date || booking?.serviceDate || booking?.pickupDate || booking?.pickup_date;
  let dateLabel = '—';
  if (rawDate && String(rawDate).toLowerCase() === 'today') {
    const createdFmt = formatIstDateTime(booking?.createdAt || booking?.updatedAt, { includeSeconds: false });
    dateLabel = createdFmt ? createdFmt.date : 'Today';
  } else if (rawDate) {
    const parsed = formatIstDateTime(rawDate, { includeSeconds: false });
    dateLabel = parsed ? parsed.date : String(rawDate);
  } else if (booking?.createdAt) {
    const createdFmt = formatIstDateTime(booking.createdAt, { includeSeconds: false });
    if (createdFmt) dateLabel = createdFmt.date;
  }

  return { date: dateLabel, time: rawTimeStr || '—', isConfirmed: false, isOverdue: false };
}

/**
 * Resolve exact amount paid by the user across all possible booking fields.
 */
export function resolveExactPaidAmount(b) {
  if (!b) return 0;
  const candidates = [
    b.paidAmount,
    b.amountPaid,
    b.finalAmount,
    b.amount,
    b.grossAmount,
    b.gross_amount,
    b.predictedPrice,
    b.predicted_price,
    b.price,
    b.totalAmount,
  ];
  for (const val of candidates) {
    if (val !== undefined && val !== null && val !== '' && !Number.isNaN(Number(val))) {
      return Number(val);
    }
  }
  return 0;
}

/**
 * Determine whether a booking represents an actual user payment.
 */
export function isBookingPaid(b) {
  if (!b) return false;
  if (b.isPaid === true) return true;
  if (String(b.paymentStatus || b.payment_status || '').toLowerCase() === 'paid') return true;
  const hasTxn = Boolean(b.paymentId || b.razorpayPaymentId || b.razorpayOrderId);
  const amount = resolveExactPaidAmount(b);
  const st = normalizeBookingStatus(b.status).toLowerCase();
  const isCancelledOrRejected = ['cancelled', 'rejected', 'failed', 'unfulfilled'].includes(st);
  if (hasTxn && amount > 0) return true;
  if (b.isRecycle === true || b.is_recycle === true || String(b.serviceId || '').toLowerCase() === 'scrap') {
    return false;
  }
  if (amount > 0 && !isCancelledOrRejected && !['pending', 'accepted', 'scheduled'].includes(st)) return true;
  return false;
}

/**
 * Detect orphan GPS-ping skeleton rows that have no customer, service, address, or payment.
 */
export function isSkeletonBookingRow(b) {
  if (!b || b.recordType === 'UNMATCHED_PAYMENT_ALERT') return true;
  const name = (b.customerName || '').trim();
  const hasCustomer = Boolean(
    (name && name !== 'Registered Customer' && name !== '—') ||
    (b.customerPhone && b.customerPhone !== '—' && String(b.customerPhone).replace(/\D/g, '').length >= 6)
  );
  const svc = (b.serviceName || '').trim();
  const hasService = Boolean(svc && svc !== 'General Cleaning');
  const addr = (b.formatted_address || b.address || b.pickup_address || '').trim();
  const hasAddress = Boolean(addr && addr !== '—');
  const hasAmount = resolveExactPaidAmount(b) > 0;
  const hasPayment = Boolean(b.paymentId || b.razorpayPaymentId || b.razorpayOrderId);
  return !hasCustomer && !hasService && !hasAddress && !hasAmount && !hasPayment;
}

/**
 * Normalize bookings list from AWS API (supports both camelCase and snake_case fields).
 */
export function normalizeBookingsList(rawBookings = []) {
  return rawBookings
    .filter((b) => !isSkeletonBookingRow(b))
    .map((b) => {
      const bookingId = b.bookingId || b.booking_id || b.id || '';
      const isRecycle = Boolean(
        b.isRecycle === true ||
        b.is_recycle === true ||
        String(b.serviceId || b.service_id || '').toLowerCase() === 'scrap'
      );
      const amount = resolveExactPaidAmount(b);
      const predictedPrice = Number(b.predictedPrice ?? b.predicted_price ?? 0) || 0;
      const address = (
        b.formatted_address ||
        b.pickup_address ||
        b.address ||
        b.fullAddress ||
        (b.serviceArea ? `${b.serviceArea}${b.pincode ? ' - ' + b.pincode : ''}` : '') ||
        '—'
      ).toString().trim();
      const partnerId = normalizePartnerId(b.partnerId ?? b.partner_id);
      const rawPartnerName = (b.assignedPartnerName || b.partnerName || b.partner_name || b.partner || '').toString().trim();
      const assignedPartnerName =
        partnerId === 'UNASSIGNED' || rawPartnerName === 'UNASSIGNED' || rawPartnerName === 'Unassigned'
          ? ''
          : rawPartnerName;
      const assignedPartnerPhone =
        partnerId === 'UNASSIGNED'
          ? ''
          : (b.assignedPartnerPhone || b.partnerPhone || b.partner_phone || '').toString().trim();
      const paymentId = b.paymentId || b.razorpayPaymentId || b.payment_id || '';
      const canonicalStatus = normalizeBookingStatus(b.status);
      const isPaid = isBookingPaid({ ...b, isRecycle, status: canonicalStatus, amount, paymentId });

      const rawScheduledIso = (
        b.scheduledArrivalAt ||
        b.scheduled_arrival_at ||
        b.confirmedArrivalAt ||
        b.confirmed_arrival_at ||
        ''
      ).toString().trim();
      const parsedScheduledMs = rawScheduledIso ? parseBookingTimestamp(rawScheduledIso) : 0;
      const scheduledArrivalAt = parsedScheduledMs ? new Date(parsedScheduledMs).toISOString() : rawScheduledIso;
      const rawScheduledReadable = (
        b.scheduledArrivalTime ||
        b.scheduled_arrival_time ||
        b.confirmedArrivalTime ||
        b.confirmed_arrival_time ||
        ''
      ).toString().trim();
      const scheduledArrivalTime = rawScheduledReadable || (parsedScheduledMs ? formatArrivalLabelFallback(scheduledArrivalAt) : '');
      const arrivalUpdatedAt = (b.arrivalUpdatedAt || b.arrival_updated_at || '').toString().trim();
      const rawCount = b.arrivalUpdateCount ?? b.arrival_update_count;
      const arrivalUpdateCount =
        rawCount !== undefined && rawCount !== null && rawCount !== '' && !Number.isNaN(Number(rawCount))
          ? Number(rawCount)
          : (scheduledArrivalTime || scheduledArrivalAt ? 1 : 0);

      const selectedMaterials = toStringArray(b.selected_materials ?? b.selectedMaterials ?? b.materials);
      const addons = toStringArray(b.addons ?? b.add_ons);
      const estimatedWeight = b.estimated_weight ?? b.estimatedWeight ?? '';
      const estimatedWeightLabel = (
        b.estimatedWeightLabel ||
        b.estimated_weight_label ||
        (estimatedWeight !== '' && estimatedWeight !== null ? (String(estimatedWeight).toLowerCase().includes('kg') ? String(estimatedWeight) : `${estimatedWeight} kg`) : '')
      ).toString().trim();

      const actualWeight = b.actual_weight ?? b.actualWeight ?? b.totalWeightKg ?? b.total_weight_kg ?? null;
      const totalWeightKg = b.totalWeightKg ?? b.total_weight_kg ?? actualWeight;
      const grossAmount = b.grossAmount ?? b.gross_amount ?? null;
      const items = normalizeScrapItems(b.items || b.scrapItems || b.scrap_items || []);

      const notificationChannels = toStringArray(b.notificationChannels ?? b.notification_channels);
      const customerFcmToken = (b.customerFcmToken || b.customer_fcm_token || b.fcmToken || '').toString().trim();
      const notificationDeliveryStatus =
        b.notificationDeliveryStatus ||
        b.notification_delivery_status ||
        b.notificationStatus ||
        b.notification_status ||
        b.deliveryStatus ||
        b.delivery_status ||
        null;

      const latRaw = b.latitude ?? b.lat;
      const lngRaw = b.longitude ?? b.lng ?? b.lon;
      const latitude = latRaw !== undefined && latRaw !== null && latRaw !== '' && !Number.isNaN(Number(latRaw)) ? Number(latRaw) : null;
      const longitude = lngRaw !== undefined && lngRaw !== null && lngRaw !== '' && !Number.isNaN(Number(lngRaw)) ? Number(lngRaw) : null;

      return {
        ...b,
        bookingId,
        serviceId: b.serviceId || b.service_id || '',
        serviceName: b.serviceName || b.service_name || b.serviceCategory || b.service || b.title || 'General Cleaning',
        subService: b.subService || b.sub_service || b.subCategory || '',
        isRecycle,
        amount,
        paidAmount: amount,
        predictedPrice,
        isPaid,
        paymentId,
        paymentStatus: b.paymentStatus || b.payment_status || (isPaid ? 'paid' : 'pending'),
        paymentMethod: b.paymentMethod || b.payment_method || b.paymentMode || (paymentId ? 'Razorpay / Online' : 'Pay at Service'),
        couponCode: b.couponCode || b.coupon_code || '',
        address,
        customerName: (b.customerName || b.customer_name || b.name || '—').toString().trim(),
        customerPhone: (b.customerPhone || b.customer_phone || b.phone || b.phoneNumber || '—').toString().trim(),
        customerEmail: (b.customerEmail || b.customer_email || b.email || '').toString().trim(),
        customerCity: (b.customerCity || b.customer_city || b.city || b.serviceArea || '').toString().trim(),
        pincode: (b.pincode || b.pin_code || b.postalCode || '').toString().trim(),
        latitude,
        longitude,
        partnerId,
        partnerName: assignedPartnerName,
        partnerPhone: assignedPartnerPhone,
        assignedPartnerName,
        assignedPartnerPhone,
        date: b.date || b.preferredDate || b.preferred_date || b.serviceDate || '',
        time: b.time || b.preferredTimeSlot || b.preferred_time_slot || b.slot || b.startTime || '',
        scheduledArrivalTime,
        scheduledArrivalAt,
        arrivalUpdatedAt,
        arrivalUpdateCount,
        selectedMaterials,
        addons,
        estimatedWeight,
        estimatedWeightLabel,
        instructions: (b.instructions || b.notes || b.specialInstructions || b.pickup_instructions || '').toString().trim(),
        servicePin: (b.servicePin || b.service_pin || b.otp || '').toString().trim(),
        greenClubDonation: b.greenClubDonation ?? b.green_club_donation ?? null,
        actualWeight,
        totalWeightKg,
        grossAmount,
        items,
        rejectionReason: (b.rejectionReason || b.rejection_reason || '').toString().trim(),
        statusReason: (b.statusReason || b.status_reason || '').toString().trim(),
        cancellationReason: (b.cancellationReason || b.cancellation_reason || '').toString().trim(),
        notificationChannels,
        customerFcmToken,
        notificationDeliveryStatus,
        createdAt: b.createdAt || b.created_at || b.updatedAt || '',
        acceptedAt: b.acceptedAt || b.accepted_at || '',
        startedAt: b.jobStartedAt || b.startedAt || b.started_at || '',
        completedAt: b.completedAt || b.jobCompletedAt || b.completed_at || '',
        updatedAt: b.updatedAt || b.updated_at || b.createdAt || '',
        updatedBy: (b.updatedBy || b.updated_by || '').toString().trim(),
        status: canonicalStatus,
        rawStatus: b.rawStatus || b.status || 'pending',
      };
    })
    .sort((a, b) => {
      const tA = parseBookingTimestamp(a.createdAt || a.updatedAt);
      const tB = parseBookingTimestamp(b.createdAt || b.updatedAt);
      return tB - tA;
    });
}

/**
 * Uniform service vertical classifier across House, Vehicle, Scrap, Tank, and Sump Cleaning.
 */
export function classifyServiceCategory(booking) {
  if (typeof booking !== 'string' && (booking?.isRecycle === true || booking?.is_recycle === true || String(booking?.serviceId || '').toLowerCase() === 'scrap')) {
    return 'Scrap & Recycling';
  }
  const combined = typeof booking === 'string'
    ? booking.toLowerCase()
    : `${booking?.serviceId || ''} ${booking?.serviceName || ''} ${booking?.serviceCategory || ''} ${booking?.subService || ''} ${booking?.subCategory || ''}`.toLowerCase();

  if (combined.includes('sump')) return 'Sump Cleaning';
  if ((combined.includes('tank-cleaning') || combined.includes('overhead water tank') || combined.includes('overhead tank') || combined.includes('water tank') || combined.includes('tank clean')) && !combined.includes('fuel tank')) {
    return 'Tank Cleaning';
  }
  if (/vehicle|car|bike|cycle|scooter|wash|auto|detailing|svc-002/.test(combined)) {
    return 'Vehicle Cleaning';
  }
  if (/scrap|recycl|metal|electronic|copper|battery|waste|shredding|smelting|svc-005/.test(combined)) {
    return 'Scrap & Recycling';
  }
  return 'House Cleaning';
}

export function isActiveBookingStatus(status) {
  const s = normalizeBookingStatus(status);
  return [
    'accepted',
    'scheduled',
    'enRoute',
    'reached',
    'arrived',
    'assessmentCompleted',
    'inProgress',
    'confirmed',
    'assigned',
    'open',
  ].includes(s);
}

export const CORE_TANK_SUMP_SERVICES = [
  {
    serviceId: 'SVC-006',
    category: 'Overhead Water Tank Cleaning',
    categoryName: 'Overhead Water Tank Cleaning',
    displayName: 'Tank Cleaning',
    price: '2499',
    pricingTiers: 'Up to 2,000L: ₹2,499 | 2K–5K L: ₹3,499 | Above 5K L: ₹4,449',
    status: 'active',
    description: 'Safe, certified rooftop water tank draining, pressure scrubbing, and potable-grade disinfection.'
  },
  {
    serviceId: 'SVC-007',
    category: 'Sump Cleaning',
    categoryName: 'Sump Cleaning',
    displayName: 'Sump Cleaning',
    price: '2999',
    pricingTiers: 'Up to 5,000L: ₹2,999 | 5K–10K L: ₹3,999 | 10K–15K L: ₹4,999 | Above 15K L: Custom',
    status: 'active',
    description: 'Complete underground sump draining, high-pressure jet wash, sludge removal, and eco-safe sanitisation.'
  }
];

export function formatInr(amount, { decimals = 0 } = {}) {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(Number(amount) || 0);
}
