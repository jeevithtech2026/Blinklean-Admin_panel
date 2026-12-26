const { SendEmailCommand } = require('@aws-sdk/client-ses');
const { GetCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb');
const { sesClient } = require('../config/ses');
const { dynamoDB } = require('../config/dynamodb');

const DEFAULT_ADMIN_EMAILS = ['jeevith@blinklean.com', 'sunil@blinklean.com'];
const DEFAULT_MAX_AGE_MINUTES = 24 * 60; // Auto-email unsent new bookings created within the last 24 hours
const FAILED_RETRY_COOLDOWN_MS = 15 * 60 * 1000; // Retry failed/partial emails after 15 minutes
const AUTO_DISPATCH_TIMEOUT_MS = 4500; // Complete inside Lambda lifecycle without slowing GET /bookings
const inFlightBookingKeys = new Set();
let lastUnmatchedPaymentCheckMs = 0;
const UNMATCHED_PAYMENT_CHECK_INTERVAL_MS = 5 * 60 * 1000; // Check Razorpay at most every 5 min on scheduled runs
const UNMATCHED_PAYMENT_MIN_AGE_MS = 2 * 60 * 1000; // Wait 2 min after capture so normal app bookings finish saving
const UNMATCHED_PAYMENT_DEFAULT_MAX_AGE_MINUTES = 48 * 60; // Catch missed payments from the last 48 hours

function getAdminNotificationRecipients() {
  const raw = process.env.ADMIN_NOTIFICATION_EMAIL || process.env.ADMIN_NOTIFICATION_EMAILS || '';
  const parsed = raw
    .split(/[,;\s]+/)
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e && e.includes('@'));
  return parsed.length > 0 ? Array.from(new Set(parsed)) : DEFAULT_ADMIN_EMAILS;
}

function getSenderEmail() {
  const sender = (process.env.SES_FROM_EMAIL || process.env.ADMIN_FROM_EMAIL || '').trim();
  return sender || DEFAULT_ADMIN_EMAILS[0];
}

function isAutoEmailEnabled() {
  return String(process.env.ADMIN_EMAIL_ENABLED || 'true').toLowerCase() !== 'false';
}

