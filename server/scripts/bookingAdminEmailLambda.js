/**
 * DynamoDB Stream handler for `bookings` table (`NEW_AND_OLD_IMAGES`).
 *
 * Fires instantaneously (<1s) on:
 *  - INSERT: sends a "New Booking" email to jeevith@blinklean.com & sunil@blinklean.com
 *  - MODIFY: sends a status/partner/schedule/completion/cancellation/rejection update email
 *            whenever a meaningful booking field changes (never on GPS pings or adminEmail* writes).
 *
 * Env vars:
 *   AWS_REGION               (default: ap-south-1)
 *   ADMIN_NOTIFICATION_EMAIL (default: jeevith@blinklean.com,sunil@blinklean.com)
 *   SES_FROM_EMAIL           (default: jeevith@blinklean.com)
 *   ADMIN_PANEL_URL          (optional, e.g. https://admin.blinklean.com)
 */
const { unmarshall } = require('@aws-sdk/util-dynamodb');
const {
  computeBookingUpdateSignature,
  classifyBookingUpdateEvent,
  sendBookingAdminEmail,
} = require('../utils/emailService');

function hasBookingIdentity(booking) {
  if (!booking || booking.recordType === 'UNMATCHED_PAYMENT_ALERT') return false;
  return Boolean(
    (booking?.customerName && String(booking.customerName).trim()) ||
    (booking?.customerPhone && String(booking.customerPhone).trim()) ||
    (booking?.serviceName && String(booking.serviceName).trim())
  );
}

exports.handler = async (event) => {
  const records = event?.Records || [];
  const results = [];

  for (const record of records) {
    if (record.eventName !== 'INSERT' && record.eventName !== 'MODIFY') continue;
    const newImage = record.dynamodb?.NewImage;
    if (!newImage) continue;

    const newBooking = unmarshall(newImage);
    if (!hasBookingIdentity(newBooking)) continue;

    const newSig = computeBookingUpdateSignature(newBooking);

    if (record.eventName === 'INSERT') {
      if (newBooking.adminEmailSignature === newSig && ['sent', 'sending', 'partial', 'failed'].includes(newBooking.adminEmailStatus)) {
        continue;
      }
      const result = await sendBookingAdminEmail(newBooking, {
        force: false,
        eventType: 'new_booking',
        signature: newSig,
      });
      results.push({ bookingId: newBooking.bookingId || newBooking.id, eventName: 'INSERT', eventType: 'new_booking', ...result });
      continue;
    }

    // MODIFY event
    const hasOldImage = Boolean(record.dynamodb?.OldImage);
    const oldImage = hasOldImage ? unmarshall(record.dynamodb.OldImage) : null;

    // Guard if stream view type is NEW_IMAGE (no OldImage provided): avoid duplicate emails on already-sent rows
    if (!hasOldImage) {
      if (newBooking.adminEmailStatus === 'sent' && (!newBooking.adminEmailSignature || newBooking.adminEmailSignature === newSig)) {
        continue;
      }
      if (newBooking.adminEmailSignature === newSig && ['sending', 'partial', 'failed'].includes(newBooking.adminEmailStatus)) {
        continue;
      }
    }

    // Previously empty/skeleton row gained real booking identity -> treat as new booking
    if (hasOldImage && !hasBookingIdentity(oldImage)) {
      if (newBooking.adminEmailSignature === newSig && ['sent', 'sending', 'partial', 'failed'].includes(newBooking.adminEmailStatus)) {
        continue;
      }
      const result = await sendBookingAdminEmail(newBooking, {
        force: false,
        eventType: 'new_booking',
        signature: newSig,
      });
      results.push({ bookingId: newBooking.bookingId || newBooking.id, eventName: 'MODIFY', eventType: 'new_booking', ...result });
      continue;
    }

    // Ignore self-writes (adminEmail*/customerEmail*), live GPS pings, and updatedAt-only bumps
    if (hasOldImage) {
      const oldSig = computeBookingUpdateSignature(oldImage);
      if (oldSig === newSig) {
        continue;
      }
    }

    // Ignore if this exact new signature was already claimed or sent
    if (newBooking.adminEmailSignature === newSig && ['sent', 'sending', 'partial', 'failed'].includes(newBooking.adminEmailStatus)) {
      continue;
    }

    const eventType = hasOldImage ? classifyBookingUpdateEvent(oldImage, newBooking) : 'status_update';
    const result = await sendBookingAdminEmail(newBooking, {
      force: false,
      eventType,
      previousStatus: oldImage?.status || '',
      signature: newSig,
    });
    results.push({
      bookingId: newBooking.bookingId || newBooking.id,
      eventName: 'MODIFY',
      eventType,
      ...result,
    });
  }

  return { statusCode: 200, processed: results.length, results };
};
