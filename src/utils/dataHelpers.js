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
 * Parse ISO timestamps consistently (handles Flutter local IST timestamps without Z
 * and UTC ISO timestamps ending with Z).
 */
export function parseBookingTimestamp(raw) {
  if (!raw) return 0;
  const s = String(raw).trim();
  const ts = new Date(s).getTime();
  return Number.isNaN(ts) ? 0 : ts;
}

/**
 * Resolve exact amount paid by the user across all possible booking fields.
 */
export function resolveExactPaidAmount(b) {
  if (!b) return 0;
  const candidates = [b.paidAmount, b.amountPaid, b.finalAmount, b.amount, b.price, b.totalAmount];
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
  const hasTxn = Boolean(b.paymentId || b.razorpayPaymentId || b.razorpayOrderId);
  const amount = resolveExactPaidAmount(b);
  const st = (b.status || '').toLowerCase().trim();
  const isCancelled = ['cancelled', 'canceled', 'failed', 'unfulfilled'].includes(st);
  if (hasTxn && amount > 0) return true;
  if (amount > 0 && !isCancelled && st !== 'pending') return true;
  return false;
}

/**
 * Detect orphan GPS-ping skeleton rows that have no customer, service, address, or payment.
 */
export function isSkeletonBookingRow(b) {
  if (!b) return true;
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
 * Normalize bookings list from API (works with both updated and legacy Lambda responses).
 */
export function normalizeBookingsList(rawBookings = []) {
  return rawBookings
    .filter((b) => !isSkeletonBookingRow(b))
    .map((b) => {
      const amount = resolveExactPaidAmount(b);
      const address = (b.formatted_address || b.address || b.pickup_address || b.fullAddress || (b.serviceArea ? `${b.serviceArea}${b.pincode ? ' - ' + b.pincode : ''}` : '') || '—').toString().trim();
      const assignedPartnerName = (b.assignedPartnerName || b.partnerName || b.partner || '').toString().trim();
      const assignedPartnerPhone = (b.assignedPartnerPhone || b.partnerPhone || '').toString().trim();
      const paymentId = b.paymentId || b.razorpayPaymentId || '';
      const isPaid = isBookingPaid({ ...b, amount, paymentId });

      return {
        ...b,
        amount,
        paidAmount: amount,
        isPaid,
        paymentId,
        address,
        assignedPartnerName: assignedPartnerName === 'UNASSIGNED' || assignedPartnerName === 'Unassigned' ? '' : assignedPartnerName,
        assignedPartnerPhone,
        servicePin: b.servicePin || b.otp || '',
        customerPhone: b.customerPhone || b.phone || b.phoneNumber || '—',
        status: (b.status || 'pending').toLowerCase().trim(),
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
  const s = (status || '').toLowerCase().replace(/[_-]/g, ' ').trim();
  return ['confirmed', 'assigned', 'on the way', 'en route', 'enroute', 'arrived', 'in progress', 'inprogress', 'open'].includes(s);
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