function getMaxAgeMs() {
  const mins = Number(process.env.ADMIN_EMAIL_MAX_AGE_MINUTES);
  if (!Number.isNaN(mins) && mins > 0) {
    return mins * 60 * 1000;
  }
  return DEFAULT_MAX_AGE_MINUTES * 60 * 1000;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatInr(amount) {
  const num = Number(amount) || 0;
  return `₹${num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function normalizeStatusKey(raw) {
  const s = String(raw || 'pending').trim();
  const key = s.toLowerCase().replace(/[\s_-]+/g, '');
  if (!key || key === 'pending' || key === 'new' || key === 'unassigned') return 'pending';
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
  return s;
}

function normalizePartnerKey(raw) {
  const s = raw === undefined || raw === null ? '' : String(raw).trim();
  if (!s || s.toUpperCase() === 'UNASSIGNED' || s.toLowerCase() === 'null') return 'UNASSIGNED';
  return s;
}

function formatIst(raw) {
  if (!raw) return '—';
  let s = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s) && !/(Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
    s = `${s}+05:30`;
  }
  const ts = new Date(s).getTime();
  if (Number.isNaN(ts)) return s;
  return `${new Date(ts).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  })} IST`;
}

function formatSlotValue(raw) {
  if (!raw) return '';
  const s = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) {
    return formatIst(s);
  }
  return s;
}

function resolveBookingSlotText(booking = {}) {
  const scheduledReadable = booking.scheduledArrivalTime || booking.scheduled_arrival_time || booking.confirmedArrivalTime || booking.confirmed_arrival_time;
  const scheduledIso = booking.scheduledArrivalAt || booking.scheduled_arrival_at || booking.confirmedArrivalAt || booking.confirmed_arrival_at;
  if (scheduledReadable) {
    const count = Number(booking.arrivalUpdateCount ?? booking.arrival_update_count ?? 0);
    return `${scheduledReadable}${count > 1 ? ` (Updated ${count}x)` : ' (Confirmed Arrival)'}`;
  }
  if (scheduledIso) {
    return `${formatIst(scheduledIso)} (Confirmed Arrival)`;
  }

  const rawDate = booking.date || booking.preferredDate || booking.preferred_date || booking.pickupDate || booking.pickup_date || '';
  const rawTime = booking.time || booking.preferredTimeSlot || booking.preferred_time_slot || booking.startTime || booking.start_time || booking.slot || '';
  const dateLabel = formatSlotValue(rawDate);
  const timeLabel = formatSlotValue(rawTime);

  // If rawTime is already a full ISO timestamp, prefer its full IST date & time
  // instead of concatenating a potentially mismatched date field (e.g. UTC createdAt date).
  if (timeLabel && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(String(rawTime).trim())) {
    return timeLabel;
  }

  if (dateLabel && timeLabel) {
    if (dateLabel === timeLabel || (String(rawDate).startsWith('20') && String(rawTime).startsWith('20') && String(rawDate).slice(0, 16) === String(rawTime).slice(0, 16))) {
      return dateLabel;
    }
    return `${dateLabel} • ${timeLabel}`;
  }
  return dateLabel || timeLabel || '—';
}

function parseTsMs(raw) {
  if (!raw) return 0;
  let s = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s) && !/(Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
    s = `${s}+05:30`;
  }
  const ts = new Date(s).getTime();
  return Number.isNaN(ts) ? 0 : ts;
}

function toListText(val) {
  if (!val) return '';
  if (Array.isArray(val)) {
    return val
      .map((v) => (typeof v === 'object' ? (v?.name || v?.label || v?.category || JSON.stringify(v)) : String(v)))
      .filter(Boolean)
      .join(', ');
  }
  return String(val).trim();
}

function isValidEmail(email) {
  return Boolean(email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email).trim()));
}

/**
 * Deterministic signature representing the business state of a booking that warrants
 * an admin email. Deliberately excludes GPS coordinates (partnerLatitude/partnerLongitude),
 * updatedAt-only bumps, and all adminEmail* / customerEmail* metadata to prevent spam & loops.
 */
function computeBookingUpdateSignature(booking = {}) {
  const status = normalizeStatusKey(booking.status);
  const partnerId = normalizePartnerKey(booking.partnerId ?? booking.partner_id);
  const partnerName = String(booking.assignedPartnerName || booking.partnerName || '').trim();
  const scheduledArrivalTime = String(booking.scheduledArrivalTime || booking.scheduled_arrival_time || '').trim();
  const scheduledArrivalAt = String(booking.scheduledArrivalAt || booking.scheduled_arrival_at || '').trim();
  const arrivalUpdateCount = Number(booking.arrivalUpdateCount ?? booking.arrival_update_count ?? 0) || 0;
  const cancellationReason = String(booking.cancellationReason || booking.cancellation_reason || '').trim();
  const rejectionReason = String(booking.rejectionReason || booking.rejection_reason || '').trim();
  const statusReason = String(booking.statusReason || booking.status_reason || '').trim();
  const totalWeightKg = String(booking.totalWeightKg ?? booking.total_weight_kg ?? booking.actualWeight ?? booking.actual_weight ?? '').trim();
  const grossAmount = String(booking.grossAmount ?? booking.gross_amount ?? '').trim();
  return [
    status,
    partnerId,
    partnerName,
    scheduledArrivalTime,
    scheduledArrivalAt,
    arrivalUpdateCount,
    cancellationReason,
    rejectionReason,
    statusReason,
    totalWeightKg,
    grossAmount,
  ].join('|');
}

function classifyBookingUpdateEvent(oldBooking = {}, newBooking = {}) {
  const oldStatus = normalizeStatusKey(oldBooking.status);
  const newStatus = normalizeStatusKey(newBooking.status);
  const oldPartner = normalizePartnerKey(oldBooking.partnerId ?? oldBooking.partner_id);
  const newPartner = normalizePartnerKey(newBooking.partnerId ?? newBooking.partner_id);
  const oldArrCount = Number(oldBooking.arrivalUpdateCount ?? oldBooking.arrival_update_count ?? 0) || 0;
  const newArrCount = Number(newBooking.arrivalUpdateCount ?? newBooking.arrival_update_count ?? 0) || 0;
  const oldArrLabel = String(oldBooking.scheduledArrivalTime || oldBooking.scheduled_arrival_time || oldBooking.confirmedArrivalTime || oldBooking.confirmed_arrival_time || '').trim();
  const newArrLabel = String(newBooking.scheduledArrivalTime || newBooking.scheduled_arrival_time || newBooking.confirmedArrivalTime || newBooking.confirmed_arrival_time || '').trim();
  const oldArrIso = String(oldBooking.scheduledArrivalAt || oldBooking.scheduled_arrival_at || oldBooking.confirmedArrivalAt || oldBooking.confirmed_arrival_at || '').trim();
  const newArrIso = String(newBooking.scheduledArrivalAt || newBooking.scheduled_arrival_at || newBooking.confirmedArrivalAt || newBooking.confirmed_arrival_at || '').trim();
  const arrivalChanged = (newArrLabel && newArrLabel !== oldArrLabel) || (newArrIso && newArrIso !== oldArrIso);

  if (newStatus !== oldStatus) {
    if (newStatus === 'cancelled') return 'cancelled';
    if (newStatus === 'rejected') return 'rejected';
    if (newStatus === 'completed') return 'completed';
    if (newStatus === 'scheduled') return newArrCount > 1 ? 'rescheduled' : 'scheduled';
    return 'status_update';
  }
  if (newArrCount > oldArrCount || arrivalChanged) {
    return newArrCount > 1 ? 'rescheduled' : 'scheduled';
  }
  if (newPartner !== oldPartner) {
    return 'partner_assigned';
  }
  return 'status_update';
}

/**
 * Enrich raw DynamoDB Stream booking items with customerEmail (from Users) and
 * partnerName/partnerPhone (from Partners) via cheap O(1) GetCommand lookups.
 */
async function enrichBookingForEmail(booking = {}) {
  const enriched = { ...booking };
  const tasks = [];

  const needsUser =
    enriched.userId &&
    enriched.userId !== 'guest' &&
    (!isValidEmail(enriched.customerEmail || enriched.email) || !enriched.customerPhone || enriched.customerPhone === '—');

  if (needsUser) {
    tasks.push(
      dynamoDB.send(new GetCommand({ TableName: 'Users', Key: { userId: String(enriched.userId) } }))
        .then((res) => {
          const u = res.Item;
          if (!u) return;
          if (!isValidEmail(enriched.customerEmail) && isValidEmail(u.email)) {
            enriched.customerEmail = String(u.email).trim();
          }
          if ((!enriched.customerPhone || enriched.customerPhone === '—') && (u.phone || u.phoneNumber)) {
            enriched.customerPhone = String(u.phone || u.phoneNumber).trim();
          }
          if (!enriched.customerName && (u.name || u.fullName)) {
            enriched.customerName = String(u.name || u.fullName).trim();
          }
        })
        .catch(() => {})
    );
  }

  const pid = normalizePartnerKey(enriched.partnerId ?? enriched.partner_id);
  const needsPartner =
    pid !== 'UNASSIGNED' &&
    (!(enriched.assignedPartnerName || enriched.partnerName) || !(enriched.assignedPartnerPhone || enriched.partnerPhone));

  if (needsPartner) {
    tasks.push(
      dynamoDB.send(new GetCommand({ TableName: 'Partners', Key: { id: pid } }))
        .then((res) => {
          const p = res.Item;
          if (!p) return;
          const pName = p.name || p.fullName || p.personalInfo?.name || '';
          const pPhone = p.phoneNumber || p.phone || p.personalInfo?.phone || '';
          if (!(enriched.assignedPartnerName || enriched.partnerName) && pName) {
            enriched.partnerName = String(pName).trim();
            enriched.assignedPartnerName = String(pName).trim();
          }
          if (!(enriched.assignedPartnerPhone || enriched.partnerPhone) && pPhone) {
            enriched.partnerPhone = String(pPhone).trim();
            enriched.assignedPartnerPhone = String(pPhone).trim();
          }
        })
        .catch(() => {})
    );
  }

  if (tasks.length > 0) {
    await Promise.allSettled(tasks);
  }
  return enriched;
}

function getEventPresentation(eventType, status, arrivalUpdateCount) {
  switch (eventType) {
    case 'cancelled':
      return { tag: 'CANCELLED', bannerColor: '#be123c', badgeBg: '#ffe4e6', badgeColor: '#9f1239', titlePrefix: 'Booking Cancelled: ' };
    case 'rejected':
      return { tag: 'REJECTED', bannerColor: '#c2410c', badgeBg: '#ffedd5', badgeColor: '#9a3412', titlePrefix: 'Booking Rejected: ' };
    case 'completed':
      return { tag: 'COMPLETED', bannerColor: '#047857', badgeBg: '#d1fae5', badgeColor: '#065f46', titlePrefix: 'Booking Completed: ' };
    case 'rescheduled':
      return { tag: `RESCHEDULED ${arrivalUpdateCount > 1 ? `${arrivalUpdateCount}x` : ''}`.trim(), bannerColor: '#b45309', badgeBg: '#fef3c7', badgeColor: '#92400e', titlePrefix: 'Arrival Rescheduled: ' };
    case 'scheduled':
      return { tag: 'SCHEDULED', bannerColor: '#4338ca', badgeBg: '#e0e7ff', badgeColor: '#3730a3', titlePrefix: 'Arrival Confirmed: ' };
    case 'partner_assigned':
      return { tag: 'PARTNER UPDATED', bannerColor: '#0f766e', badgeBg: '#ccfbf1', badgeColor: '#115e59', titlePrefix: 'Partner Updated: ' };
    case 'status_update':
      return { tag: `STATUS: ${String(status || '').toUpperCase()}`, bannerColor: '#1d4ed8', badgeBg: '#dbeafe', badgeColor: '#1e40af', titlePrefix: `Status Updated (${status}): ` };
    default:
      return { tag: 'NEW BOOKING', bannerColor: null, badgeBg: '#fef3c7', badgeColor: '#92400e', titlePrefix: 'New Booking: ' };
  }
}

function buildBookingEmailContent(booking = {}, { isResend = false, audience = 'admin', eventType = 'new_booking', previousStatus = '' } = {}) {
  const isCustomer = audience === 'customer';
  const bookingId = booking.bookingId || booking.id || 'N/A';
  const isScrap = Boolean(
    booking.isRecycle === true ||
    booking.is_recycle === true ||
    String(booking.serviceId || '').toLowerCase() === 'scrap' ||
    /scrap|recycl/i.test(`${booking.serviceName || ''} ${booking.serviceCategory || ''}`)
  );
  const serviceTypeLabel = isScrap ? 'Scrap & Recycling' : 'Other Service';
  const serviceName = booking.serviceName || booking.serviceCategory || 'Service Booking';
  const subService = booking.subService || booking.subCategory || '';
  const status = normalizeStatusKey(booking.status);
  const prevStatusNorm = previousStatus ? normalizeStatusKey(previousStatus) : '';
  const customerName = booking.customerName || 'Customer';
  const customerPhone = booking.customerPhone || booking.phone || '—';
  const customerEmail = booking.customerEmail || booking.email || '—';
  const customerCity = booking.customerCity || booking.city || booking.serviceArea || '';
  const pincode = booking.pincode || '';
  const address = booking.formatted_address || booking.address || booking.pickup_address || '—';
  const lat = booking.latitude ?? booking.lat;
  const lng = booking.longitude ?? booking.lng;
  const hasCoords = lat !== undefined && lat !== null && lng !== undefined && lng !== null && lat !== '' && lng !== '';
  const mapsUrl = hasCoords ? `https://www.google.com/maps?q=${encodeURIComponent(`${lat},${lng}`)}` : '';

  const amount = booking.paidAmount ?? booking.amount ?? booking.predictedPrice ?? booking.predicted_price ?? 0;
  const paymentMethod = booking.paymentMethod || (booking.paymentId || booking.razorpayPaymentId ? 'Razorpay / Online' : 'Cash / Pay at Service');
  const paymentStatus = booking.paymentStatus || (booking.isPaid ? 'paid' : 'pending');
  const couponCode = booking.couponCode || '';
  const partnerId = normalizePartnerKey(booking.partnerId ?? booking.partner_id);
  const partnerName = booking.assignedPartnerName || booking.partnerName || '';
  const partnerPhone = booking.assignedPartnerPhone || booking.partnerPhone || '';
  const partnerLabel = partnerId === 'UNASSIGNED'
    ? (isCustomer ? 'To be assigned shortly' : 'Unassigned')
    : `${partnerName || partnerId}${partnerPhone ? ` (${partnerPhone})` : ''}`;

  const slotText = resolveBookingSlotText(booking);
  const materials = toListText(booking.selected_materials ?? booking.selectedMaterials ?? booking.addons);
  const estimatedWeight = booking.estimatedWeightLabel || booking.estimated_weight || booking.estimatedWeight || '';
  const actualWeight = booking.totalWeightKg ?? booking.total_weight_kg ?? booking.actualWeight ?? booking.actual_weight ?? '';
  const grossAmount = booking.grossAmount ?? booking.gross_amount ?? null;
  const instructions = booking.instructions || booking.notes || '';
  const servicePin = booking.servicePin || booking.otp || '';
  const greenClub = booking.greenClubDonation ?? booking.green_club_donation;
  const arrivalUpdateCount = Number(booking.arrivalUpdateCount ?? booking.arrival_update_count ?? 0) || 0;
  const reason = booking.rejectionReason || booking.rejection_reason || booking.cancellationReason || booking.cancellation_reason || booking.statusReason || booking.status_reason || '';
  const createdAt = formatIst(booking.createdAt || booking.updatedAt || new Date().toISOString());
  const updatedAt = formatIst(booking.updatedAt || booking.completedAt || '');
  const completedAt = booking.completedAt || booking.jobCompletedAt ? formatIst(booking.completedAt || booking.jobCompletedAt) : '';

  const adminBaseUrl = (process.env.ADMIN_PANEL_URL || '').replace(/\/+$/, '');
  const adminLink = !isCustomer && adminBaseUrl
    ? `${adminBaseUrl}/dashboard/bookings?bookingId=${encodeURIComponent(bookingId)}`
    : '';

  const pres = getEventPresentation(eventType, status, arrivalUpdateCount);
  const headerColor = pres.bannerColor || (isScrap ? '#047857' : '#5b21b6');
  const resendTag = isResend ? '[Resend] ' : '';

  const subject = isCustomer
    ? `${resendTag}BlinKlean Booking Confirmation: ${bookingId} (${serviceName})`
    : eventType === 'new_booking'
    ? `${resendTag}New ${serviceTypeLabel} Booking: ${bookingId} — ${customerName} (${serviceName})`
    : `${resendTag}[${pres.tag}] ${serviceTypeLabel}: ${bookingId} — ${customerName} (${serviceName})`;

  const heading = isCustomer
    ? `Booking Confirmed: ${bookingId}`
    : `${isResend && eventType === 'new_booking' ? 'Booking Copy: ' : pres.titlePrefix}${bookingId}`;

  const eyebrow = isCustomer
    ? `BlinKlean Booking Confirmation • ${serviceTypeLabel}`
    : `BlinKlean Admin Notification • ${pres.tag} • ${serviceTypeLabel}`;

  const statusText = prevStatusNorm && prevStatusNorm !== status
    ? `${prevStatusNorm} → ${status}`
    : status;

  const scrapItems = Array.isArray(booking.items) ? booking.items : [];

  const textLines = [
    eyebrow,
    `========================================`,
    ...(isCustomer ? [`Hi ${customerName},`, `Thank you for booking with BlinKlean! Here are your booking details:`, ``] : []),
    ...(reason ? [`Reason: ${reason}`, ``] : []),
    `Booking ID: ${bookingId}`,
    `Service: ${serviceName}${subService ? ` — ${subService}` : ''}`,
    `Type: ${serviceTypeLabel}`,
    `Status: ${statusText}`,
    `Booked At: ${createdAt}`,
    ...(eventType !== 'new_booking' && updatedAt !== '—' ? [`Updated At: ${updatedAt}`] : []),
    ...(completedAt ? [`Completed At: ${completedAt}`] : []),
    ...(booking.updatedBy ? [`Updated By: ${booking.updatedBy}`] : []),
    ``,
    `Customer Details`,
    `----------------`,
    `Name: ${customerName}`,
    `Phone: ${customerPhone}`,
    `Email: ${customerEmail}`,
    `City / Pincode: ${[customerCity, pincode].filter(Boolean).join(' - ') || '—'}`,
    `Address: ${address}`,
    ...(mapsUrl && !isCustomer ? [`Google Maps: ${mapsUrl}`] : []),
    ``,
    `Schedule & Service Details`,
    `--------------------------`,
    `Date / Slot: ${slotText}`,
    ...(servicePin ? [`Service PIN: ${servicePin}`] : []),
    ...(materials ? [`Materials / Add-ons: ${materials}`] : []),
    ...(estimatedWeight !== '' ? [`Estimated Weight: ${String(estimatedWeight).toLowerCase().includes('kg') ? estimatedWeight : `${estimatedWeight} kg`}`] : []),
    ...(actualWeight !== '' ? [`Actual Weight: ${actualWeight} kg`] : []),
    ...(grossAmount !== null && grossAmount !== undefined && grossAmount !== '' ? [`Gross Scrap Payout: ${formatInr(grossAmount)}`] : []),
    ...(instructions ? [`Instructions: ${instructions}`] : []),
    ...(greenClub ? [`Green Club Donation: ${typeof greenClub === 'boolean' ? 'Yes (doorstep voluntary donation)' : String(greenClub)}`] : []),
    ``,
    `Payment & Partner`,
    `-----------------`,
    `Amount / Estimate: ${formatInr(amount)}`,
    `Payment: ${paymentMethod} (${paymentStatus})`,
    ...(couponCode ? [`Coupon: ${couponCode}`] : []),
    `Partner: ${partnerLabel}`,
    ...(adminLink ? [``, `Open in Admin Panel: ${adminLink}`] : []),
  ];

  const row = (label, value) => `
    <tr>
      <td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;color:#64748b;font-size:12px;font-weight:600;width:36%;vertical-align:top;">${escapeHtml(label)}</td>
      <td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;color:#0f172a;font-size:13px;font-weight:600;vertical-align:top;">${value}</td>
    </tr>`;

  const itemsTableHtml = scrapItems.length > 0 ? `
    <div style="margin-top:16px;">
      <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#475569;margin-bottom:6px;">Itemized Scrap Weighing</div>
      <table style="width:100%;border-collapse:collapse;border:1px solid #e2e8f0;font-size:12px;">
        <tr style="background:#f8fafc;color:#475569;">
          <th style="padding:6px 10px;text-align:left;border-bottom:1px solid #e2e8f0;">Category</th>
          <th style="padding:6px 10px;text-align:right;border-bottom:1px solid #e2e8f0;">Weight</th>
          <th style="padding:6px 10px;text-align:right;border-bottom:1px solid #e2e8f0;">Rate/kg</th>
          <th style="padding:6px 10px;text-align:right;border-bottom:1px solid #e2e8f0;">Total</th>
        </tr>
        ${scrapItems.map((it) => `
          <tr>
            <td style="padding:6px 10px;border-bottom:1px solid #f1f5f9;">${escapeHtml(it.category || it.material || it.name || 'Item')}</td>
            <td style="padding:6px 10px;text-align:right;border-bottom:1px solid #f1f5f9;">${escapeHtml(it.weightKg ?? it.weight_kg ?? 0)} kg</td>
            <td style="padding:6px 10px;text-align:right;border-bottom:1px solid #f1f5f9;">${escapeHtml(formatInr(it.ratePerKg ?? it.rate_per_kg ?? 0))}</td>
            <td style="padding:6px 10px;text-align:right;font-weight:700;color:#047857;border-bottom:1px solid #f1f5f9;">${escapeHtml(formatInr(it.totalAmount ?? it.total_amount ?? 0))}</td>
          </tr>`).join('')}
      </table>
    </div>` : '';

  const html = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /></head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:Inter,Arial,sans-serif;">
  <div style="max-width:640px;margin:24px auto;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #e2e8f0;box-shadow:0 4px 12px rgba(15,23,42,0.06);">
    <div style="background:${headerColor};padding:20px 24px;color:#ffffff;">
      <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;opacity:0.9;">
        ${escapeHtml(eyebrow)}
      </div>
      <h1 style="margin:6px 0 0;font-size:20px;font-weight:800;">
        ${escapeHtml(heading)}
      </h1>
      <div style="margin-top:4px;font-size:13px;opacity:0.92;">
        ${escapeHtml(serviceName)}${subService ? ` — ${escapeHtml(subService)}` : ''}
      </div>
    </div>

    <div style="padding:20px 24px;">
      ${reason ? `
      <div style="margin-bottom:14px;padding:10px 12px;border-radius:8px;background:${eventType === 'rejected' ? '#fff7ed' : '#fff1f2'};border:1px solid ${eventType === 'rejected' ? '#fed7aa' : '#fecdd3'};color:${eventType === 'rejected' ? '#9a3412' : '#9f1239'};font-size:12px;">
        <strong>${eventType === 'rejected' ? 'Rejection Reason' : eventType === 'cancelled' ? 'Cancellation Reason' : 'Reason'}:</strong> ${escapeHtml(reason)}
      </div>` : ''}
      ${isCustomer ? `<p style="margin:0 0 14px;font-size:13px;color:#334155;">Hi <strong>${escapeHtml(customerName)}</strong>, thank you for choosing BlinKlean. Here is your booking summary:</p>` : ''}
      <table style="width:100%;border-collapse:collapse;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;">
        ${row('Status', `<span style="display:inline-block;padding:2px 8px;border-radius:6px;background:${pres.badgeBg};color:${pres.badgeColor};font-size:11px;font-weight:700;">${escapeHtml(statusText)}</span>`)}
        ${row('Booked At', escapeHtml(createdAt))}
        ${eventType !== 'new_booking' && updatedAt !== '—' ? row('Updated At', escapeHtml(`${updatedAt}${booking.updatedBy ? ` (by ${booking.updatedBy})` : ''}`)) : ''}
        ${completedAt ? row('Completed At', escapeHtml(completedAt)) : ''}
        ${row('Customer Name', escapeHtml(customerName))}
        ${row('Customer Phone', customerPhone !== '—' ? `<a href="tel:${escapeHtml(customerPhone)}" style="color:#4f46e5;text-decoration:none;">${escapeHtml(customerPhone)}</a>` : '—')}
        ${row('Customer Email', escapeHtml(customerEmail))}
        ${row('City / Pincode', escapeHtml([customerCity, pincode].filter(Boolean).join(' - ') || '—'))}
        ${row('Address', `${escapeHtml(address)}${mapsUrl && !isCustomer ? `<br /><a href="${escapeHtml(mapsUrl)}" style="color:#4f46e5;font-size:12px;">Open in Google Maps</a>` : ''}`)}
        ${row('Preferred / Arrival Slot', escapeHtml(slotText))}
        ${servicePin ? row('Service PIN', `<code style="background:#fef3c7;color:#92400e;padding:2px 6px;border-radius:4px;font-weight:700;">${escapeHtml(servicePin)}</code>`) : ''}
        ${materials ? row(isScrap ? 'Selected Materials' : 'Add-ons / Materials', escapeHtml(materials)) : ''}
        ${estimatedWeight !== '' ? row('Estimated Weight', escapeHtml(String(estimatedWeight).toLowerCase().includes('kg') ? String(estimatedWeight) : `${estimatedWeight} kg`)) : ''}
        ${actualWeight !== '' ? row('Actual Weight', escapeHtml(`${actualWeight} kg`)) : ''}
        ${grossAmount !== null && grossAmount !== undefined && grossAmount !== '' ? row('Gross Scrap Payout', `<span style="color:#047857;font-weight:800;">${escapeHtml(formatInr(grossAmount))}</span>`) : ''}
        ${instructions ? row('Instructions', escapeHtml(instructions)) : ''}
        ${greenClub ? row('Green Club Donation', escapeHtml(typeof greenClub === 'boolean' ? 'Opted in (voluntary doorstep donation)' : String(greenClub))) : ''}
        ${row(isScrap ? 'Predicted / Amount' : 'Amount', `<span style="color:#047857;font-size:15px;font-weight:800;">${escapeHtml(formatInr(amount))}</span>`)}
        ${row('Payment', escapeHtml(`${paymentMethod} (${paymentStatus})${couponCode ? ` • Coupon: ${couponCode}` : ''}`))}
        ${row('Assigned Partner', escapeHtml(partnerLabel))}
      </table>

      ${itemsTableHtml}

      ${adminLink ? `
      <div style="margin-top:20px;text-align:center;">
        <a href="${escapeHtml(adminLink)}" style="display:inline-block;padding:10px 20px;background:#4f46e5;color:#ffffff;text-decoration:none;border-radius:8px;font-size:13px;font-weight:700;">
          Open Booking in Admin Panel
        </a>
      </div>` : ''}

      <p style="margin:20px 0 0;font-size:11px;color:#94a3b8;text-align:center;">
        ${isCustomer ? 'Thank you for choosing BlinKlean! For help, reply to this email or contact support.' : 'Automated AWS SES notification from BlinKlean Admin Panel.'}
      </p>
    </div>
  </div>
