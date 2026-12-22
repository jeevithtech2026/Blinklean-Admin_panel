const { SendEmailCommand } = require('@aws-sdk/client-ses');
const { UpdateCommand } = require('@aws-sdk/lib-dynamodb');
const { sesClient } = require('../config/ses');
const { dynamoDB } = require('../config/dynamodb');

const DEFAULT_ADMIN_EMAILS = ['jeevith@blinklean.com', 'sunil@blinklean.com'];
const DEFAULT_MAX_AGE_MINUTES = 24 * 60; // Auto-email bookings created within the last 24 hours
const FAILED_RETRY_COOLDOWN_MS = 15 * 60 * 1000; // Retry failed auto-emails after 15 minutes
const AUTO_DISPATCH_TIMEOUT_MS = 4500; // Complete inside Lambda lifecycle without slowing GET /bookings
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

function buildBookingEmailContent(booking = {}, { isResend = false, audience = 'admin' } = {}) {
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
    ? 'To be assigned shortly'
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
  const adminLink = !isCustomer && adminBaseUrl
    ? `${adminBaseUrl}/dashboard/bookings?bookingId=${encodeURIComponent(bookingId)}`
    : '';

  const subjectPrefix = isResend ? '[Resend] ' : '';
  const subject = isCustomer
    ? `${subjectPrefix}BlinKlean Booking Confirmation: ${bookingId} (${serviceName})`
    : `${subjectPrefix}New ${serviceTypeLabel} Booking: ${bookingId} — ${customerName} (${serviceName})`;

  const heading = isCustomer
    ? `Booking Confirmed: ${bookingId}`
    : `${isResend ? 'Booking Copy: ' : 'New Booking: '}${bookingId}`;

  const eyebrow = isCustomer
    ? `BlinKlean Booking Confirmation • ${serviceTypeLabel}`
    : `BlinKlean Admin Notification • ${serviceTypeLabel}`;

  const textLines = [
    eyebrow,
    `========================================`,
    ...(isCustomer ? [`Hi ${customerName},`, `Thank you for booking with BlinKlean! Here are your booking details:`, ``] : []),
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
    ...(mapsUrl && !isCustomer ? [`Google Maps: ${mapsUrl}`] : []),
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
    `Partner: ${partnerId === 'UNASSIGNED' && !isCustomer ? 'Unassigned' : partnerLabel}`,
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
      ${isCustomer ? `<p style="margin:0 0 14px;font-size:13px;color:#334155;">Hi <strong>${escapeHtml(customerName)}</strong>, thank you for choosing BlinKlean. Here is your booking summary:</p>` : ''}
      <table style="width:100%;border-collapse:collapse;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;">
        ${row('Status', `<span style="display:inline-block;padding:2px 8px;border-radius:6px;background:#fef3c7;color:#92400e;font-size:11px;font-weight:700;">${escapeHtml(status)}</span>`)}
        ${row('Booked At', escapeHtml(createdAt))}
        ${row('Customer Name', escapeHtml(customerName))}
        ${row('Customer Phone', customerPhone !== '—' ? `<a href="tel:${escapeHtml(customerPhone)}" style="color:#4f46e5;text-decoration:none;">${escapeHtml(customerPhone)}</a>` : '—')}
        ${row('Customer Email', escapeHtml(customerEmail))}
        ${row('City / Pincode', escapeHtml([customerCity, pincode].filter(Boolean).join(' - ') || '—'))}
        ${row('Address', `${escapeHtml(address)}${mapsUrl && !isCustomer ? `<br /><a href="${escapeHtml(mapsUrl)}" style="color:#4f46e5;font-size:12px;">Open in Google Maps</a>` : ''}`)}
        ${row('Preferred / Arrival Slot', escapeHtml(`${date} • ${time}`))}
        ${servicePin ? row('Service PIN', `<code style="background:#fef3c7;color:#92400e;padding:2px 6px;border-radius:4px;font-weight:700;">${escapeHtml(servicePin)}</code>`) : ''}
        ${materials ? row(isScrap ? 'Selected Materials' : 'Add-ons / Materials', escapeHtml(materials)) : ''}
        ${estimatedWeight ? row('Estimated Weight', escapeHtml(estimatedWeight)) : ''}
        ${instructions ? row('Instructions', escapeHtml(instructions)) : ''}
        ${greenClub ? row('Green Club Donation', escapeHtml(typeof greenClub === 'boolean' ? 'Opted in (voluntary doorstep donation)' : String(greenClub))) : ''}
        ${row(isScrap ? 'Predicted / Amount' : 'Amount', `<span style="color:#047857;font-size:15px;font-weight:800;">${escapeHtml(formatInr(amount))}</span>`)}
        ${row('Payment', escapeHtml(`${paymentMethod} (${paymentStatus})${couponCode ? ` • Coupon: ${couponCode}` : ''}`))}
        ${row('Assigned Partner', escapeHtml(partnerId === 'UNASSIGNED' && !isCustomer ? 'Unassigned' : partnerLabel))}
      </table>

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

async function sendBookingAdminEmail(booking, { force = false, bypassCooldown = false, recipientsOverride } = {}) {
  const bookingId = booking?.bookingId || booking?.id;
  if (!bookingId) {
    return { sent: false, skipped: true, reason: 'Missing bookingId' };
  }

  const allRecipients = Array.isArray(recipientsOverride) && recipientsOverride.length > 0
    ? recipientsOverride
    : getAdminNotificationRecipients();
  const sender = getSenderEmail();

  const alreadySentTo = (!force && Array.isArray(booking.adminEmailSentTo))
    ? booking.adminEmailSentTo.map((e) => String(e).trim().toLowerCase())
    : [];
  const pendingRecipients = force
    ? allRecipients
    : allRecipients.filter((e) => !alreadySentTo.includes(String(e).trim().toLowerCase()));

  if (!force && (pendingRecipients.length === 0 || inFlightBookingIds.has(bookingId))) {
    return { sent: false, skipped: true, reason: 'Already sent to all recipients or in progress' };
  }

  const nowIso = new Date().toISOString();
  inFlightBookingIds.add(bookingId);

  try {
    // Atomically claim the booking in DynamoDB to prevent duplicate emails across concurrent Lambda invocations
    if (!force && !bypassCooldown) {
      const staleRetryBefore = new Date(Date.now() - FAILED_RETRY_COOLDOWN_MS).toISOString();
      try {
        await dynamoDB.send(new UpdateCommand({
          TableName: 'bookings',
          Key: { bookingId },
          UpdateExpression: 'SET adminEmailStatus = :sending, adminEmailAttemptedAt = :now',
          ConditionExpression:
            'attribute_not_exists(adminEmailStatus) OR ((adminEmailStatus = :failed OR adminEmailStatus = :partial) AND adminEmailAttemptedAt < :stale) OR (adminEmailStatus <> :sending AND adminEmailStatus <> :failed AND adminEmailStatus <> :partial AND adminEmailStatus <> :sent)',
          ExpressionAttributeValues: {
            ':sending': 'sending',
            ':failed': 'failed',
            ':partial': 'partial',
            ':sent': 'sent',
            ':now': nowIso,
            ':stale': staleRetryBefore,
          },
        }));
      } catch (condErr) {
        if (condErr.name === 'ConditionalCheckFailedException') {
          return { sent: false, skipped: true, reason: 'Already claimed, sent, or awaiting retry cooldown' };
        }
        throw condErr;
      }
    }

    const { subject, html, text } = buildBookingEmailContent(booking, {
      isResend: force && alreadySentTo.length > 0,
      audience: 'admin',
    });

    // Send individually per admin email so one unverified address in SES sandbox never blocks the other
    const settled = await Promise.allSettled(
      pendingRecipients.map(async (recipient) => {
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

    const mergedSentTo = Array.from(new Set([...alreadySentTo, ...newlySent]));
    const allDelivered = allRecipients.every((e) => mergedSentTo.includes(String(e).trim().toLowerCase()));
    const status = allDelivered ? 'sent' : mergedSentTo.length > 0 ? 'partial' : 'failed';
    const tsIso = new Date().toISOString();

    if (allDelivered) {
      await dynamoDB.send(new UpdateCommand({
        TableName: 'bookings',
        Key: { bookingId },
        UpdateExpression: 'SET adminEmailSentAt = :sentAt, adminEmailSentTo = :sentTo, adminEmailStatus = :status, adminEmailMessageId = :msgId REMOVE adminEmailError, adminEmailFailedTo',
        ExpressionAttributeValues: {
          ':sentAt': tsIso,
          ':sentTo': mergedSentTo,
          ':status': 'sent',
          ':msgId': messageIds.join(','),
        },
      }));
      console.log(`[AdminEmail/SES] Sent booking ${bookingId} to ${mergedSentTo.join(', ')}`);
      return { sent: true, status: 'sent', bookingId, recipients: mergedSentTo, sender, messageId: messageIds.join(','), sentAt: tsIso };
    }

    const errorSummary = failedTo.map((f) => `${f.email}: ${f.error}`).join(' | ');
    await dynamoDB.send(new UpdateCommand({
      TableName: 'bookings',
      Key: { bookingId },
      UpdateExpression: 'SET adminEmailStatus = :status, adminEmailSentTo = :sentTo, adminEmailFailedTo = :failedTo, adminEmailError = :err, adminEmailAttemptedAt = :now' + (mergedSentTo.length > 0 ? ', adminEmailSentAt = :sentAt' : ''),
      ExpressionAttributeValues: {
        ':status': status,
        ':sentTo': mergedSentTo,
        ':failedTo': failedTo,
        ':err': errorSummary.slice(0, 500),
        ':now': tsIso,
        ...(mergedSentTo.length > 0 ? { ':sentAt': tsIso } : {}),
      },
    }));

    if (newlySent.length > 0) {
      console.log(`[AdminEmail/SES] Partially sent booking ${bookingId} to ${newlySent.join(', ')}; failed: ${errorSummary}`);
      return { sent: true, partial: true, status, bookingId, recipients: newlySent, failedTo, sender, messageId: messageIds.join(','), sentAt: tsIso, error: errorSummary };
    }

    console.warn(`[AdminEmail/SES] Failed sending booking ${bookingId}:`, errorSummary);
    if (force) {
      throw new Error(errorSummary);
    }
    return { sent: false, status: 'failed', bookingId, failedTo, error: errorSummary };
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
 * Send a booking confirmation email directly to the customer's email address via AWS SES
 * and record per-channel status on the booking item.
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
 * Automatically email recent newly created bookings that haven't been emailed to admins yet.
 * Retries previously failed bookings after a 15-minute cooldown so once IAM/SES is fixed
 * recent bookings deliver automatically. Awaited with a tight timeout so AWS Lambda does
 * not freeze the container before SES finishes.
 */
async function dispatchPendingNewBookingEmails(bookings = [], { maxCount = 3, maxAgeMinutes, retryFailed = false, awaitCompletion = true } = {}) {
  if (!isAutoEmailEnabled() || !Array.isArray(bookings) || bookings.length === 0) {
    return { attempted: 0, sent: 0, failed: 0, results: [] };
  }

  const now = Date.now();
  const maxAgeMs = maxAgeMinutes && maxAgeMinutes > 0 ? maxAgeMinutes * 60 * 1000 : getMaxAgeMs();
  const cutoffMs = now - maxAgeMs;

  const candidates = bookings
    .filter((b) => {
      if (!b?.bookingId) return false;
      if (b.adminEmailStatus === 'sent') return false;
      if (b.adminEmailStatus === 'sending') return false;
      const recipients = getAdminNotificationRecipients();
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
      const createdMs = parseTsMs(b.createdAt || b.updatedAt);
      if (!createdMs || createdMs < cutoffMs) return false;
      return true;
    })
    .slice(0, maxCount);

  if (candidates.length === 0) {
    return { attempted: 0, sent: 0, failed: 0, results: [] };
  }

  const work = Promise.allSettled(
    candidates.map((booking) =>
      sendBookingAdminEmail(booking, {
        force: false,
        bypassCooldown: retryFailed,
      })
    )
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

module.exports = {
  DEFAULT_ADMIN_EMAILS,
  getAdminNotificationRecipients,
  getSenderEmail,
  isAutoEmailEnabled,
  isValidEmail,
  buildBookingEmailContent,
  sendBookingAdminEmail,
  sendCustomerBookingConfirmationEmail,
  dispatchPendingNewBookingEmails,
};
