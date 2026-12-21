const { SendEmailCommand } = require('@aws-sdk/client-ses');
const { UpdateCommand } = require('@aws-sdk/lib-dynamodb');
const { sesClient } = require('../config/ses');
const { dynamoDB } = require('../config/dynamodb');

const DEFAULT_ADMIN_EMAILS = ['jeevith@blinklean.com', 'sunil@blinklean.com'];
const DEFAULT_MAX_AGE_MINUTES = 180; // Only auto-email bookings created in the last 3 hours
const inFlightBookingIds = new Set();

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
  if (Array.isArray(val)) return val.map((v) => (typeof v === 'object' ? (v?.name || v?.label || v?.category || JSON.stringify(v)) : String(v))).filter(Boolean).join(', ');
  return String(val).trim();
}

function buildBookingEmailContent(booking = {}, { isResend = false } = {}) {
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
  const status = booking.status || 'pending';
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
  const paymentMethod = booking.paymentMethod || 'Pay at Service';
  const paymentStatus = booking.paymentStatus || (booking.isPaid ? 'paid' : 'pending');
  const couponCode = booking.couponCode || '';
  const partnerId = !booking.partnerId || String(booking.partnerId).toUpperCase() === 'UNASSIGNED' ? 'UNASSIGNED' : booking.partnerId;
  const partnerLabel = partnerId === 'UNASSIGNED'
    ? 'Unassigned'
    : `${booking.assignedPartnerName || booking.partnerName || partnerId}${booking.assignedPartnerPhone || booking.partnerPhone ? ` (${booking.assignedPartnerPhone || booking.partnerPhone})` : ''}`;

  const date = booking.date || booking.preferredDate || booking.preferred_date || '—';
  const time = booking.scheduledArrivalTime || booking.time || booking.preferredTimeSlot || booking.preferred_time_slot || '—';
  const materials = toListText(booking.selected_materials ?? booking.selectedMaterials ?? booking.addons);
  const estimatedWeight = booking.estimatedWeightLabel || booking.estimated_weight || booking.estimatedWeight || '';
  const instructions = booking.instructions || booking.notes || '';
  const servicePin = booking.servicePin || booking.otp || '';
  const greenClub = booking.greenClubDonation ?? booking.green_club_donation;
  const createdAt = formatIst(booking.createdAt || booking.updatedAt || new Date().toISOString());

  const adminBaseUrl = (process.env.ADMIN_PANEL_URL || '').replace(/\/+$/, '');
  const adminLink = adminBaseUrl ? `${adminBaseUrl}/dashboard/bookings?bookingId=${encodeURIComponent(bookingId)}` : '';

  const subjectPrefix = isResend ? '[Resend] ' : '';
  const subject = `${subjectPrefix}New ${serviceTypeLabel} Booking: ${bookingId} — ${customerName} (${serviceName})`;

  const textLines = [
    `New BlinKlean ${serviceTypeLabel} Booking`,
    `========================================`,
    `Booking ID: ${bookingId}`,
    `Service: ${serviceName}${subService ? ` — ${subService}` : ''}`,
    `Type: ${serviceTypeLabel}`,
    `Status: ${status}`,
    `Booked At: ${createdAt}`,
    ``,
    `Customer Details`,
    `----------------`,
    `Name: ${customerName}`,
    `Phone: ${customerPhone}`,
    `Email: ${customerEmail}`,
    `City / Pincode: ${[customerCity, pincode].filter(Boolean).join(' - ') || '—'}`,
    `Address: ${address}`,
    ...(mapsUrl ? [`Google Maps: ${mapsUrl}`] : []),
    ``,
    `Schedule & Service Details`,
    `--------------------------`,
    `Date / Slot: ${date} • ${time}`,
    ...(servicePin ? [`Service PIN: ${servicePin}`] : []),
    ...(materials ? [`Materials / Add-ons: ${materials}`] : []),
    ...(estimatedWeight ? [`Estimated Weight: ${estimatedWeight}`] : []),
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

  const html = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /></head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:Inter,Arial,sans-serif;">
  <div style="max-width:640px;margin:24px auto;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #e2e8f0;box-shadow:0 4px 12px rgba(15,23,42,0.06);">
    <div style="background:${isScrap ? '#047857' : '#5b21b6'};padding:20px 24px;color:#ffffff;">
      <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;opacity:0.9;">
        BlinKlean Admin Notification • ${escapeHtml(serviceTypeLabel)}
      </div>
      <h1 style="margin:6px 0 0;font-size:20px;font-weight:800;">
        ${isResend ? 'Booking Copy: ' : 'New Booking: '}${escapeHtml(bookingId)}
      </h1>
      <div style="margin-top:4px;font-size:13px;opacity:0.92;">
        ${escapeHtml(serviceName)}${subService ? ` — ${escapeHtml(subService)}` : ''}
      </div>
    </div>

    <div style="padding:20px 24px;">
      <table style="width:100%;border-collapse:collapse;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;">
        ${row('Status', `<span style="display:inline-block;padding:2px 8px;border-radius:6px;background:#fef3c7;color:#92400e;font-size:11px;font-weight:700;">${escapeHtml(status)}</span>`)}
        ${row('Booked At', escapeHtml(createdAt))}
        ${row('Customer Name', escapeHtml(customerName))}
        ${row('Customer Phone', customerPhone !== '—' ? `<a href="tel:${escapeHtml(customerPhone)}" style="color:#4f46e5;text-decoration:none;">${escapeHtml(customerPhone)}</a>` : '—')}
        ${row('Customer Email', escapeHtml(customerEmail))}
        ${row('City / Pincode', escapeHtml([customerCity, pincode].filter(Boolean).join(' - ') || '—'))}
        ${row('Address', `${escapeHtml(address)}${mapsUrl ? `<br /><a href="${escapeHtml(mapsUrl)}" style="color:#4f46e5;font-size:12px;">Open in Google Maps</a>` : ''}`)}
        ${row('Preferred / Arrival Slot', escapeHtml(`${date} • ${time}`))}
        ${servicePin ? row('Service PIN', `<code style="background:#fef3c7;color:#92400e;padding:2px 6px;border-radius:4px;font-weight:700;">${escapeHtml(servicePin)}</code>`) : ''}
        ${materials ? row(isScrap ? 'Selected Materials' : 'Add-ons / Materials', escapeHtml(materials)) : ''}
        ${estimatedWeight ? row('Estimated Weight', escapeHtml(estimatedWeight)) : ''}
        ${instructions ? row('Instructions', escapeHtml(instructions)) : ''}
        ${greenClub ? row('Green Club Donation', escapeHtml(typeof greenClub === 'boolean' ? 'Opted in (voluntary doorstep donation)' : String(greenClub))) : ''}
        ${row(isScrap ? 'Predicted / Amount' : 'Amount', `<span style="color:#047857;font-size:15px;font-weight:800;">${escapeHtml(formatInr(amount))}</span>`)}
        ${row('Payment', escapeHtml(`${paymentMethod} (${paymentStatus})${couponCode ? ` • Coupon: ${couponCode}` : ''}`))}
        ${row('Assigned Partner', escapeHtml(partnerLabel))}
      </table>

      ${adminLink ? `
      <div style="margin-top:20px;text-align:center;">
        <a href="${escapeHtml(adminLink)}" style="display:inline-block;padding:10px 20px;background:#4f46e5;color:#ffffff;text-decoration:none;border-radius:8px;font-size:13px;font-weight:700;">
          Open Booking in Admin Panel
        </a>
      </div>` : ''}

      <p style="margin:20px 0 0;font-size:11px;color:#94a3b8;text-align:center;">
        Automated AWS SES notification from BlinKlean Admin Panel.
      </p>
    </div>
  </div>
</body>
</html>`.trim();

  return { subject, html, text: textLines.join('\n') };
}

async function sendBookingAdminEmail(booking, { force = false, recipientsOverride } = {}) {
  const bookingId = booking?.bookingId || booking?.id;
  if (!bookingId) {
    return { sent: false, skipped: true, reason: 'Missing bookingId' };
  }

  const recipients = Array.isArray(recipientsOverride) && recipientsOverride.length > 0
    ? recipientsOverride
    : getAdminNotificationRecipients();
  const sender = getSenderEmail();

  if (!force && (booking.adminEmailSentAt || inFlightBookingIds.has(bookingId))) {
    return { sent: false, skipped: true, reason: 'Already sent or in progress' };
  }

  const nowIso = new Date().toISOString();
  inFlightBookingIds.add(bookingId);

  try {
    // Atomically claim the booking in DynamoDB to prevent duplicate emails across concurrent Lambda invocations
    if (!force) {
      try {
        await dynamoDB.send(new UpdateCommand({
          TableName: 'bookings',
          Key: { bookingId },
          UpdateExpression: 'SET adminEmailStatus = :sending, adminEmailAttemptedAt = :now',
          ConditionExpression: 'attribute_not_exists(adminEmailSentAt) AND (attribute_not_exists(adminEmailStatus) OR adminEmailStatus <> :sending)',
          ExpressionAttributeValues: {
            ':sending': 'sending',
            ':now': nowIso,
          },
        }));
      } catch (condErr) {
        if (condErr.name === 'ConditionalCheckFailedException') {
          return { sent: false, skipped: true, reason: 'Already claimed or sent by another instance' };
        }
        throw condErr;
      }
    }

    const { subject, html, text } = buildBookingEmailContent(booking, { isResend: force && Boolean(booking.adminEmailSentAt) });

    const sesRes = await sesClient.send(new SendEmailCommand({
      Source: sender,
      Destination: { ToAddresses: recipients },
      Message: {
        Subject: { Data: subject, Charset: 'UTF-8' },
        Body: {
          Html: { Data: html, Charset: 'UTF-8' },
          Text: { Data: text, Charset: 'UTF-8' },
        },
      },
    }));

    const sentAtIso = new Date().toISOString();
    await dynamoDB.send(new UpdateCommand({
      TableName: 'bookings',
      Key: { bookingId },
      UpdateExpression: 'SET adminEmailSentAt = :sentAt, adminEmailSentTo = :sentTo, adminEmailStatus = :status, adminEmailMessageId = :msgId REMOVE adminEmailError',
      ExpressionAttributeValues: {
        ':sentAt': sentAtIso,
        ':sentTo': recipients,
        ':status': 'sent',
        ':msgId': sesRes.MessageId || '',
      },
    }));

    console.log(`[AdminEmail/SES] Sent booking ${bookingId} to ${recipients.join(', ')} (MessageId: ${sesRes.MessageId})`);
    return {
      sent: true,
      bookingId,
      recipients,
      sender,
      messageId: sesRes.MessageId || '',
      sentAt: sentAtIso,
    };
  } catch (err) {
    console.warn(`[AdminEmail/SES] Failed sending booking ${bookingId}:`, err.message);
    try {
      await dynamoDB.send(new UpdateCommand({
        TableName: 'bookings',
        Key: { bookingId },
        UpdateExpression: 'SET adminEmailStatus = :failed, adminEmailError = :err, adminEmailAttemptedAt = :now',
        ExpressionAttributeValues: {
          ':failed': 'failed',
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
    inFlightBookingIds.delete(bookingId);
  }
}

/**
 * Automatically email recent newly created bookings that haven't been emailed to admins yet.
 * Caps to 5 per pass so polling never blocks or bursts SES limits.
 */
async function dispatchPendingNewBookingEmails(bookings = []) {
  if (!isAutoEmailEnabled() || !Array.isArray(bookings) || bookings.length === 0) {
    return;
  }

  const cutoffMs = Date.now() - getMaxAgeMs();
  const candidates = bookings
    .filter((b) => {
      if (!b?.bookingId) return false;
      if (b.adminEmailSentAt) return false;
      if (b.adminEmailStatus === 'sending' || b.adminEmailStatus === 'failed') return false;
      const createdMs = parseTsMs(b.createdAt || b.updatedAt);
      if (!createdMs || createdMs < cutoffMs) return false;
      return true;
    })
    .slice(0, 5);

  if (candidates.length === 0) return;

  await Promise.allSettled(
    candidates.map((booking) => sendBookingAdminEmail(booking, { force: false }))
  );
}

module.exports = {
  DEFAULT_ADMIN_EMAILS,
  getAdminNotificationRecipients,
  getSenderEmail,
  isAutoEmailEnabled,
  buildBookingEmailContent,
  sendBookingAdminEmail,
  dispatchPendingNewBookingEmails,
};