</body>
</html>`.trim();

  return { subject, html, text: textLines.join('\n') };
}

/**
 * Send a booking email (new booking OR booking update) to the admin recipients strictly
 * (default: jeevith@blinklean.com, sunil@blinklean.com), individually per recipient so
 * one failure never blocks the other. Deduplicated per (bookingId, signature).
 */
async function sendBookingAdminEmail(
  booking,
  { force = false, bypassCooldown = false, recipientsOverride, eventType = 'new_booking', previousStatus = '', signature } = {}
) {
  const bookingId = booking?.bookingId || booking?.id;
  if (!bookingId) {
    return { sent: false, skipped: true, reason: 'Missing bookingId' };
  }

  const allRecipients = Array.isArray(recipientsOverride) && recipientsOverride.length > 0
    ? recipientsOverride
    : getAdminNotificationRecipients();
  const sender = getSenderEmail();
  const targetSignature = signature || computeBookingUpdateSignature(booking);
  const isNewEventSignature = booking.adminEmailSignature !== targetSignature;
  const flightKey = `${bookingId}:${targetSignature}`;

  // Reuse prior per-recipient success list only when retrying the exact same state signature
  const priorSentForSameSig =
    !force && !isNewEventSignature && Array.isArray(booking.adminEmailSentTo)
      ? booking.adminEmailSentTo.map((e) => String(e).trim().toLowerCase())
      : [];

  const pendingRecipients = force
    ? allRecipients
    : allRecipients.filter((e) => !priorSentForSameSig.includes(String(e).trim().toLowerCase()));

  if (!force && (pendingRecipients.length === 0 || inFlightBookingKeys.has(flightKey))) {
    return { sent: false, skipped: true, reason: 'Already sent to all recipients or in progress' };
  }

  const nowIso = new Date().toISOString();
  inFlightBookingKeys.add(flightKey);

  try {
    // Atomically claim (bookingId, signature) in DynamoDB to prevent duplicates across concurrent Lambdas
    if (!force && !bypassCooldown) {
      const staleRetryBefore = new Date(Date.now() - FAILED_RETRY_COOLDOWN_MS).toISOString();
      try {
        await dynamoDB.send(new UpdateCommand({
          TableName: 'bookings',
          Key: { bookingId },
          UpdateExpression: 'SET adminEmailStatus = :sending, adminEmailSignature = :sig, adminEmailAttemptedAt = :now' + (isNewEventSignature ? ', adminEmailSentTo = :emptyList' : ''),
          ConditionExpression:
            'attribute_not_exists(adminEmailSignature) OR adminEmailSignature <> :sig OR ((adminEmailStatus = :failed OR adminEmailStatus = :partial) AND adminEmailAttemptedAt < :stale) OR (adminEmailStatus <> :sending AND adminEmailStatus <> :failed AND adminEmailStatus <> :partial AND adminEmailStatus <> :sent)',
          ExpressionAttributeValues: {
            ':sending': 'sending',
            ':failed': 'failed',
            ':partial': 'partial',
            ':sent': 'sent',
            ':sig': targetSignature,
            ':now': nowIso,
            ':stale': staleRetryBefore,
            ...(isNewEventSignature ? { ':emptyList': [] } : {}),
          },
        }));
      } catch (condErr) {
        if (condErr.name === 'ConditionalCheckFailedException') {
          return { sent: false, skipped: true, reason: 'Already claimed, sent, or awaiting retry cooldown' };
        }
        throw condErr;
      }
    }

    const enrichedBooking = await enrichBookingForEmail(booking);
    const { subject, html, text } = buildBookingEmailContent(enrichedBooking, {
      isResend: force && eventType === 'new_booking' && Boolean(booking.adminEmailSentAt),
      audience: 'admin',
      eventType,
      previousStatus,
    });

    const replyTo = isValidEmail(enrichedBooking.customerEmail)
      ? [String(enrichedBooking.customerEmail).trim()]
      : undefined;

    // Send individually per admin email so one unverified/bouncing address never blocks the other
    const settled = await Promise.allSettled(
      pendingRecipients.map(async (recipient) => {
        const sesRes = await sesClient.send(new SendEmailCommand({
          Source: sender,
          Destination: { ToAddresses: [recipient] },
          ...(replyTo ? { ReplyToAddresses: replyTo } : {}),
          ...(process.env.SES_CONFIGURATION_SET ? { ConfigurationSetName: process.env.SES_CONFIGURATION_SET } : {}),
          Message: {
            Subject: { Data: subject, Charset: 'UTF-8' },
            Body: {
              Html: { Data: html, Charset: 'UTF-8' },
              Text: { Data: text, Charset: 'UTF-8' },
            },
          },
        }));
        return { recipient, messageId: sesRes.MessageId || '' };
      })
    );

    const newlySent = [];
    const failedTo = [];
    const messageIds = [];
    for (let i = 0; i < settled.length; i += 1) {
      const outcome = settled[i];
      const recipient = pendingRecipients[i];
      if (outcome.status === 'fulfilled') {
        newlySent.push(recipient);
        if (outcome.value.messageId) messageIds.push(outcome.value.messageId);
      } else {
        failedTo.push({ email: recipient, error: outcome.reason?.message || 'SES send failed' });
      }
    }

    const mergedSentTo = Array.from(new Set([...priorSentForSameSig, ...newlySent]));
    const allDelivered = allRecipients.every((e) => mergedSentTo.includes(String(e).trim().toLowerCase()));
    const status = allDelivered ? 'sent' : mergedSentTo.length > 0 ? 'partial' : 'failed';
    const tsIso = new Date().toISOString();

    if (allDelivered) {
      await dynamoDB.send(new UpdateCommand({
        TableName: 'bookings',
        Key: { bookingId },
        UpdateExpression:
          'SET adminEmailSentAt = :sentAt, adminEmailSentTo = :sentTo, adminEmailStatus = :status, adminEmailSignature = :sig, adminEmailLastEvent = :ev, adminEmailMessageId = :msgId REMOVE adminEmailError, adminEmailFailedTo',
        ExpressionAttributeValues: {
          ':sentAt': tsIso,
          ':sentTo': mergedSentTo,
          ':status': 'sent',
          ':sig': targetSignature,
          ':ev': eventType,
          ':msgId': messageIds.join(','),
        },
      }));
      console.log(`[AdminEmail/SES] Sent ${eventType} for booking ${bookingId} to ${mergedSentTo.join(', ')}`);
      return { sent: true, status: 'sent', eventType, bookingId, recipients: mergedSentTo, sender, messageId: messageIds.join(','), sentAt: tsIso };
    }

    const errorSummary = failedTo.map((f) => `${f.email}: ${f.error}`).join(' | ');
    await dynamoDB.send(new UpdateCommand({
      TableName: 'bookings',
      Key: { bookingId },
      UpdateExpression:
        'SET adminEmailStatus = :status, adminEmailSignature = :sig, adminEmailLastEvent = :ev, adminEmailSentTo = :sentTo, adminEmailFailedTo = :failedTo, adminEmailError = :err, adminEmailAttemptedAt = :now' +
        (mergedSentTo.length > 0 ? ', adminEmailSentAt = :sentAt' : ''),
      ExpressionAttributeValues: {
        ':status': status,
        ':sig': targetSignature,
        ':ev': eventType,
        ':sentTo': mergedSentTo,
        ':failedTo': failedTo,
        ':err': errorSummary.slice(0, 500),
        ':now': tsIso,
        ...(mergedSentTo.length > 0 ? { ':sentAt': tsIso } : {}),
      },
    }));

    if (newlySent.length > 0) {
      console.log(`[AdminEmail/SES] Partially sent ${eventType} for booking ${bookingId} to ${newlySent.join(', ')}; failed: ${errorSummary}`);
      return { sent: true, partial: true, status, eventType, bookingId, recipients: newlySent, failedTo, sender, messageId: messageIds.join(','), sentAt: tsIso, error: errorSummary };
    }

    console.warn(`[AdminEmail/SES] Failed sending ${eventType} for booking ${bookingId}:`, errorSummary);
    if (force) {
      throw new Error(errorSummary);
    }
    return { sent: false, status: 'failed', eventType, bookingId, failedTo, error: errorSummary };
  } catch (err) {
    console.warn(`[AdminEmail/SES] Failed sending ${eventType} for booking ${bookingId}:`, err.message);
    try {
      await dynamoDB.send(new UpdateCommand({
        TableName: 'bookings',
        Key: { bookingId },
        UpdateExpression: 'SET adminEmailStatus = :failed, adminEmailSignature = :sig, adminEmailError = :err, adminEmailAttemptedAt = :now',
        ExpressionAttributeValues: {
          ':failed': 'failed',
          ':sig': targetSignature,
          ':err': String(err.message || 'SES send failed').slice(0, 500),
          ':now': new Date().toISOString(),
        },
      }));
    } catch (dbErr) {
      console.warn('[AdminEmail/SES] Could not record failure state:', dbErr.message);
    }
    if (force) {
      throw err;
    }
    return { sent: false, error: err.message };
  } finally {
    inFlightBookingKeys.delete(flightKey);
  }
}

/**
 * Send a booking confirmation email directly to the customer's email address via AWS SES
 * (invoked manually via Resend Customer Confirmation button — never auto-sent while in SES Sandbox).
 */
async function sendCustomerBookingConfirmationEmail(booking, { isResend = true } = {}) {
  const bookingId = booking?.bookingId || booking?.orderId || booking?.id;
  const recipient = String(booking?.customerEmail || booking?.email || '').trim().toLowerCase();
  const sender = getSenderEmail();

  if (!isValidEmail(recipient)) {
    return { sent: false, skipped: true, reason: 'No valid customerEmail on booking' };
  }

  const { subject, html, text } = buildBookingEmailContent(booking, {
    isResend,
    audience: 'customer',
    eventType: 'new_booking',
  });

  const sesRes = await sesClient.send(new SendEmailCommand({
    Source: sender,
    Destination: { ToAddresses: [recipient] },
    Message: {
      Subject: { Data: subject, Charset: 'UTF-8' },
      Body: {
        Html: { Data: html, Charset: 'UTF-8' },
        Text: { Data: text, Charset: 'UTF-8' },
      },
    },
  }));

  const sentAtIso = new Date().toISOString();
  if (bookingId) {
    try {
      await dynamoDB.send(new UpdateCommand({
        TableName: 'bookings',
        Key: { bookingId },
        UpdateExpression: 'SET customerEmailSentAt = :sentAt, customerEmailStatus = :status, customerEmailMessageId = :msgId',
        ExpressionAttributeValues: {
          ':sentAt': sentAtIso,
          ':status': 'sent',
          ':msgId': sesRes.MessageId || '',
        },
      }));
    } catch (dbErr) {
      console.warn('[CustomerEmail/SES] Could not update booking record:', dbErr.message);
    }
  }

  return {
    sent: true,
    bookingId,
    recipient,
    sender,
    messageId: sesRes.MessageId || '',
    sentAt: sentAtIso,
  };
}

/**
 * Automatically email recent newly created bookings (or retry partial/failed signatures)
 * that haven't been delivered to all admin emails yet.
 * Awaited with a tight timeout so AWS Lambda does not freeze the container before SES finishes.
 */
async function dispatchPendingNewBookingEmails(bookings = [], { maxCount = 3, maxAgeMinutes, retryFailed = false, awaitCompletion = true } = {}) {
  if (!isAutoEmailEnabled() || !Array.isArray(bookings) || bookings.length === 0) {
    return { attempted: 0, sent: 0, failed: 0, results: [] };
  }

  const now = Date.now();
  const maxAgeMs = maxAgeMinutes && maxAgeMinutes > 0 ? maxAgeMinutes * 60 * 1000 : getMaxAgeMs();
  const cutoffMs = now - maxAgeMs;
  const recipients = getAdminNotificationRecipients();

  const candidates = bookings
    .filter((b) => {
      if (!b?.bookingId) return false;
      if (b.adminEmailStatus === 'sending') return false;

      // Do not re-email legacy bookings that were already sent before signature tracking was introduced
      if (b.adminEmailStatus === 'sent' && !b.adminEmailSignature) return false;

      const currentSig = computeBookingUpdateSignature(b);
      const sigMatches = !b.adminEmailSignature || b.adminEmailSignature === currentSig;

      if (sigMatches && b.adminEmailStatus === 'sent') return false;

      if (sigMatches) {
        const sentTo = Array.isArray(b.adminEmailSentTo)
          ? b.adminEmailSentTo.map((e) => String(e).trim().toLowerCase())
          : [];
        const missingRecipients = recipients.filter((e) => !sentTo.includes(e));
        if (missingRecipients.length === 0) return false;

        if ((b.adminEmailStatus === 'failed' || b.adminEmailStatus === 'partial') && !retryFailed) {
          const lastAttempt = parseTsMs(b.adminEmailAttemptedAt);
          if (lastAttempt && now - lastAttempt < FAILED_RETRY_COOLDOWN_MS) {
            return false;
          }
        }
      }

      const relevantMs = parseTsMs(sigMatches ? (b.createdAt || b.updatedAt) : (b.updatedAt || b.createdAt));
      if (!relevantMs || relevantMs < cutoffMs) return false;
      return true;
    })
    .slice(0, maxCount);

  if (candidates.length === 0) {
    return { attempted: 0, sent: 0, failed: 0, results: [] };
  }

  const work = Promise.allSettled(
    candidates.map((booking) => {
      const currentSig = computeBookingUpdateSignature(booking);
      const isUpdate = Boolean(booking.adminEmailSentAt && booking.adminEmailSignature && booking.adminEmailSignature !== currentSig);
      return sendBookingAdminEmail(booking, {
        force: false,
        bypassCooldown: retryFailed,
        eventType: isUpdate ? classifyBookingUpdateEvent({}, booking) : 'new_booking',
        signature: currentSig,
      });
    })
  ).then((settled) => {
    const results = settled.map((item, idx) =>
      item.status === 'fulfilled'
        ? item.value
        : { sent: false, bookingId: candidates[idx]?.bookingId, error: item.reason?.message || 'Failed' }
    );
    const sent = results.filter((r) => r?.sent).length;
    const failed = results.filter((r) => r && !r.sent && !r.skipped).length;
    return { attempted: candidates.length, sent, failed, results };
  });

  if (!awaitCompletion) {
    work.catch((err) => console.warn('[AdminEmail/AutoDispatch] Warning:', err.message));
    return { attempted: candidates.length, sent: 0, failed: 0, background: true, results: [] };
  }

  return Promise.race([
    work,
    new Promise((resolve) =>
      setTimeout(() => resolve({ attempted: candidates.length, sent: 0, failed: 0, timedOut: true, results: [] }), AUTO_DISPATCH_TIMEOUT_MS)
    ),
  ]);
}

function buildUnmatchedPaymentAlertEmail(payment = {}) {
  const paymentId = payment.id || 'UNKNOWN';
  const orderId = payment.orderId || payment.order_id || '—';
  const bookingId = payment.bookingId || payment.notes?.bookingId || payment.notes?.booking_id || '';
  const serviceId = payment.serviceId || payment.notes?.serviceId || payment.notes?.service_id || '';
  const customerName = payment.customerName || payment.notes?.customerName || payment.notes?.customer_name || '';
  const amount = payment.amount !== undefined ? payment.amount : 0;
  const capturedAt = formatIst(payment.createdAt || new Date().toISOString());
  const method = [payment.method, payment.vpa, payment.bank, payment.wallet].filter(Boolean).join(' • ') || 'Online';
  const email = payment.email || '—';
  const contact = payment.contact || '—';

  const adminBaseUrl = (process.env.ADMIN_PANEL_URL || '').replace(/\/+$/, '');
  const financialsLink = adminBaseUrl ? `${adminBaseUrl}/dashboard/financials` : '';

  const subject = `[ACTION NEEDED] Paid Razorpay Order Missing Booking: ${bookingId || paymentId} (${formatInr(amount)})`;

  const textLines = [
    `ACTION NEEDED: Captured Razorpay Payment With No Booking in DynamoDB`,
    `===================================================================`,
    `A customer payment was captured in Razorpay, but no matching booking row`,
    `was created in DynamoDB (likely app closed/network drop after payment).`,
    ``,
    `Payment ID: ${paymentId}`,
    `Order ID: ${orderId}`,
    ...(bookingId ? [`Booking ID: ${bookingId}`] : []),
    ...(serviceId ? [`Service: ${serviceId}`] : []),
    ...(customerName ? [`Customer Name: ${customerName}`] : []),
    `Amount Captured: ${formatInr(amount)}`,
    `Captured At: ${capturedAt}`,
    `Method: ${method}`,
    `Customer Email: ${email}`,
    `Customer Phone: ${contact}`,
    ``,
    `Recommended Action:`,
    `Contact the customer to confirm their service address/slot, or issue a refund`,
    `from the Razorpay Dashboard.`,
    ...(financialsLink ? [``, `Open Financials in Admin Panel: ${financialsLink}`] : []),
  ];

  const row = (label, value) => `
    <tr>
      <td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;color:#64748b;font-size:12px;font-weight:600;width:36%;vertical-align:top;">${escapeHtml(label)}</td>
      <td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;color:#0f172a;font-size:13px;font-weight:600;vertical-align:top;">${value}</td>
    </tr>`;

  const html = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /></head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:Inter,Arial,sans-serif;">
  <div style="max-width:640px;margin:24px auto;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #fecdd3;box-shadow:0 4px 12px rgba(15,23,42,0.06);">
    <div style="background:#be123c;padding:20px 24px;color:#ffffff;">
      <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;opacity:0.92;">
        BlinKlean Revenue Protection Alert • Missing Booking
      </div>
      <h1 style="margin:6px 0 0;font-size:19px;font-weight:800;">
        Paid Order Missing Booking: ${escapeHtml(formatInr(amount))}
      </h1>
      <div style="margin-top:4px;font-size:12px;opacity:0.92;">
        Razorpay captured this payment, but no DynamoDB booking row was found after 2+ minutes.
      </div>
    </div>
    <div style="padding:20px 24px;">
      <table style="width:100%;border-collapse:collapse;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;">
        ${row('Payment ID', `<code>${escapeHtml(paymentId)}</code>`)}
        ${row('Order ID', `<code>${escapeHtml(orderId)}</code>`)}
        ${bookingId ? row('Booking ID (from notes)', `<code>${escapeHtml(bookingId)}</code>`) : ''}
        ${serviceId ? row('Service', escapeHtml(serviceId)) : ''}
        ${customerName ? row('Customer Name', escapeHtml(customerName)) : ''}
        ${row('Amount Captured', `<span style="color:#be123c;font-size:15px;font-weight:800;">${escapeHtml(formatInr(amount))}</span>`)}
        ${row('Captured At', escapeHtml(capturedAt))}
        ${row('Method', escapeHtml(method))}
        ${row('Customer Email', escapeHtml(email))}
        ${row('Customer Phone', contact !== '—' ? `<a href="tel:${escapeHtml(contact)}" style="color:#4f46e5;text-decoration:none;">${escapeHtml(contact)}</a>` : '—')}
      </table>
      <p style="margin:16px 0 0;font-size:12px;color:#475569;line-height:1.5;">
        <strong>Next step:</strong> Call or email the customer to confirm their service slot &amp; address, or issue a refund from the Razorpay Dashboard.
      </p>
      ${financialsLink ? `
      <div style="margin-top:18px;text-align:center;">
        <a href="${escapeHtml(financialsLink)}" style="display:inline-block;padding:10px 20px;background:#be123c;color:#ffffff;text-decoration:none;border-radius:8px;font-size:13px;font-weight:700;">
          Open Financials in Admin Panel
        </a>
      </div>` : ''}
      <p style="margin:18px 0 0;font-size:11px;color:#94a3b8;text-align:center;">
        Automated AWS SES alert from BlinKlean Admin Panel.
      </p>
    </div>
  </div>
</body>
</html>`.trim();

  return { subject, html, text: textLines.join('\n') };
}

async function sendUnmatchedPaymentAlertEmail(payment, existingSentinel = null, { force = false } = {}) {
  const paymentId = payment?.id;
  if (!paymentId) return { sent: false, skipped: true, reason: 'Missing payment id' };

  const sentinelId = `INTERNAL_RZP_ALERT_${paymentId}`;
  const allRecipients = getAdminNotificationRecipients();
  const sender = getSenderEmail();
  const priorSentTo = (!force && Array.isArray(existingSentinel?.adminEmailSentTo))
    ? existingSentinel.adminEmailSentTo.map((e) => String(e).trim().toLowerCase())
    : [];
  const pendingRecipients = force
    ? allRecipients
    : allRecipients.filter((e) => !priorSentTo.includes(e));

  if (!force && (pendingRecipients.length === 0 || existingSentinel?.adminEmailStatus === 'sent')) {
    return { sent: false, skipped: true, paymentId, reason: 'Already alerted all recipients' };
  }

  const nowIso = new Date().toISOString();
  const staleRetryBefore = new Date(Date.now() - FAILED_RETRY_COOLDOWN_MS).toISOString();
  if (!force) {
    try {
      await dynamoDB.send(new UpdateCommand({
        TableName: 'bookings',
        Key: { bookingId: sentinelId },
        UpdateExpression:
          'SET recordType = :rt, #st = :internal, matchedPaymentId = :pid, alertOrderId = :oid, alertAmountInr = :amt, adminEmailStatus = :sending, adminEmailAttemptedAt = :now',
        ConditionExpression:
          'attribute_not_exists(adminEmailStatus) OR ((adminEmailStatus = :failed OR adminEmailStatus = :partial) AND adminEmailAttemptedAt < :stale)',
        ExpressionAttributeNames: { '#st': 'status' },
        ExpressionAttributeValues: {
          ':rt': 'UNMATCHED_PAYMENT_ALERT',
          ':internal': 'internal_alert',
          ':pid': paymentId,
          ':oid': payment.orderId || '',
          ':amt': Number(payment.amount) || 0,
          ':sending': 'sending',
          ':failed': 'failed',
          ':partial': 'partial',
          ':now': nowIso,
          ':stale': staleRetryBefore,
        },
      }));
    } catch (condErr) {
      if (condErr.name === 'ConditionalCheckFailedException') {
        return { sent: false, skipped: true, paymentId, reason: 'Already claimed, alerted, or in cooldown' };
      }
      throw condErr;
    }
  }

  const { subject, html, text } = buildUnmatchedPaymentAlertEmail(payment);
  const replyTo = isValidEmail(payment.email) ? [String(payment.email).trim()] : undefined;

  const settled = await Promise.allSettled(
    pendingRecipients.map(async (recipient) => {
      const sesRes = await sesClient.send(new SendEmailCommand({
        Source: sender,
        Destination: { ToAddresses: [recipient] },
        ...(replyTo ? { ReplyToAddresses: replyTo } : {}),
        Message: {
          Subject: { Data: subject, Charset: 'UTF-8' },
          Body: {
            Html: { Data: html, Charset: 'UTF-8' },
            Text: { Data: text, Charset: 'UTF-8' },
          },
        },
      }));
      return { recipient, messageId: sesRes.MessageId || '' };
    })
  );

  const newlySent = [];
  const failedTo = [];
  const messageIds = [];
  for (let i = 0; i < settled.length; i += 1) {
    if (settled[i].status === 'fulfilled') {
      newlySent.push(pendingRecipients[i]);
      if (settled[i].value.messageId) messageIds.push(settled[i].value.messageId);
    } else {
      failedTo.push({ email: pendingRecipients[i], error: settled[i].reason?.message || 'SES send failed' });
    }
  }

  const mergedSentTo = Array.from(new Set([...priorSentTo, ...newlySent]));
  const allDelivered = allRecipients.every((e) => mergedSentTo.includes(e));
  const nextStatus = allDelivered ? 'sent' : mergedSentTo.length > 0 ? 'partial' : 'failed';
  const doneIso = new Date().toISOString();

  await dynamoDB.send(new UpdateCommand({
    TableName: 'bookings',
    Key: { bookingId: sentinelId },
    UpdateExpression:
      'SET recordType = :rt, #st = :internal, matchedPaymentId = :pid, adminEmailStatus = :status, adminEmailSentTo = :sentTo, adminEmailAttemptedAt = :now, adminEmailMessageId = :msgId' +
      (mergedSentTo.length > 0 ? ', adminEmailSentAt = :now' : '') +
      (failedTo.length > 0 ? ', adminEmailError = :err' : ' REMOVE adminEmailError'),
    ExpressionAttributeNames: { '#st': 'status' },
    ExpressionAttributeValues: {
      ':rt': 'UNMATCHED_PAYMENT_ALERT',
      ':internal': 'internal_alert',
      ':pid': paymentId,
      ':status': nextStatus,
      ':sentTo': mergedSentTo,
      ':now': doneIso,
      ':msgId': messageIds.join(','),
      ...(failedTo.length > 0 ? { ':err': failedTo.map((f) => `${f.email}: ${f.error}`).join(' | ').slice(0, 500) } : {}),
    },
  }));

  console.log(`[UnmatchedPaymentAlert/SES] ${nextStatus} for ${paymentId} -> ${mergedSentTo.join(', ')}`);
  return {
    sent: newlySent.length > 0,
    status: nextStatus,
    paymentId,
    orderId: payment.orderId || '',
    amount: payment.amount,
    recipients: mergedSentTo,
    messageId: messageIds.join(','),
  };
}

/**
 * Reconcile recent captured Razorpay payments against raw DynamoDB bookings.
 * Any captured payment older than 2 min (and within maxAgeMinutes) with no matching
 * booking row alerts jeevith@blinklean.com & sunil@blinklean.com exactly once.
 */
async function dispatchUnmatchedRazorpayPaymentAlerts(
  rawBookings = [],
  { payments = [], maxAgeMinutes = UNMATCHED_PAYMENT_DEFAULT_MAX_AGE_MINUTES, forceCheck = false, maxCount = 5 } = {}
) {
  if (!isAutoEmailEnabled() || !Array.isArray(payments) || payments.length === 0) {
    return { checked: false, attempted: 0, sent: 0, failed: 0, results: [] };
  }

  const now = Date.now();
  if (!forceCheck && now - lastUnmatchedPaymentCheckMs < UNMATCHED_PAYMENT_CHECK_INTERVAL_MS) {
    return { checked: false, skippedThrottle: true, attempted: 0, sent: 0, failed: 0, results: [] };
  }
  lastUnmatchedPaymentCheckMs = now;

  const matchedIds = new Set();
  const matchedBookingIds = new Set();
  const sentinelByPaymentId = new Map();
  for (const b of rawBookings) {
    if (b?.recordType === 'UNMATCHED_PAYMENT_ALERT' && b.matchedPaymentId) {
      sentinelByPaymentId.set(b.matchedPaymentId, b);
      continue;
    }
    if (b?.bookingId) matchedBookingIds.add(String(b.bookingId).trim());
    if (b?.id) matchedBookingIds.add(String(b.id).trim());
    if (b?.paymentId) matchedIds.add(String(b.paymentId).trim());
    if (b?.razorpayPaymentId) matchedIds.add(String(b.razorpayPaymentId).trim());
    if (b?.razorpayOrderId) matchedIds.add(String(b.razorpayOrderId).trim());
  }

  const maxAgeMs = maxAgeMinutes * 60 * 1000;
  const candidates = payments
    .filter((p) => {
      if (!p?.id || String(p.status || '').toLowerCase() !== 'captured') return false;
      const capMs = parseTsMs(p.createdAt);
      if (!capMs) return false;
      const ageMs = now - capMs;
      if (ageMs < UNMATCHED_PAYMENT_MIN_AGE_MS || ageMs > maxAgeMs) return false;
      const noteBookingId = String(p.bookingId || p.notes?.bookingId || p.notes?.booking_id || '').trim();
      if (
        matchedIds.has(p.id) ||
        (p.orderId && matchedIds.has(p.orderId)) ||
        (noteBookingId && matchedBookingIds.has(noteBookingId))
      ) {
        return false;
      }
      const sentinel = sentinelByPaymentId.get(p.id);
      if (sentinel?.adminEmailStatus === 'sent' || sentinel?.adminEmailStatus === 'sending') return false;
      if ((sentinel?.adminEmailStatus === 'failed' || sentinel?.adminEmailStatus === 'partial') && !forceCheck) {
        const lastAttempt = parseTsMs(sentinel.adminEmailAttemptedAt);
        if (lastAttempt && now - lastAttempt < FAILED_RETRY_COOLDOWN_MS) return false;
      }
      return true;
    })
    .slice(0, maxCount);

  if (candidates.length === 0) {
    return { checked: true, attempted: 0, sent: 0, failed: 0, results: [] };
  }

  const settled = await Promise.allSettled(
    candidates.map((p) => sendUnmatchedPaymentAlertEmail(p, sentinelByPaymentId.get(p.id) || null, { force: false }))
  );
  const results = settled.map((item, idx) =>
    item.status === 'fulfilled'
      ? item.value
      : { sent: false, paymentId: candidates[idx]?.id, error: item.reason?.message || 'Failed' }
  );
  const sent = results.filter((r) => r?.sent).length;
  const failed = results.filter((r) => r && !r.sent && !r.skipped).length;
  return { checked: true, attempted: candidates.length, sent, failed, results };
}

module.exports = {
  DEFAULT_ADMIN_EMAILS,
  getAdminNotificationRecipients,
  getSenderEmail,
  isAutoEmailEnabled,
  isValidEmail,
  computeBookingUpdateSignature,
  classifyBookingUpdateEvent,
  enrichBookingForEmail,
  buildBookingEmailContent,
  buildUnmatchedPaymentAlertEmail,
  sendBookingAdminEmail,
  sendUnmatchedPaymentAlertEmail,
  sendCustomerBookingConfirmationEmail,
  dispatchPendingNewBookingEmails,
  dispatchUnmatchedRazorpayPaymentAlerts,
};
